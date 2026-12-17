-- HotAI Intel Hub — 生产级多租户 PostgreSQL + pgvector + 行级安全隔离 (RLS) Schema
-- 适用于多租户 SaaS 及大型集团私有化集群部署

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('personal', 'org', 'conglomerate')),
  description TEXT NOT NULL DEFAULT '',
  deploy_mode TEXT NOT NULL DEFAULT 'saas',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  role_type TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  inherit_parent_policies BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS lenses (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  keywords TEXT[] NOT NULL DEFAULT '{}',
  entities TEXT[] NOT NULL DEFAULT '{}',
  redline_keywords TEXT[] NOT NULL DEFAULT '{}',
  interest_embedding vector(1536),
  tier1_threshold INT NOT NULL DEFAULT 60,
  tier2_threshold INT NOT NULL DEFAULT 76,
  tier3_threshold INT NOT NULL DEFAULT 80,
  prompt_standard TEXT NOT NULL,
  perspective_prompt TEXT NOT NULL,
  alpha_global_heat REAL NOT NULL DEFAULT 0.4,
  beta_relevance REAL NOT NULL DEFAULT 0.6
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL, -- '__global__' 表示公共共享池，其余为租户隔离
  org_id TEXT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  url_canon TEXT,
  connector_type TEXT NOT NULL CHECK (connector_type IN ('rss', 'web', 'api', 'social_bridge', 'internal')),
  category TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '' CHECK (topic IN ('', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7')),
  tags TEXT[] NOT NULL DEFAULT '{}', -- 对应 SQLite sources.tags_json
  language TEXT NOT NULL DEFAULT '' CHECK (language IN ('', 'zh', 'en', 'multi')),
  review_required BOOLEAN NOT NULL DEFAULT FALSE,
  preset_managed BOOLEAN NOT NULL DEFAULT FALSE,
  tier SMALLINT NOT NULL CHECK (tier IN (1, 2, 3)),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_fetched_at TIMESTAMPTZ,
  last_status TEXT NOT NULL DEFAULT 'ready',
  item_count INT NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  tenant_scope TEXT NOT NULL DEFAULT '__global__',
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  category TEXT NOT NULL,
  entities TEXT[] NOT NULL DEFAULT '{}',
  embedding vector(1536),
  global_heat REAL NOT NULL DEFAULT 0,
  participant_count INT NOT NULL DEFAULT 1,
  sentiment TEXT NOT NULL DEFAULT 'neutral',
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS event_articles (
  id TEXT PRIMARY KEY,
  tenant_scope TEXT NOT NULL DEFAULT '__global__',
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_tier SMALLINT NOT NULL CHECK (source_tier IN (1, 2, 3)),
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  url_canon TEXT,
  title_hash TEXT,
  canonical_id TEXT,
  snippet TEXT NOT NULL DEFAULT '',
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  score_a REAL NOT NULL,
  score_b REAL NOT NULL,
  avg_score REAL NOT NULL,
  passed BOOLEAN NOT NULL DEFAULT TRUE
);

-- ============================================================
-- 幂等列升级（兼容已有 PostgreSQL 实例平滑升级到 v1.1 三键去重与信源元数据）
-- ============================================================
ALTER TABLE sources ADD COLUMN IF NOT EXISTS url_canon TEXT;
ALTER TABLE sources ADD COLUMN IF NOT EXISTS topic TEXT NOT NULL DEFAULT '';
ALTER TABLE sources ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE sources ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT '';
ALTER TABLE sources ADD COLUMN IF NOT EXISTS review_required BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE sources ADD COLUMN IF NOT EXISTS preset_managed BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE event_articles ADD COLUMN IF NOT EXISTS url_canon TEXT;
ALTER TABLE event_articles ADD COLUMN IF NOT EXISTS title_hash TEXT;
ALTER TABLE event_articles ADD COLUMN IF NOT EXISTS canonical_id TEXT;

CREATE INDEX IF NOT EXISTS idx_pg_orgs_tenant ON organizations(tenant_id);
CREATE INDEX IF NOT EXISTS idx_pg_sources_tenant ON sources(tenant_id);
CREATE INDEX IF NOT EXISTS idx_pg_sources_url_canon ON sources(url_canon);
CREATE INDEX IF NOT EXISTS idx_pg_sources_preset_managed ON sources(tenant_id, preset_managed) WHERE tenant_id = '__global__';
CREATE INDEX IF NOT EXISTS idx_pg_events_tenant_scope ON events(tenant_scope, last_updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_event_articles_event ON event_articles(event_id);
CREATE INDEX IF NOT EXISTS idx_pg_event_articles_url_canon ON event_articles(url_canon);
CREATE INDEX IF NOT EXISTS idx_pg_event_articles_canonical ON event_articles(canonical_id);
CREATE INDEX IF NOT EXISTS idx_pg_event_articles_title_hash ON event_articles(title_hash, published_at);
CREATE INDEX IF NOT EXISTS idx_pg_event_articles_tenant_scope ON event_articles(tenant_scope, published_at DESC);

CREATE TABLE IF NOT EXISTS org_perspectives (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lens_id TEXT NOT NULL REFERENCES lenses(id) ON DELETE CASCADE,
  relevance_score REAL NOT NULL,
  final_score REAL NOT NULL,
  is_redline_alert BOOLEAN NOT NULL DEFAULT FALSE,
  impact_summary TEXT NOT NULL,
  action_advice TEXT NOT NULL,
  feedback TEXT,
  escalated_to_org_id TEXT,
  escalation_note TEXT,
  escalated_at TIMESTAMPTZ,
  UNIQUE(event_id, org_id)
);

CREATE TABLE IF NOT EXISTS push_channels (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('wecom', 'feishu', 'webhook')),
  name TEXT NOT NULL,
  webhook_url TEXT NOT NULL,
  secret TEXT NOT NULL DEFAULT '',
  delivery_mode TEXT NOT NULL DEFAULT 'prod_multi_group' CHECK (delivery_mode IN ('demo_single_group', 'prod_multi_group')),
  title_prefix TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  push_daily BOOLEAN NOT NULL DEFAULT TRUE,
  push_redline BOOLEAN NOT NULL DEFAULT TRUE,
  last_pushed_at TIMESTAMPTZ,
  last_push_status TEXT NOT NULL DEFAULT 'never'
);

CREATE TABLE IF NOT EXISTS push_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  title TEXT NOT NULL,
  payload_preview TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scheduler_config (
  id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  crawl_interval_minutes INT NOT NULL DEFAULT 60 CHECK (crawl_interval_minutes BETWEEN 5 AND 1440),
  daily_push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  daily_push_time TEXT NOT NULL DEFAULT '08:30',
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  last_crawl_at TIMESTAMPTZ,
  last_crawl_status TEXT NOT NULL DEFAULT 'never',
  last_push_at TIMESTAMPTZ,
  last_push_date TEXT,
  last_push_status TEXT NOT NULL DEFAULT 'never',
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scheduler_logs (
  id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL CHECK (job_type IN ('crawl', 'daily_push', 'manual_crawl', 'manual_push')),
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('cron', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('ok', 'partial', 'error', 'skipped')),
  summary TEXT NOT NULL,
  error_message TEXT NOT NULL DEFAULT '',
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS preset_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '1.0.0',
  payload_json JSONB NOT NULL,
  source TEXT NOT NULL DEFAULT 'custom',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_perspectives_org ON org_perspectives(org_id);
CREATE INDEX IF NOT EXISTS idx_pg_scheduler_logs_started ON scheduler_logs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_push_logs_created ON push_logs(created_at DESC);

-- ============================================================
-- 多租户行级安全隔离 (Row-Level Security)
-- 由可信服务在事务内按已认证身份设置 SET LOCAL app.current_tenant_id 和
-- SET LOCAL app.current_org_id。普通连接不得使用表所有者、超级用户或 BYPASSRLS。
-- 租户与组织的开通、公共池写入由独立的管理连接完成。
-- ============================================================
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE lenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_perspectives ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_logs ENABLE ROW LEVEL SECURITY;

-- SET LOCAL 在事务结束后可能留下空串。公共池标识也不能作为可写租户。
CREATE OR REPLACE FUNCTION hotai_current_tenant() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(NULLIF(current_setting('app.current_tenant_id', true), ''), '__global__')
$$;

DROP POLICY IF EXISTS tenant_isolation_tenants ON tenants;
CREATE POLICY tenant_isolation_tenants ON tenants FOR SELECT
  USING (id = hotai_current_tenant());

-- 组织目录在租户内共享，用于父级策略和上报。
DROP POLICY IF EXISTS tenant_isolation_orgs ON organizations;
CREATE POLICY tenant_isolation_orgs ON organizations FOR SELECT
  USING (tenant_id = hotai_current_tenant());

CREATE OR REPLACE FUNCTION hotai_current_org() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT id FROM public.organizations
  WHERE id = NULLIF(current_setting('app.current_org_id', true), '')
    AND tenant_id = hotai_current_tenant()
$$;

CREATE OR REPLACE FUNCTION hotai_inherited_org() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT parent_id FROM public.organizations WHERE id = hotai_current_org() AND inherit_parent_policies
$$;

DROP POLICY IF EXISTS tenant_isolation_lenses ON lenses;
CREATE POLICY tenant_isolation_lenses ON lenses
  USING (tenant_id = hotai_current_tenant() AND org_id = hotai_current_org());
DROP POLICY IF EXISTS inherited_lenses ON lenses;
CREATE POLICY inherited_lenses ON lenses FOR SELECT
  USING (tenant_id = hotai_current_tenant() AND org_id = hotai_inherited_org());

DROP POLICY IF EXISTS tenant_or_global_sources ON sources;
CREATE POLICY tenant_or_global_sources ON sources FOR SELECT
  USING (tenant_id = '__global__' OR (tenant_id = hotai_current_tenant() AND org_id = hotai_inherited_org()));
DROP POLICY IF EXISTS tenant_sources ON sources;
CREATE POLICY tenant_sources ON sources
  USING (tenant_id = hotai_current_tenant() AND (org_id IS NULL OR org_id = hotai_current_org()));

DROP POLICY IF EXISTS tenant_or_global_events ON events;
CREATE POLICY tenant_or_global_events ON events FOR SELECT
  USING (tenant_scope = '__global__');
DROP POLICY IF EXISTS tenant_events ON events;
CREATE POLICY tenant_events ON events
  USING (tenant_scope = hotai_current_tenant());

DROP POLICY IF EXISTS tenant_or_global_event_articles ON event_articles;
CREATE POLICY tenant_or_global_event_articles ON event_articles FOR SELECT
  USING (tenant_scope = '__global__' AND EXISTS (
    SELECT FROM events e WHERE e.id = event_id AND e.tenant_scope = '__global__'
  ));
DROP POLICY IF EXISTS tenant_event_articles ON event_articles;
CREATE POLICY tenant_event_articles ON event_articles
  USING (tenant_scope = hotai_current_tenant() AND EXISTS (
    SELECT FROM events e WHERE e.id = event_id AND e.tenant_scope = event_articles.tenant_scope
  ));

DROP POLICY IF EXISTS tenant_isolation_perspectives ON org_perspectives;
CREATE POLICY tenant_isolation_perspectives ON org_perspectives
  USING (tenant_id = hotai_current_tenant() AND org_id = hotai_current_org())
  WITH CHECK (tenant_id = hotai_current_tenant() AND org_id = hotai_current_org()
    AND EXISTS (SELECT FROM events e WHERE e.id = event_id)
    AND EXISTS (SELECT FROM lenses l WHERE l.id = lens_id AND l.org_id = org_perspectives.org_id)
    AND (escalated_to_org_id IS NULL OR EXISTS (SELECT FROM organizations o WHERE o.id = escalated_to_org_id)));
DROP POLICY IF EXISTS escalated_perspectives ON org_perspectives;
CREATE POLICY escalated_perspectives ON org_perspectives FOR SELECT
  USING (tenant_id = hotai_current_tenant() AND escalated_to_org_id = hotai_current_org());

DROP POLICY IF EXISTS tenant_isolation_push ON push_channels;
CREATE POLICY tenant_isolation_push ON push_channels
  USING (tenant_id = hotai_current_tenant() AND org_id = hotai_current_org());

DROP POLICY IF EXISTS tenant_isolation_push_logs ON push_logs;
CREATE POLICY tenant_isolation_push_logs ON push_logs
  USING (tenant_id = hotai_current_tenant() AND org_id = hotai_current_org());
