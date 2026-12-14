import type {
  Tenant,
  Organization,
  Lens,
  Source,
  EnrichedEvent,
  PushChannel,
  PushDeliveryMode,
  PushMode,
  CopilotSuggestion,
  LlmStatus,
  SchedulerConfig,
  SchedulerRuntime,
  SchedulerLog,
  WorkspaceModeState,
  PresetTemplate,
} from './types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  bootstrap: () =>
    request<{
      tenants: Tenant[];
      organizations: Organization[];
      llm: LlmStatus;
      workspaceMode: WorkspaceModeState;
      scheduler: { config: SchedulerConfig; runtime: SchedulerRuntime };
      deployMode: string;
    }>('/api/bootstrap'),

  getWorkspaceMode: () => request<WorkspaceModeState>('/api/workspace/mode'),

  enablePersonalPureMode: () =>
    request<{ ok: boolean; workspaceMode: WorkspaceModeState }>('/api/workspace/personal-pure', {
      method: 'POST',
    }),

  loadDemoWorkspace: () =>
    request<{ ok: boolean; workspaceMode: WorkspaceModeState }>('/api/workspace/load-demo', {
      method: 'POST',
    }),

  createTenant: (body: { name: string; type: 'personal' | 'org' | 'conglomerate'; description?: string; deployMode?: 'saas' | 'private' }) =>
    request<{ tenantId: string; orgId: string; lensId: string }>('/api/tenants', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  createOrg: (body: { tenantId: string; parentId?: string | null; name: string; roleType: 'division' | 'department'; description?: string; keywords?: string[] }) =>
    request<{ orgId: string; lensId: string }>('/api/organizations', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getPresets: () => request<{ presets: PresetTemplate[] }>('/api/presets'),

  importPreset: (rawPreset: unknown) =>
    request<{ ok: boolean; preset?: PresetTemplate; errors?: string[] }>('/api/presets/import', {
      method: 'POST',
      body: JSON.stringify(rawPreset),
    }),

  applyPreset: (body: {
    presetId: string;
    tenantName?: string;
    tenantSlug?: string;
    deployMode?: 'saas' | 'private';
    selectedRoleKeys?: string[];
    entityReplacement?: string;
    rolePushEnabled?: Record<string, boolean>;
    pushDeliveryMode?: PushDeliveryMode;
    demoWebhookUrl?: string;
    demoSecret?: string;
    roleWebhooks?: Record<string, { webhookUrl?: string; secret?: string }>;
  }) =>
    request<{
      ok: boolean;
      presetId: string;
      tenant: Tenant;
      organizations: Organization[];
      lensesCreated: number;
      sourcesCreated: number;
      pushChannelsCreated: number;
      rootOrgId: string;
      entityApplied: string | null;
      pushDeliveryMode: PushDeliveryMode;
      reusedFactEventsCount: number;
      perspectivesGenerated: number;
    }>('/api/presets/apply', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getFeed: (orgId: string) =>
    request<{
      org: Organization;
      lens: Lens | null;
      inheritedRedlines: string[];
      parentOrgName: string | null;
      stats: {
        totalEvents: number;
        redlineCount: number;
        activeSources: number;
        escalatedInboxCount: number;
      };
      events: EnrichedEvent[];
    }>(`/api/orgs/${orgId}/feed`),

  setFeedback: (perspectiveId: string, feedback: 'useful' | 'noise' | null) =>
    request<{ ok: boolean }>(`/api/perspectives/${perspectiveId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
    }),

  escalatePerspective: (perspectiveId: string, targetOrgId: string, note: string) =>
    request<{ ok: boolean }>(`/api/perspectives/${perspectiveId}/escalate`, {
      method: 'POST',
      body: JSON.stringify({ targetOrgId, note }),
    }),

  getLens: (orgId: string) =>
    request<{ lens: Lens; inheritedRedlines: string[]; parentOrgName: string | null }>(`/api/orgs/${orgId}/lens`),

  updateLens: (orgId: string, lens: Lens) =>
    request<{ ok: boolean; lens: Lens }>(`/api/orgs/${orgId}/lens`, {
      method: 'PUT',
      body: JSON.stringify(lens),
    }),

  getSources: (orgId: string) => request<{ sources: Source[] }>(`/api/orgs/${orgId}/sources`),

  addSource: (
    orgId: string,
    body: Partial<Source> & { scope?: 'global' | 'tenant' | 'org' }
  ) =>
    request<{ ok: boolean; source: Source }>(`/api/orgs/${orgId}/sources`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  toggleSource: (id: string) =>
    request<{ ok: boolean; enabled: boolean }>(`/api/sources/${id}/toggle`, { method: 'PATCH' }),

  deleteSource: (id: string) =>
    request<{ ok: boolean }>(`/api/sources/${id}`, { method: 'DELETE' }),

  discoverSources: (orgId: string, prompt: string) =>
    request<{
      reply: string;
      suggestions: CopilotSuggestion[];
      recommendedKeywords: string[];
    }>(`/api/orgs/${orgId}/copilot/discover`, {
      method: 'POST',
      body: JSON.stringify({ prompt }),
    }),

  runIngest: (orgId: string, sourceId?: string) =>
    request<{
      sourcesProcessed: number;
      itemsFetched: number;
      articlesAccepted: number;
      eventsUpdatedOrCreated: number;
      errorCount: number;
      details: Array<{
        sourceId: string;
        name: string;
        connectorType: string;
        status: string;
        error?: string;
        durationMs: number;
        fetched: number;
        accepted: number;
        sampleTitles: string[];
      }>;
    }>(`/api/orgs/${orgId}/ingest`, {
      method: 'POST',
      body: JSON.stringify({ sourceId }),
    }),

  getScheduler: () =>
    request<{
      config: SchedulerConfig;
      runtime: SchedulerRuntime;
      logs: SchedulerLog[];
    }>('/api/scheduler'),

  updateScheduler: (body: {
    enabled?: boolean;
    crawlIntervalMinutes?: number;
    dailyPushEnabled?: boolean;
    dailyPushTime?: string;
    timezone?: string;
  }) =>
    request<{
      ok: boolean;
      config: SchedulerConfig;
      runtime: SchedulerRuntime;
      logs: SchedulerLog[];
    }>('/api/scheduler', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  triggerSchedulerCrawl: (orgId?: string) =>
    request<{
      ok: boolean;
      skipped?: boolean;
      summary: string;
      log: SchedulerLog;
    }>('/api/scheduler/trigger-crawl', {
      method: 'POST',
      body: JSON.stringify({ orgId }),
    }),

  triggerSchedulerPush: (body: { mode?: PushMode; orgId?: string; channelId?: string }) =>
    request<{
      ok: boolean;
      skipped?: boolean;
      mode: 'dry-run' | 'live';
      summary: string;
      log: SchedulerLog;
      results: Array<{
        channelId: string;
        channelName: string;
        orgId: string;
        orgName: string;
        platform: string;
        ok: boolean;
        signed: boolean;
        statusText: string;
        payload?: Record<string, unknown>;
      }>;
    }>('/api/scheduler/trigger-push', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getPushCenter: (orgId: string) =>
    request<{
      channels: PushChannel[];
      briefing: { title: string; markdown: string; hasRedline: boolean };
      logs: Array<{
        id: string;
        platform: string;
        title: string;
        mode: string;
        status: string;
        created_at: string;
      }>;
    }>(`/api/orgs/${orgId}/push-channels`),

  savePushChannel: (
    orgId: string,
    body: Partial<PushChannel> & { secret?: string; clearSecret?: boolean }
  ) =>
    request<{ ok: boolean; id: string; channel?: PushChannel }>(`/api/orgs/${orgId}/push-channels`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deletePushChannel: (id: string) =>
    request<{ ok: boolean }>(`/api/push-channels/${id}`, { method: 'DELETE' }),

  sendPush: (orgId: string, channelId: string, mode: PushMode) =>
    request<{
      ok: boolean;
      mode: 'dry-run' | 'live';
      statusText: string;
      signed: boolean;
      timestamp?: string;
      deliveryMode: PushDeliveryMode;
      validation: {
        webhookConfigured: boolean;
        isPlaceholderUrl: boolean;
        signatureReady: boolean;
        cardValid: boolean;
        hasFiveSections: boolean;
      };
      payload: Record<string, unknown>;
      markdown: string;
    }>(`/api/orgs/${orgId}/push-channels/${channelId}/send`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),

  updateLlm: (body: { apiKey?: string; clearApiKey?: boolean; baseUrl?: string; fastModel?: string; strongModel?: string }) =>
    request<LlmStatus>('/api/settings/llm', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  testLlm: () =>
    request<{
      ok: boolean;
      latencyMs: number;
      model: string;
      baseUrl: string;
      replyPreview?: string;
      error?: string;
    }>('/api/settings/llm/test', {
      method: 'POST',
    }),
};
