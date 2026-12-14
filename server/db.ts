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
  PushChannelInternal,
  SchedulerConfig,
  SchedulerLog,
  PresetTemplate,
} from './types.ts';
import { canonicalizeUrl, computeTitleHash, extractCanonicalId } from './engine/dedupe.ts';

let dbInstance: DatabaseSync | null = null;
let currentDbPath: string | null = null;

function resolveDbPath(): string {
  return process.env.DB_PATH || path.join(process.cwd(), 'data', 'hotai.db');
}

export function getDb(): DatabaseSync {
  const targetPath = resolveDbPath();
  if (dbInstance && currentDbPath === targetPath) return dbInstance;
  if (dbInstance && currentDbPath !== targetPath) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
    dbInstance = null;
  }
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
    dbInstance = null;
    currentDbPath = null;
  }
}

export function withTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec('BEGIN');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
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
      url_canon TEXT,
      connector_type TEXT NOT NULL,
      category TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      language TEXT NOT NULL DEFAULT '',
      review_required INTEGER NOT NULL DEFAULT 0,
      preset_managed INTEGER NOT NULL DEFAULT 0,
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
      url_canon TEXT,
      title_hash TEXT,
      canonical_id TEXT,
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
      secret TEXT NOT NULL DEFAULT '',
      delivery_mode TEXT NOT NULL DEFAULT 'prod_multi_group',
      title_prefix TEXT NOT NULL DEFAULT '',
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

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduler_config (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      crawl_interval_minutes INTEGER NOT NULL DEFAULT 60,
      daily_push_enabled INTEGER NOT NULL DEFAULT 1,
      daily_push_time TEXT NOT NULL DEFAULT '08:30',
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      last_crawl_at TEXT,
      last_crawl_status TEXT NOT NULL DEFAULT 'never',
      last_push_at TEXT,
      last_push_date TEXT,
      last_push_status TEXT NOT NULL DEFAULT 'never',
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduler_logs (
      id TEXT PRIMARY KEY,
      job_type TEXT NOT NULL,
      trigger_source TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      error_message TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS preset_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '1.0.0',
      payload_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'custom',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orgs_tenant ON organizations(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_sources_tenant ON sources(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_articles_event ON event_articles(event_id);
    CREATE INDEX IF NOT EXISTS idx_perspectives_org ON org_perspectives(org_id);
    CREATE INDEX IF NOT EXISTS idx_scheduler_logs_started ON scheduler_logs(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_push_logs_created ON push_logs(created_at DESC);
  `);

  // Safe migration for pre-existing databases lacking new push_channels columns
  const pushCols = db.prepare('PRAGMA table_info(push_channels)').all() as Array<{ name: string }>;
  if (!pushCols.some((c) => c.name === 'secret')) {
    db.exec("ALTER TABLE push_channels ADD COLUMN secret TEXT NOT NULL DEFAULT '';");
  }
  if (!pushCols.some((c) => c.name === 'delivery_mode')) {
    db.exec("ALTER TABLE push_channels ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'prod_multi_group';");
  }
  if (!pushCols.some((c) => c.name === 'title_prefix')) {
    db.exec("ALTER TABLE push_channels ADD COLUMN title_prefix TEXT NOT NULL DEFAULT '';");
  }

  // Safe migration for pre-existing databases lacking source metadata / three-key dedupe columns
  const sourceCols = db.prepare('PRAGMA table_info(sources)').all() as Array<{ name: string }>;
  const addSourceCol = (name: string, ddl: string) => {
    if (!sourceCols.some((c) => c.name === name)) db.exec(`ALTER TABLE sources ADD COLUMN ${ddl};`);
  };
  addSourceCol('url_canon', 'url_canon TEXT');
  addSourceCol('tags_json', "tags_json TEXT NOT NULL DEFAULT '[]'");
  addSourceCol('topic', "topic TEXT NOT NULL DEFAULT ''");
  addSourceCol('language', "language TEXT NOT NULL DEFAULT ''");
  addSourceCol('review_required', 'review_required INTEGER NOT NULL DEFAULT 0');
  addSourceCol('preset_managed', 'preset_managed INTEGER NOT NULL DEFAULT 0');

  const articleCols = db.prepare('PRAGMA table_info(event_articles)').all() as Array<{ name: string }>;
  const addArticleCol = (name: string, ddl: string) => {
    if (!articleCols.some((c) => c.name === name)) db.exec(`ALTER TABLE event_articles ADD COLUMN ${ddl};`);
  };
  addArticleCol('url_canon', 'url_canon TEXT');
  addArticleCol('title_hash', 'title_hash TEXT');
  addArticleCol('canonical_id', 'canonical_id TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sources_url_canon ON sources(url_canon);
    CREATE INDEX IF NOT EXISTS idx_articles_url_canon ON event_articles(url_canon);
    CREATE INDEX IF NOT EXISTS idx_articles_canonical ON event_articles(canonical_id);
    CREATE INDEX IF NOT EXISTS idx_articles_title_hash ON event_articles(title_hash, published_at);
  `);

  // Backfill dedupe keys for rows created before these columns existed
  const missingSourceCanon = db.prepare('SELECT id, url FROM sources WHERE url_canon IS NULL').all() as Array<{
    id: string;
    url: string;
  }>;
  const updSourceCanon = db.prepare('UPDATE sources SET url_canon = ? WHERE id = ?');
  for (const row of missingSourceCanon) {
    updSourceCanon.run(canonicalizeUrl(row.url), row.id);
  }

  const missingArticleKeys = db
    .prepare('SELECT id, url, title FROM event_articles WHERE url_canon IS NULL OR title_hash IS NULL OR canonical_id IS NULL')
    .all() as Array<{ id: string; url: string; title: string }>;
  const updArticleKeys = db.prepare('UPDATE event_articles SET url_canon = ?, title_hash = ?, canonical_id = ? WHERE id = ?');
  for (const row of missingArticleKeys) {
    const urlCanon = canonicalizeUrl(row.url);
    updArticleKeys.run(
      urlCanon,
      computeTitleHash(row.title),
      extractCanonicalId({ url: row.url }) || `url:${urlCanon}`,
      row.id
    );
  }

  // Ensure default scheduler config exists
  const sched = db.prepare("SELECT id FROM scheduler_config WHERE id = 'default'").get();
  if (!sched) {
    const now = new Date().toISOString();
    const defaultEnabled = process.env.SCHEDULER_ENABLED === 'false' ? 0 : 1;
    const parsedInterval = Number(process.env.SCHEDULER_CRAWL_INTERVAL_MINUTES);
    const defaultInterval = Number.isFinite(parsedInterval)
      ? Math.max(5, Math.min(1440, Math.round(parsedInterval)))
      : 60;
    const defaultPushTime = /^\d{2}:\d{2}$/.test(process.env.SCHEDULER_DAILY_PUSH_TIME || '')
      ? String(process.env.SCHEDULER_DAILY_PUSH_TIME)
      : '08:30';
    const defaultTz = process.env.SCHEDULER_TIMEZONE || 'Asia/Shanghai';
    db.prepare(`
      INSERT INTO scheduler_config (
        id, enabled, crawl_interval_minutes, daily_push_enabled, daily_push_time, timezone,
        last_crawl_at, last_crawl_status, last_push_at, last_push_date, last_push_status, last_error, updated_at
      ) VALUES ('default', ?, ?, 1, ?, ?, NULL, 'never', NULL, NULL, 'never', '', ?)
    `).run(defaultEnabled, defaultInterval, defaultPushTime, defaultTz, now);
  }
}

export function maskSecret(secret: string): string {
  if (!secret) return '';
  if (secret.length <= 6) return '****';
  return `${secret.slice(0, 2)}****${secret.slice(-2)}`;
}

// --- App Settings ---
export function getAppSetting<T>(key: string, fallback: T): T {
  const db = getDb();
  const row = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(key) as
    | { value_json: string }
    | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return fallback;
  }
}

export function setAppSetting<T>(key: string, value: T): string {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value), now);
  return now;
}

