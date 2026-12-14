import { loadDotEnv } from './env.ts';
loadDotEnv();

import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  getDb,
  listTenants,
  listOrganizations,
  getOrganization,
  getLensByOrg,
  updateLens,
  listSourcesForOrg,
  upsertSource,
  deleteSource,
  listEventsWithArticles,
  listPerspectivesForOrg,
  listPushChannels,
} from './db.ts';
import { seedIfEmpty } from './seed.ts';
import { getLlmStatus, updateLlmConfig, testLlmConnection } from './engine/llm.ts';
import {
  runIngestionForSources,
  generatePerspectivesForEvent,
  getEffectiveLensPolicy,
} from './engine/pipeline.ts';
import { runSourceDiscoveryCopilot } from './engine/copilot.ts';
import { dispatchPush, buildDailyBriefingMarkdown } from './integrations/pusher.ts';
import type { EnrichedEvent, Source, Lens, PushChannel, OrgRoleType } from './types.ts';

// Ensure DB & seed data ready on boot
getDb();
seedIfEmpty();

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Helper to assemble enriched events for an org (including sibling perspectives in the same conglomerate!)
function getEnrichedEventsForOrg(orgId: string): EnrichedEvent[] {
  const org = getOrganization(orgId);
  if (!org) return [];

  const allOrgs = listOrganizations(org.tenantId);
  const allEvents = listEventsWithArticles(org.tenantId);
  const myPerspectives = listPerspectivesForOrg(orgId);
  const db = getDb();

  const siblingStmt = db.prepare(`
    SELECT p.org_id, o.name as org_name, o.role_type, p.relevance_score, p.is_redline_alert, p.impact_summary, p.action_advice
    FROM org_perspectives p
    JOIN organizations o ON o.id = p.org_id
    WHERE p.event_id = ? AND o.tenant_id = ?
    ORDER BY o.parent_id IS NOT NULL ASC, p.relevance_score DESC
  `);

  const byEventId = new Map(allEvents.map((e) => [e.id, e]));
  const seenEvents = new Set<string>();
  const enriched: EnrichedEvent[] = [];

  for (const p of myPerspectives) {
    const ev = byEventId.get(p.eventId);
    if (!ev || seenEvents.has(ev.id)) continue;
    seenEvents.add(ev.id);

    const siblings =
      allOrgs.length > 1
        ? (siblingStmt.all(ev.id, org.tenantId) as Record<string, unknown>[]).map((s) => ({
            orgId: String(s.org_id),
            orgName: String(s.org_name),
            roleType: s.role_type as OrgRoleType,
            relevanceScore: Number(s.relevance_score),
            isRedlineAlert: Boolean(s.is_redline_alert),
            impactSummary: String(s.impact_summary),
            actionAdvice: String(s.action_advice),
          }))
        : undefined;

    enriched.push({
      ...ev,
      perspective: p,
      siblingPerspectives: siblings,
    });
  }

  return enriched.sort((a, b) => {
    if (a.perspective.isRedlineAlert !== b.perspective.isRedlineAlert) {
      return a.perspective.isRedlineAlert ? -1 : 1;
    }
    return b.perspective.finalScore - a.perspective.finalScore;
  });
}

// ==========================================
// 1. Workspace / Multi-Tenant Hierarchy APIs
// ==========================================
app.get('/api/bootstrap', (_req, res) => {
  const tenants = listTenants();
  const organizations = listOrganizations();
  const llm = getLlmStatus();
  res.json({
    tenants,
    organizations,
    llm,
    deployMode: process.env.DEPLOY_MODE || 'saas',
  });
});

