import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Tenant,
  Organization,
  Lens,
  Source,
  EventItem,
  EventArticle,
  OrgPerspective,
  PushChannel,
} from './types.ts';

const DB_PATH = process.env.DB_PATH || path.join(process.cwd(), 'data', 'hotai.db');

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  dbInstance = db;
  return db;
}

function initSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      description TEXT NOT NULL,
      deploy_mode TEXT NOT NULL DEFAULT 'saas',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      role_type TEXT NOT NULL,
      description TEXT NOT NULL,
      inherit_parent_policies INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS lenses (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      keywords_json TEXT NOT NULL,
      entities_json TEXT NOT NULL,
      redline_keywords_json TEXT NOT NULL,
      tier1_threshold INTEGER NOT NULL DEFAULT 60,
      tier2_threshold INTEGER NOT NULL DEFAULT 70,
      tier3_threshold INTEGER NOT NULL DEFAULT 76,
      prompt_standard TEXT NOT NULL,
      perspective_prompt TEXT NOT NULL,
      alpha_global_heat REAL NOT NULL DEFAULT 0.4,
      beta_relevance REAL NOT NULL DEFAULT 0.6
    );

    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      org_id TEXT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      connector_type TEXT NOT NULL,
      category TEXT NOT NULL,
      tier INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_fetched_at TEXT,
      last_status TEXT NOT NULL DEFAULT 'ready',
      item_count INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      tenant_scope TEXT NOT NULL DEFAULT '__global__',
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      category TEXT NOT NULL,
      entities_json TEXT NOT NULL,
      global_heat REAL NOT NULL DEFAULT 0,
      participant_count INTEGER NOT NULL DEFAULT 1,
      sentiment TEXT NOT NULL DEFAULT 'neutral',
      first_seen_at TEXT NOT NULL,
      last_updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS event_articles (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL,
      source_name TEXT NOT NULL,
      source_tier INTEGER NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      snippet TEXT NOT NULL,
      published_at TEXT NOT NULL,
      score_a REAL NOT NULL,
      score_b REAL NOT NULL,
      avg_score REAL NOT NULL,
      passed INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS org_perspectives (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      lens_id TEXT NOT NULL REFERENCES lenses(id) ON DELETE CASCADE,
      relevance_score REAL NOT NULL,
      final_score REAL NOT NULL,
      is_redline_alert INTEGER NOT NULL DEFAULT 0,
      impact_summary TEXT NOT NULL,
      action_advice TEXT NOT NULL,
      feedback TEXT,
      escalated_to_org_id TEXT,
      escalation_note TEXT,
      escalated_at TEXT,
      UNIQUE(event_id, org_id)
    );

    CREATE TABLE IF NOT EXISTS push_channels (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      name TEXT NOT NULL,
      webhook_url TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      push_daily INTEGER NOT NULL DEFAULT 1,
      push_redline INTEGER NOT NULL DEFAULT 1,
      last_pushed_at TEXT,
      last_push_status TEXT NOT NULL DEFAULT 'never'
    );

    CREATE TABLE IF NOT EXISTS push_logs (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      org_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      title TEXT NOT NULL,
      payload_preview TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orgs_tenant ON organizations(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_sources_tenant ON sources(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_articles_event ON event_articles(event_id);
    CREATE INDEX IF NOT EXISTS idx_perspectives_org ON org_perspectives(org_id);
  `);
}

// --- Mappers ---
export function listTenants(): Tenant[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM tenants ORDER BY created_at ASC').all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    type: r.type as Tenant['type'],
    description: String(r.description),
    deployMode: r.deploy_mode as Tenant['deployMode'],
    createdAt: String(r.created_at),
  }));
}

export function listOrganizations(tenantId?: string): Organization[] {
  const db = getDb();
  const rows = (
    tenantId
      ? db.prepare('SELECT * FROM organizations WHERE tenant_id = ?').all(tenantId)
      : db.prepare('SELECT * FROM organizations').all()
  ) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    tenantId: String(r.tenant_id),
    parentId: r.parent_id ? String(r.parent_id) : null,
    name: String(r.name),
    code: String(r.code),
    roleType: r.role_type as Organization['roleType'],
    description: String(r.description),
    inheritParentPolicies: Boolean(r.inherit_parent_policies),
  }));
}

export function getOrganization(orgId: string): Organization | null {
  const db = getDb();
  const r = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    parentId: r.parent_id ? String(r.parent_id) : null,
    name: String(r.name),
    code: String(r.code),
    roleType: r.role_type as Organization['roleType'],
    description: String(r.description),
    inheritParentPolicies: Boolean(r.inherit_parent_policies),
  };
}

export function getLensByOrg(orgId: string): Lens | null {
  const db = getDb();
  const r = db.prepare('SELECT * FROM lenses WHERE org_id = ? LIMIT 1').get(orgId) as Record<string, unknown> | undefined;
  if (!r) return null;
  return mapLens(r);
}

export function listAllLenses(): Lens[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM lenses').all() as Record<string, unknown>[];
  return rows.map(mapLens);
}

function mapLens(r: Record<string, unknown>): Lens {
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    name: String(r.name),
    description: String(r.description),
    keywords: JSON.parse(String(r.keywords_json)),
    entities: JSON.parse(String(r.entities_json)),
    redlineKeywords: JSON.parse(String(r.redline_keywords_json)),
    tier1Threshold: Number(r.tier1_threshold),
    tier2Threshold: Number(r.tier2_threshold),
    tier3Threshold: Number(r.tier3_threshold),
    promptStandard: String(r.prompt_standard),
    perspectivePrompt: String(r.perspective_prompt),
    alphaGlobalHeat: Number(r.alpha_global_heat),
    betaRelevance: Number(r.beta_relevance),
  };
}

export function updateLens(lens: Lens): void {
  const db = getDb();
  db.prepare(`
    UPDATE lenses SET
      name = ?, description = ?, keywords_json = ?, entities_json = ?,
      redline_keywords_json = ?, tier1_threshold = ?, tier2_threshold = ?,
      tier3_threshold = ?, prompt_standard = ?, perspective_prompt = ?,
      alpha_global_heat = ?, beta_relevance = ?
    WHERE id = ?
  `).run(
    lens.name,
    lens.description,
    JSON.stringify(lens.keywords),
    JSON.stringify(lens.entities),
    JSON.stringify(lens.redlineKeywords),
    lens.tier1Threshold,
    lens.tier2Threshold,
    lens.tier3Threshold,
    lens.promptStandard,
    lens.perspectivePrompt,
    lens.alphaGlobalHeat,
    lens.betaRelevance,
    lens.id
  );
}

export function listSourcesForOrg(tenantId: string, orgId: string): Source[] {
  const db = getDb();
  const org = getOrganization(orgId);
  const parentId = org?.inheritParentPolicies ? org.parentId : null;
  const rows = db
    .prepare(
      `SELECT * FROM sources
       WHERE tenant_id = '__global__'
          OR (tenant_id = ? AND (org_id IS NULL OR org_id = ? OR org_id = ?))
       ORDER BY tier ASC, name ASC`
    )
    .all(tenantId, orgId, parentId ?? '__none__') as Record<string, unknown>[];
  return rows.map(mapSource);
}

export function listAllSources(): Source[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM sources ORDER BY tier ASC, name ASC').all() as Record<string, unknown>[];
  return rows.map(mapSource);
}

function mapSource(r: Record<string, unknown>): Source {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    orgId: r.org_id ? String(r.org_id) : null,
    name: String(r.name),
    url: String(r.url),
    connectorType: r.connector_type as Source['connectorType'],
    category: String(r.category),
    tier: Number(r.tier) as 1 | 2 | 3,
    enabled: Boolean(r.enabled),
    lastFetchedAt: r.last_fetched_at ? String(r.last_fetched_at) : null,
    lastStatus: String(r.last_status),
    itemCount: Number(r.item_count),
    notes: String(r.notes),
  };
}

export function upsertSource(src: Source): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO sources (id, tenant_id, org_id, name, url, connector_type, category, tier, enabled, last_fetched_at, last_status, item_count, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      url = excluded.url,
      connector_type = excluded.connector_type,
      category = excluded.category,
      tier = excluded.tier,
      enabled = excluded.enabled,
      notes = excluded.notes
  `).run(
    src.id,
    src.tenantId,
    src.orgId,
    src.name,
    src.url,
    src.connectorType,
    src.category,
    src.tier,
    src.enabled ? 1 : 0,
    src.lastFetchedAt,
    src.lastStatus,
    src.itemCount,
    src.notes
  );
}

export function deleteSource(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM sources WHERE id = ?').run(id);
}

export function listEventsWithArticles(tenantScope?: string): EventItem[] {
  const db = getDb();
  const rows = (
    tenantScope
      ? db
          .prepare(`SELECT * FROM events WHERE tenant_scope = '__global__' OR tenant_scope = ? ORDER BY global_heat DESC`)
          .all(tenantScope)
      : db.prepare('SELECT * FROM events ORDER BY global_heat DESC').all()
  ) as Record<string, unknown>[];

  const articlesStmt = db.prepare('SELECT * FROM event_articles WHERE event_id = ? ORDER BY published_at DESC');

  return rows.map((r) => {
    const articles = (articlesStmt.all(String(r.id)) as Record<string, unknown>[]).map(
      (a): EventArticle => ({
        id: String(a.id),
        eventId: String(a.event_id),
        sourceId: String(a.source_id),
        sourceName: String(a.source_name),
        sourceTier: Number(a.source_tier) as 1 | 2 | 3,
        title: String(a.title),
        url: String(a.url),
        snippet: String(a.snippet),
        publishedAt: String(a.published_at),
        scoreA: Number(a.score_a),
        scoreB: Number(a.score_b),
        avgScore: Number(a.avg_score),
        passed: Boolean(a.passed),
      })
    );
    return {
      id: String(r.id),
      tenantScope: String(r.tenant_scope),
      title: String(r.title),
      summary: String(r.summary),
      category: String(r.category),
      entities: JSON.parse(String(r.entities_json)),
      globalHeat: Number(r.global_heat),
      participantCount: Number(r.participant_count),
      sentiment: r.sentiment as EventItem['sentiment'],
      firstSeenAt: String(r.first_seen_at),
      lastUpdatedAt: String(r.last_updated_at),
      articles,
    };
  });
}

export function listPerspectivesForOrg(orgId: string): OrgPerspective[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT p.*, o.name as source_org_name
       FROM org_perspectives p
       LEFT JOIN organizations o ON o.id = p.org_id
       WHERE p.org_id = ? OR p.escalated_to_org_id = ?
       ORDER BY p.is_redline_alert DESC, p.final_score DESC`
    )
    .all(orgId, orgId) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: String(r.id),
    eventId: String(r.event_id),
    orgId: String(r.org_id),
    lensId: String(r.lens_id),
    relevanceScore: Number(r.relevance_score),
    finalScore: Number(r.final_score),
    isRedlineAlert: Boolean(r.is_redline_alert),
    impactSummary: String(r.impact_summary),
    actionAdvice: String(r.action_advice),
    feedback: (r.feedback as OrgPerspective['feedback']) ?? null,
    escalatedToOrgId: r.escalated_to_org_id ? String(r.escalated_to_org_id) : null,
    escalationNote: r.escalation_note ? String(r.escalation_note) : null,
    escalatedAt: r.escalated_at ? String(r.escalated_at) : null,
    escalatedFromOrgName: r.org_id !== orgId && r.source_org_name ? String(r.source_org_name) : null,
  }));
}

export function listPushChannels(orgId: string): PushChannel[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM push_channels WHERE org_id = ?').all(orgId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    orgId: String(r.org_id),
    platform: r.platform as PushChannel['platform'],
    name: String(r.name),
    webhookUrl: String(r.webhook_url),
    enabled: Boolean(r.enabled),
    pushDaily: Boolean(r.push_daily),
    pushRedline: Boolean(r.push_redline),
    lastPushedAt: r.last_pushed_at ? String(r.last_pushed_at) : null,
    lastPushStatus: String(r.last_push_status),
  }));
}
