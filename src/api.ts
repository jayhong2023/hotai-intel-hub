import type {
  Tenant,
  Organization,
  Lens,
  Source,
  EnrichedEvent,
  PushChannel,
  CopilotSuggestion,
  LlmStatus,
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
      deployMode: string;
    }>('/api/bootstrap'),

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
      details: Array<{ sourceId: string; name: string; status: string; fetched: number; accepted: number }>;
    }>(`/api/orgs/${orgId}/ingest`, {
      method: 'POST',
      body: JSON.stringify({ sourceId }),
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

  savePushChannel: (orgId: string, body: Partial<PushChannel>) =>
    request<{ ok: boolean; id: string }>(`/api/orgs/${orgId}/push-channels`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deletePushChannel: (id: string) =>
    request<{ ok: boolean }>(`/api/push-channels/${id}`, { method: 'DELETE' }),

  sendPush: (orgId: string, channelId: string, mode: 'preview' | 'live') =>
    request<{
      ok: boolean;
      mode: 'preview' | 'live';
      statusText: string;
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