app.post('/api/tenants', (req, res) => {
  const { name, type = 'org', description = '', deployMode = 'saas' } = req.body as {
    name?: string;
    type?: 'personal' | 'org' | 'conglomerate';
    description?: string;
    deployMode?: 'saas' | 'private';
  };
  if (!name?.trim()) return res.status(400).json({ error: 'name is required' });

  const db = getDb();
  const tenantId = `tenant-${crypto.randomUUID().slice(0, 8)}`;
  const orgId = `org-${crypto.randomUUID().slice(0, 8)}`;
  const lensId = `lens-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  db.prepare('INSERT INTO tenants (id, name, type, description, deploy_mode, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    tenantId,
    name.trim(),
    type,
    description || `${name.trim()} 的专属多租户情报空间`,
    deployMode,
    now
  );

  const rootOrgName = type === 'conglomerate' ? `${name.trim()} · 集团总部` : `${name.trim()} · 主空间`;
  db.prepare(
    'INSERT INTO organizations (id, tenant_id, parent_id, name, code, role_type, description, inherit_parent_policies) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    orgId,
    tenantId,
    null,
    rootOrgName,
    tenantId.toUpperCase().slice(0, 12),
    type === 'personal' ? 'personal' : 'hq',
    `${name.trim()} 顶层情报工作台`,
    0
  );

  db.prepare(`
    INSERT INTO lenses (
      id, org_id, name, description, keywords_json, entities_json, redline_keywords_json,
      tier1_threshold, tier2_threshold, tier3_threshold, prompt_standard, perspective_prompt,
      alpha_global_heat, beta_relevance
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 60, 70, 76, ?, ?, 0.4, 0.6)
  `).run(
    lensId,
    orgId,
    `${name.trim()} 默认情报滤镜`,
    '可随时编辑关注关键词、竞品实体与红线告警词',
    JSON.stringify(['AI', '行业趋势', '政策', '消费', '新品']),
    JSON.stringify([name.trim()]),
    JSON.stringify(['投诉', '风险', '监管处罚']),
    '筛选高信噪比一手行业资讯，过滤营销水文。',
    `站在 ${name.trim()} 负责人视角提炼核心影响与行动建议。`
  );

  res.json({ tenantId, orgId, lensId });
});

app.post('/api/organizations', (req, res) => {
  const { tenantId, parentId = null, name, roleType = 'department', description = '', keywords = [] } = req.body as {
    tenantId?: string;
    parentId?: string | null;
    name?: string;
    roleType?: 'division' | 'department' | 'hq' | 'personal';
    description?: string;
    keywords?: string[];
  };
  if (!tenantId || !name?.trim()) return res.status(400).json({ error: 'tenantId and name are required' });

  const db = getDb();
  const orgId = `org-${crypto.randomUUID().slice(0, 8)}`;
  const lensId = `lens-${crypto.randomUUID().slice(0, 8)}`;
  const code = `ORG-${crypto.randomUUID().slice(0, 5).toUpperCase()}`;

  db.prepare(
    'INSERT INTO organizations (id, tenant_id, parent_id, name, code, role_type, description, inherit_parent_policies) VALUES (?, ?, ?, ?, ?, ?, ?, 1)'
  ).run(orgId, tenantId, parentId, name.trim(), code, roleType, description || `${name.trim()} 独立情报工作区`);

  db.prepare(`
    INSERT INTO lenses (
      id, org_id, name, description, keywords_json, entities_json, redline_keywords_json,
      tier1_threshold, tier2_threshold, tier3_threshold, prompt_standard, perspective_prompt,
      alpha_global_heat, beta_relevance
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 60, 70, 76, ?, ?, 0.35, 0.65)
  `).run(
    lensId,
    orgId,
    `${name.trim()} 专属滤镜`,
    '继承上级集团红线策略，并叠加本组织专属关注领域',
    JSON.stringify(keywords.length > 0 ? keywords : ['行业趋势', '竞品', '政策', 'AI']),
    JSON.stringify([name.trim()]),
    JSON.stringify(['投诉', '违规']),
    '聚焦与本部门业务高度相关的前沿趋势与竞品动态。',
    `站在【${name.trim()}】视角给出业务影响研判和可执行动作。`
  );

  res.json({ orgId, lensId });
});

// ==========================================
// 2. Intelligence Feed, Feedback & Escalation
// ==========================================
app.get('/api/orgs/:orgId/feed', (req, res) => {
  const { orgId } = req.params;
  const org = getOrganization(orgId);
  if (!org) return res.status(404).json({ error: 'org not found' });

  const events = getEnrichedEventsForOrg(orgId);
  const policy = getEffectiveLensPolicy(orgId);
  const sources = listSourcesForOrg(org.tenantId, org.id);

  res.json({
    org,
    lens: policy?.lens || null,
    inheritedRedlines: policy?.inheritedRedlines || [],
    parentOrgName: policy?.parentOrgName || null,
    stats: {
      totalEvents: events.length,
      redlineCount: events.filter((e) => e.perspective.isRedlineAlert).length,
      activeSources: sources.filter((s) => s.enabled).length,
      escalatedInboxCount: events.filter((e) => Boolean(e.perspective.escalatedFromOrgName)).length,
    },
    events,
  });
});

app.post('/api/perspectives/:id/feedback', (req, res) => {
  const { id } = req.params;
  const { feedback } = req.body as { feedback: 'useful' | 'noise' | null };
  const db = getDb();
  db.prepare('UPDATE org_perspectives SET feedback = ? WHERE id = ?').run(feedback, id);
  res.json({ ok: true });
});

app.post('/api/perspectives/:id/escalate', (req, res) => {
  const { id } = req.params;
  const { targetOrgId, note } = req.body as { targetOrgId?: string; note?: string };
  if (!targetOrgId) return res.status(400).json({ error: 'targetOrgId is required' });
  const db = getDb();
  db.prepare(
    'UPDATE org_perspectives SET escalated_to_org_id = ?, escalation_note = ?, escalated_at = ? WHERE id = ?'
  ).run(targetOrgId, note || '一线组织发现关键异动，上报上级组织研判', new Date().toISOString(), id);
  res.json({ ok: true });
});

// ==========================================
// 3. Lens Policy Management
// ==========================================
app.get('/api/orgs/:orgId/lens', (req, res) => {
  const policy = getEffectiveLensPolicy(req.params.orgId);
  if (!policy) return res.status(404).json({ error: 'lens not found' });
  res.json(policy);
});

app.put('/api/orgs/:orgId/lens', async (req, res) => {
  const current = getLensByOrg(req.params.orgId);
  if (!current) return res.status(404).json({ error: 'lens not found' });
  const updated: Lens = { ...current, ...(req.body as Partial<Lens>), id: current.id, orgId: current.orgId };
  updateLens(updated);

  // Re-evaluate perspectives against existing events so changes take effect right away!
  const org = getOrganization(req.params.orgId);
  if (org) {
    const events = listEventsWithArticles(org.tenantId);
    for (const ev of events) {
      await generatePerspectivesForEvent(ev);
    }
  }
  res.json({ ok: true, lens: updated });
});

// ==========================================
// 4. Source Registry & Interactive Discovery Copilot
// ==========================================
app.get('/api/orgs/:orgId/sources', (req, res) => {
  const org = getOrganization(req.params.orgId);
  if (!org) return res.status(404).json({ error: 'org not found' });
  const sources = listSourcesForOrg(org.tenantId, org.id);
  res.json({ sources });
});

app.post('/api/orgs/:orgId/sources', (req, res) => {
  const org = getOrganization(req.params.orgId);
  if (!org) return res.status(404).json({ error: 'org not found' });
  const body = req.body as Partial<Source> & { scope?: 'global' | 'tenant' | 'org' };
  if (!body.name?.trim() || !body.url?.trim()) {
    return res.status(400).json({ error: 'name and url are required' });
  }

  const scope = body.scope || 'org';
  const source: Source = {
    id: body.id || `src-${crypto.randomUUID().slice(0, 8)}`,
    tenantId: scope === 'global' ? '__global__' : org.tenantId,
    orgId: scope === 'org' ? org.id : null,
    name: body.name.trim(),
    url: body.url.trim(),
    connectorType: body.connectorType || 'rss',
    category: body.category || '自定义关注',
    tier: (body.tier as 1 | 2 | 3) || 2,
    enabled: body.enabled ?? true,
    lastFetchedAt: null,
    lastStatus: 'ready',
    itemCount: 0,
    notes: body.notes || '',
  };
  upsertSource(source);
  res.json({ ok: true, source });
});

app.patch('/api/sources/:id/toggle', (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT enabled FROM sources WHERE id = ?').get(req.params.id) as { enabled: number } | undefined;
  if (!row) return res.status(404).json({ error: 'source not found' });
  const next = row.enabled ? 0 : 1;
  db.prepare('UPDATE sources SET enabled = ? WHERE id = ?').run(next, req.params.id);
  res.json({ ok: true, enabled: Boolean(next) });
});

app.delete('/api/sources/:id', (req, res) => {
  deleteSource(req.params.id);
  res.json({ ok: true });
});

app.post('/api/orgs/:orgId/copilot/discover', async (req, res) => {
  const org = getOrganization(req.params.orgId);
  if (!org) return res.status(404).json({ error: 'org not found' });
  const { prompt } = req.body as { prompt?: string };
  if (!prompt?.trim()) return res.status(400).json({ error: 'prompt is required' });

  const result = await runSourceDiscoveryCopilot(prompt.trim(), org.name);
  res.json(result);
});

app.post('/api/orgs/:orgId/ingest', async (req, res) => {
  const org = getOrganization(req.params.orgId);
  if (!org) return res.status(404).json({ error: 'org not found' });
  const { sourceId } = (req.body || {}) as { sourceId?: string };

  let sources = listSourcesForOrg(org.tenantId, org.id);
  if (sourceId) {
    sources = sources.filter((s) => s.id === sourceId);
  }
  const summary = await runIngestionForSources(sources);
  res.json(summary);
});

// ==========================================
// 5. WeCom / Feishu Push & Daily Briefing APIs
// ==========================================
app.get('/api/orgs/:orgId/push-channels', (req, res) => {
  const org = getOrganization(req.params.orgId);
  if (!org) return res.status(404).json({ error: 'org not found' });
  const channels = listPushChannels(org.id);
  const events = getEnrichedEventsForOrg(org.id);
  const briefing = buildDailyBriefingMarkdown(org, events);
  const db = getDb();
  const logs = db
    .prepare('SELECT * FROM push_logs WHERE org_id = ? ORDER BY created_at DESC LIMIT 10')
    .all(org.id);
  res.json({ channels, briefing, logs });
});

app.post('/api/orgs/:orgId/push-channels', (req, res) => {
  const org = getOrganization(req.params.orgId);
  if (!org) return res.status(404).json({ error: 'org not found' });
  const body = req.body as Partial<PushChannel>;
  if (!body.name?.trim() || !body.platform) {
    return res.status(400).json({ error: 'name and platform are required' });
  }
  const db = getDb();
  const id = body.id || `push-${crypto.randomUUID().slice(0, 8)}`;
  db.prepare(`
    INSERT INTO push_channels (id, org_id, platform, name, webhook_url, enabled, push_daily, push_redline, last_push_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready')
    ON CONFLICT(id) DO UPDATE SET
      platform = excluded.platform,
      name = excluded.name,
      webhook_url = excluded.webhook_url,
      enabled = excluded.enabled,
      push_daily = excluded.push_daily,
      push_redline = excluded.push_redline
  `).run(
    id,
    org.id,
    body.platform,
    body.name.trim(),
    body.webhookUrl?.trim() || '',
    body.enabled === false ? 0 : 1,
    body.pushDaily === false ? 0 : 1,
    body.pushRedline === false ? 0 : 1
  );
  res.json({ ok: true, id });
});

app.delete('/api/push-channels/:id', (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM push_channels WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/orgs/:orgId/push-channels/:channelId/send', async (req, res) => {
  const org = getOrganization(req.params.orgId);
  if (!org) return res.status(404).json({ error: 'org not found' });
  const channels = listPushChannels(org.id);
  const channel = channels.find((c) => c.id === req.params.channelId);
  if (!channel) return res.status(404).json({ error: 'channel not found' });

  const mode = (req.body?.mode === 'live' ? 'live' : 'preview') as 'preview' | 'live';
  const events = getEnrichedEventsForOrg(org.id);
  const result = await dispatchPush(channel, org, events, mode);
  res.json(result);
});

// ==========================================
// 6. LLM Gateway & Private Deployment Config
// ==========================================
app.get('/api/settings/llm', (_req, res) => {
  res.json(getLlmStatus());
});

app.put('/api/settings/llm', (req, res) => {
  const status = updateLlmConfig(req.body || {});
  res.json(status);
});

app.post('/api/settings/llm/test', async (_req, res) => {
  const result = await testLlmConnection();
  res.json(result);
});

// ==========================================
// 7. Agent-First Open API (MCP / Skill Ready!)
// ==========================================
app.get('/api/v1/agent/events', (req, res) => {
  const orgId = String(req.query.orgId || 'org-personal-main');
  const limit = Math.min(20, Math.max(1, Number(req.query.limit || 5)));
  const org = getOrganization(orgId);
  if (!org) return res.status(404).json({ error: 'orgId not found' });

  const events = getEnrichedEventsForOrg(orgId).slice(0, limit);
  res.json({
    schema: 'hotai.agent.v1',
    org: { id: org.id, name: org.name, code: org.code },
    generatedAt: new Date().toISOString(),
    events: events.map((e) => ({
      id: e.id,
      title: e.title,
      summary: e.summary,
      category: e.category,
      entities: e.entities,
      globalHeat: e.globalHeat,
      participantCount: e.participantCount,
      isRedlineAlert: e.perspective.isRedlineAlert,
      relevanceScore: e.perspective.relevanceScore,
      finalScore: e.perspective.finalScore,
      impactSummary: e.perspective.impactSummary,
      actionAdvice: e.perspective.actionAdvice,
      sources: e.articles.map((a) => ({ name: a.sourceName, tier: a.sourceTier, url: a.url, avgScore: a.avgScore })),
    })),
  });
});

app.get('/api/v1/agent/briefing', (req, res) => {
  const orgId = String(req.query.orgId || 'org-personal-main');
  const org = getOrganization(orgId);
  if (!org) return res.status(404).json({ error: 'orgId not found' });
  const events = getEnrichedEventsForOrg(orgId);
  const briefing = buildDailyBriefingMarkdown(org, events);
  res.json({
    schema: 'hotai.agent.briefing.v1',
    org: { id: org.id, name: org.name, code: org.code },
    ...briefing,
  });
});

// Serve built frontend in production / Docker private deployment
const distWebDir = path.join(process.cwd(), 'dist', 'web');
if (fs.existsSync(distWebDir)) {
  app.use(express.static(distWebDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distWebDir, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 3001);
app.listen(PORT, '0.0.0.0', () => {
  console.log(`HotAI Intel Hub API running on http://127.0.0.1:${PORT}`);
});