// --- Tenants & Organizations ---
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

export function getTenant(tenantId: string): Tenant | null {
  const db = getDb();
  const r = db.prepare('SELECT * FROM tenants WHERE id = ?').get(tenantId) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    id: String(r.id),
    name: String(r.name),
    type: r.type as Tenant['type'],
    description: String(r.description),
    deployMode: r.deploy_mode as Tenant['deployMode'],
    createdAt: String(r.created_at),
  };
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

// --- Lenses ---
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

// --- Sources ---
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
  const url = String(r.url);
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    orgId: r.org_id ? String(r.org_id) : null,
    name: String(r.name),
    url,
    urlCanon: r.url_canon ? String(r.url_canon) : canonicalizeUrl(url),
    connectorType: r.connector_type as Source['connectorType'],
    category: String(r.category),
    topic: String(r.topic || ''),
    tags: (() => {
      try {
        const parsed = JSON.parse(String(r.tags_json || '[]'));
        return Array.isArray(parsed) ? parsed.map((t) => String(t)) : [];
      } catch {
        return [];
      }
    })(),
    language: (String(r.language || '') as Source['language']) || '',
    reviewRequired: Boolean(r.review_required),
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
    INSERT INTO sources (
      id, tenant_id, org_id, name, url, url_canon, connector_type, category, topic, tags_json, language,
      review_required, tier, enabled, last_fetched_at, last_status, item_count, notes
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      url = excluded.url,
      url_canon = excluded.url_canon,
      connector_type = excluded.connector_type,
      category = excluded.category,
      topic = excluded.topic,
      tags_json = excluded.tags_json,
      language = excluded.language,
      review_required = excluded.review_required,
      tier = excluded.tier,
      enabled = excluded.enabled,
      notes = excluded.notes
  `).run(
    src.id,
    src.tenantId,
    src.orgId,
    src.name,
    src.url,
    src.urlCanon || canonicalizeUrl(src.url),
    src.connectorType,
    src.category,
    src.topic || '',
    JSON.stringify(src.tags || []),
    src.language || '',
    src.reviewRequired ? 1 : 0,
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

// --- Events & Perspectives ---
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

// --- Push Channels (Public masked vs Internal with secret) ---
function mapPushChannelInternal(r: Record<string, unknown>): PushChannelInternal {
  const secret = String(r.secret || '');
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    platform: r.platform as PushChannel['platform'],
    name: String(r.name),
    webhookUrl: String(r.webhook_url),
    hasSecret: secret.length > 0,
    maskedSecret: maskSecret(secret),
    secret,
    deliveryMode: (r.delivery_mode === 'demo_single_group' ? 'demo_single_group' : 'prod_multi_group'),
    titlePrefix: String(r.title_prefix || ''),
    enabled: Boolean(r.enabled),
    pushDaily: Boolean(r.push_daily),
    pushRedline: Boolean(r.push_redline),
    lastPushedAt: r.last_pushed_at ? String(r.last_pushed_at) : null,
    lastPushStatus: String(r.last_push_status),
  };
}

export function stripPushChannelSecret(ch: PushChannelInternal): PushChannel {
  const { secret: _secret, ...pub } = ch;
  return pub;
}

export function listPushChannels(orgId: string): PushChannel[] {
  return listPushChannelsInternal(orgId).map(stripPushChannelSecret);
}

export function listPushChannelsInternal(orgId?: string): PushChannelInternal[] {
  const db = getDb();
  const rows = (
    orgId
      ? db.prepare('SELECT * FROM push_channels WHERE org_id = ?').all(orgId)
      : db.prepare('SELECT * FROM push_channels').all()
  ) as Record<string, unknown>[];
  return rows.map(mapPushChannelInternal);
}

export function getPushChannelInternal(channelId: string): PushChannelInternal | null {
  const db = getDb();
  const r = db.prepare('SELECT * FROM push_channels WHERE id = ?').get(channelId) as Record<string, unknown> | undefined;
  return r ? mapPushChannelInternal(r) : null;
}

// --- Scheduler Config & Logs ---
export function getSchedulerConfig(): SchedulerConfig {
  const db = getDb();
  const r = db.prepare("SELECT * FROM scheduler_config WHERE id = 'default'").get() as Record<string, unknown>;
  return {
    id: String(r.id),
    enabled: Boolean(r.enabled),
    crawlIntervalMinutes: Number(r.crawl_interval_minutes),
    dailyPushEnabled: Boolean(r.daily_push_enabled),
    dailyPushTime: String(r.daily_push_time),
    timezone: String(r.timezone),
    lastCrawlAt: r.last_crawl_at ? String(r.last_crawl_at) : null,
    lastCrawlStatus: String(r.last_crawl_status),
    lastPushAt: r.last_push_at ? String(r.last_push_at) : null,
    lastPushDate: r.last_push_date ? String(r.last_push_date) : null,
    lastPushStatus: String(r.last_push_status),
    lastError: String(r.last_error || ''),
    updatedAt: String(r.updated_at),
  };
}

export function saveSchedulerConfig(patch: Partial<SchedulerConfig>): SchedulerConfig {
  const current = getSchedulerConfig();
  const next: SchedulerConfig = {
    ...current,
    ...patch,
    id: 'default',
    updatedAt: new Date().toISOString(),
  };
  const db = getDb();
  db.prepare(`
    UPDATE scheduler_config SET
      enabled = ?,
      crawl_interval_minutes = ?,
      daily_push_enabled = ?,
      daily_push_time = ?,
      timezone = ?,
      last_crawl_at = ?,
      last_crawl_status = ?,
      last_push_at = ?,
      last_push_date = ?,
      last_push_status = ?,
      last_error = ?,
      updated_at = ?
    WHERE id = 'default'
  `).run(
    next.enabled ? 1 : 0,
    next.crawlIntervalMinutes,
    next.dailyPushEnabled ? 1 : 0,
    next.dailyPushTime,
    next.timezone,
    next.lastCrawlAt,
    next.lastCrawlStatus,
    next.lastPushAt,
    next.lastPushDate,
    next.lastPushStatus,
    next.lastError,
    next.updatedAt
  );
  return next;
}

export function insertSchedulerLog(log: SchedulerLog): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO scheduler_logs (
      id, job_type, trigger_source, status, summary, error_message, details_json, started_at, finished_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    log.id,
    log.jobType,
    log.triggerSource,
    log.status,
    log.summary,
    log.errorMessage,
    JSON.stringify(log.details),
    log.startedAt,
    log.finishedAt
  );
}

export function listSchedulerLogs(limit = 20): SchedulerLog[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM scheduler_logs ORDER BY started_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(100, limit))) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    jobType: r.job_type as SchedulerLog['jobType'],
    triggerSource: r.trigger_source as SchedulerLog['triggerSource'],
    status: r.status as SchedulerLog['status'],
    summary: String(r.summary),
    errorMessage: String(r.error_message || ''),
    details: (() => {
      try {
        return JSON.parse(String(r.details_json || '{}')) as Record<string, unknown>;
      } catch {
        return {};
      }
    })(),
    startedAt: String(r.started_at),
    finishedAt: String(r.finished_at),
  }));
}

// --- Custom Preset Templates ---
export function listCustomPresetTemplates(): PresetTemplate[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM preset_templates ORDER BY updated_at DESC').all() as Record<string, unknown>[];
  const result: PresetTemplate[] = [];
  for (const r of rows) {
    try {
      const parsed = JSON.parse(String(r.payload_json)) as PresetTemplate;
      result.push({ ...parsed, builtIn: false });
    } catch {
      // skip corrupt row
    }
  }
  return result;
}

export function saveCustomPresetTemplate(preset: PresetTemplate): void {
  const db = getDb();
  const now = new Date().toISOString();
  const cleanPreset: PresetTemplate = { ...preset, builtIn: false };
  db.prepare(`
    INSERT INTO preset_templates (id, name, version, payload_json, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'custom', ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      version = excluded.version,
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `).run(cleanPreset.id, cleanPreset.name, cleanPreset.version, JSON.stringify(cleanPreset), now, now);
}
