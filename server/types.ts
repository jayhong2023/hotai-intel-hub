export type TenantType = 'personal' | 'org' | 'conglomerate';
export type OrgRoleType = 'personal' | 'hq' | 'division' | 'department';
export type ConnectorType = 'rss' | 'web' | 'api' | 'social_bridge' | 'internal';
export type PushPlatform = 'wecom' | 'feishu' | 'webhook';
export type PushMode = 'dry-run' | 'preview' | 'live';
export type PushDeliveryMode = 'demo_single_group' | 'prod_multi_group';

export interface Tenant {
  id: string;
  name: string;
  type: TenantType;
  description: string;
  deployMode: 'saas' | 'private';
  createdAt: string;
}

export interface Organization {
  id: string;
  tenantId: string;
  parentId: string | null;
  name: string;
  code: string;
  roleType: OrgRoleType;
  description: string;
  inheritParentPolicies: boolean;
}

export interface Lens {
  id: string;
  orgId: string;
  name: string;
  description: string;
  keywords: string[];
  entities: string[];
  redlineKeywords: string[];
  tier1Threshold: number;
  tier2Threshold: number;
  tier3Threshold: number;
  promptStandard: string;
  perspectivePrompt: string;
  alphaGlobalHeat: number;
  betaRelevance: number;
}

export interface Source {
  id: string;
  tenantId: string; // '__global__' for shared public source pool
  orgId: string | null;
  name: string;
  url: string;
  /** Canonicalized URL used as the idempotency / dedupe key. */
  urlCanon?: string;
  connectorType: ConnectorType;
  category: string;
  /** Topic bucket T1..T7 (see presets/personal-ai.json) when provided by the preset. */
  topic?: string;
  tags?: string[];
  language?: 'zh' | 'en' | 'multi' | '';
  /** True when the source's DOM/parser output needs a human sampling check before trusting it. */
  reviewRequired?: boolean;
  tier: 1 | 2 | 3;
  enabled: boolean;
  lastFetchedAt: string | null;
  lastStatus: string;
  itemCount: number;
  notes: string;
}

export interface EventArticle {
  id: string;
  eventId: string;
  sourceId: string;
  sourceName: string;
  sourceTier: 1 | 2 | 3;
  title: string;
  url: string;
  snippet: string;
  publishedAt: string;
  scoreA: number;
  scoreB: number;
  avgScore: number;
  passed: boolean;
}

export interface EventItem {
  id: string;
  tenantScope: string; // '__global__' or private tenantId
  title: string;
  summary: string;
  category: string;
  entities: string[];
  globalHeat: number;
  participantCount: number;
  sentiment: 'positive' | 'neutral' | 'negative';
  firstSeenAt: string;
  lastUpdatedAt: string;
  articles: EventArticle[];
}

export interface OrgPerspective {
  id: string;
  eventId: string;
  orgId: string;
  lensId: string;
  relevanceScore: number;
  finalScore: number;
  isRedlineAlert: boolean;
  impactSummary: string;
  actionAdvice: string;
  feedback: 'useful' | 'noise' | null;
  escalatedToOrgId: string | null;
  escalationNote: string | null;
  escalatedAt: string | null;
  escalatedFromOrgName?: string | null;
}

export interface EnrichedEvent extends EventItem {
  perspective: OrgPerspective;
  siblingPerspectives?: Array<{
    orgId: string;
    orgName: string;
    roleType: OrgRoleType;
    relevanceScore: number;
    isRedlineAlert: boolean;
    impactSummary: string;
    actionAdvice: string;
  }>;
}

export interface PushChannel {
  id: string;
  orgId: string;
  platform: PushPlatform;
  name: string;
  webhookUrl: string;
  hasSecret: boolean;
  maskedSecret: string;
  deliveryMode: PushDeliveryMode;
  titlePrefix: string;
  enabled: boolean;
  pushDaily: boolean;
  pushRedline: boolean;
  lastPushedAt: string | null;
  lastPushStatus: string;
}

export interface PushChannelInternal extends PushChannel {
  secret: string;
}

export interface SchedulerConfig {
  id: string;
  enabled: boolean;
  crawlIntervalMinutes: number;
  dailyPushEnabled: boolean;
  dailyPushTime: string; // HH:mm in timezone
  timezone: string; // e.g. Asia/Shanghai
  lastCrawlAt: string | null;
  lastCrawlStatus: string;
  lastPushAt: string | null;
  lastPushDate: string | null; // YYYY-MM-DD in Asia/Shanghai
  lastPushStatus: string;
  lastError: string;
  updatedAt: string;
}

export interface SchedulerLog {
  id: string;
  jobType: 'crawl' | 'daily_push' | 'manual_crawl' | 'manual_push';
  triggerSource: 'cron' | 'manual';
  status: 'ok' | 'partial' | 'error' | 'skipped';
  summary: string;
  errorMessage: string;
  details: Record<string, unknown>;
  startedAt: string;
  finishedAt: string;
}

export interface WorkspaceModeState {
  personalPureMode: boolean;
  hasDemoTenant: boolean;
  demoTenantId: string;
  personalTenantId: string;
  updatedAt: string;
}

export interface PresetSourceSpec {
  /** Optional stable DB id (e.g. `src-aihot-items-api`) so seeds / presets stay idempotent. */
  id?: string;
  name: string;
  url: string;
  connectorType: ConnectorType;
  category: string;
  tier: 1 | 2 | 3;
  scope?: 'global' | 'tenant' | 'org';
  enabled?: boolean;
  notes?: string;
  tags?: string[];
  topic?: string;
  language?: 'zh' | 'en' | 'multi';
  reviewRequired?: boolean;
}

export interface PresetPushPlaceholder {
  platform: PushPlatform;
  name: string;
  webhookUrl: string;
  enabled?: boolean;
  pushDaily?: boolean;
  pushRedline?: boolean;
}

export interface PresetLensSpec {
  name: string;
  description: string;
  keywords: string[];
  entities: string[];
  redlineKeywords: string[];
  tier1Threshold: number;
  tier2Threshold: number;
  tier3Threshold: number;
  promptStandard: string;
  perspectivePrompt: string;
  alphaGlobalHeat: number;
  betaRelevance: number;
}

export interface PresetRoleSpec {
  key: string;
  name: string;
  code: string;
  roleType: OrgRoleType;
  parentRoleKey: string | null;
  inheritParentPolicies: boolean;
  description: string;
  required?: boolean;
  defaultSelected?: boolean;
  lens: PresetLensSpec;
  sources: PresetSourceSpec[];
  pushPlaceholders: PresetPushPlaceholder[];
}

export interface PresetTemplate {
  id: string;
  name: string;
  version: string;
  industry: string;
  description: string;
  tenant: {
    defaultName: string;
    defaultSlug: string;
    primaryEntity?: string;
    type: TenantType;
    deployMode: 'saas' | 'private';
    description: string;
  };
  sharedSources: PresetSourceSpec[];
  roles: PresetRoleSpec[];
  builtIn?: boolean;
}

export interface CopilotSuggestion {
  name: string;
  url: string;
  connectorType: ConnectorType;
  category: string;
  tier: 1 | 2 | 3;
  reason: string;
  notes: string;
}
