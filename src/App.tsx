import React, { useEffect, useState, useCallback } from 'react';
import { Sidebar, type NavTab } from './components/Sidebar';
import { IntelFeed } from './components/IntelFeed';
import { SourceStudio } from './components/SourceStudio';
import { LensManager } from './components/LensManager';
import { PushBriefing } from './components/PushBriefing';
import { AgentDeploy } from './components/AgentDeploy';
import { api } from './api';
import type { Tenant, Organization, Lens, Source, EnrichedEvent, LlmStatus } from './types';

export default function App() {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [llm, setLlm] = useState<LlmStatus>({
    configured: false,
    mode: 'heuristic_fallback',
    baseUrl: 'https://api.deepseek.com/v1',
    fastModel: 'deepseek-chat',
    strongModel: 'deepseek-chat',
  });

  const [activeTenantId, setActiveTenantId] = useState<string>('');
  const [activeOrgId, setActiveOrgId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<NavTab>('feed');

  const [lens, setLens] = useState<Lens | null>(null);
  const [inheritedRedlines, setInheritedRedlines] = useState<string[]>([]);
  const [parentOrgName, setParentOrgName] = useState<string | null>(null);
  const [stats, setStats] = useState({ totalEvents: 0, redlineCount: 0, activeSources: 0, escalatedInboxCount: 0 });
  const [events, setEvents] = useState<EnrichedEvent[]>([]);
  const [sources, setSources] = useState<Source[]>([]);

  const [loading, setLoading] = useState(true);
  const [ingesting, setIngesting] = useState(false);
  const [ingestMessage, setIngestMessage] = useState<string | null>(null);

  const loadBootstrap = useCallback(async (preferTenantId?: string, preferOrgId?: string) => {
    const boot = await api.bootstrap();
    setTenants(boot.tenants);
    setOrganizations(boot.organizations);
    setLlm(boot.llm);

    const nextTenantId = preferTenantId || activeTenantId || boot.tenants[0]?.id || '';
    setActiveTenantId(nextTenantId);

    const orgsOfTenant = boot.organizations.filter((o) => o.tenantId === nextTenantId);
    const nextOrgId =
      preferOrgId ||
      (orgsOfTenant.some((o) => o.id === activeOrgId) ? activeOrgId : orgsOfTenant[0]?.id || '');
    setActiveOrgId(nextOrgId);
    setLoading(false);
  }, [activeTenantId, activeOrgId]);

  const loadOrgData = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const [feedRes, srcRes] = await Promise.all([api.getFeed(orgId), api.getSources(orgId)]);
    setLens(feedRes.lens);
    setInheritedRedlines(feedRes.inheritedRedlines);
    setParentOrgName(feedRes.parentOrgName);
    setStats(feedRes.stats);
    setEvents(feedRes.events);
    setSources(srcRes.sources);
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, []);

  useEffect(() => {
    if (activeOrgId) {
      setIngestMessage(null);
      loadOrgData(activeOrgId);
    }
  }, [activeOrgId, loadOrgData]);

  const activeOrg = organizations.find((o) => o.id === activeOrgId) || null;
  const parentOrg = activeOrg?.parentId
    ? organizations.find((o) => o.id === activeOrg.parentId) || null
    : null;

  function handleSelectTenant(tenantId: string) {
    setActiveTenantId(tenantId);
    const orgsOfTenant = organizations.filter((o) => o.tenantId === tenantId);
    const root = orgsOfTenant.find((o) => !o.parentId) || orgsOfTenant[0];
    if (root) setActiveOrgId(root.id);
  }

  async function handleRunIngest() {
    if (!activeOrgId) return;
    setIngesting(true);
    setIngestMessage(null);
    try {
      const res = await api.runIngest(activeOrgId);
      setIngestMessage(
        `已完成 ${res.sourcesProcessed} 个信源采集：抓取 ${res.itemsFetched} 条原始资讯，经 L1/L2/L3 分级双盲打分入选 ${res.articlesAccepted} 条，聚簇更新 ${res.eventsUpdatedOrCreated} 个事件。`
      );
      await loadOrgData(activeOrgId);
    } finally {
      setIngesting(false);
    }
  }

  if (loading || !activeOrg) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center text-sm">
        正在初始化 HotAI Intel Hub 多租户情报工作台...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex">
      <Sidebar
        tenants={tenants}
        organizations={organizations}
        activeTenantId={activeTenantId}
        activeOrgId={activeOrgId}
        activeTab={activeTab}
        onSelectTenant={handleSelectTenant}
        onSelectOrg={(id) => setActiveOrgId(id)}
        onSelectTab={setActiveTab}
        onCreateTenant={async (payload) => {
          const created = await api.createTenant(payload);
          await loadBootstrap(created.tenantId, created.orgId);
          setActiveTab('sources');
        }}
        onCreateOrg={async (payload) => {
          const created = await api.createOrg(payload);
          await loadBootstrap(payload.tenantId, created.orgId);
          setActiveTab('lens');
        }}
      />

      <main className="flex-1 min-w-0 p-6 overflow-y-auto">
        {activeTab === 'feed' && (
          <IntelFeed
            org={activeOrg}
            parentOrg={parentOrg}
            inheritedRedlines={inheritedRedlines}
            stats={stats}
            events={events}
            ingesting={ingesting}
            ingestMessage={ingestMessage}
            onRunIngest={handleRunIngest}
            onFeedback={async (pid, fb) => {
              await api.setFeedback(pid, fb);
              await loadOrgData(activeOrgId);
            }}
            onEscalate={async (pid, targetOrgId, note) => {
              await api.escalatePerspective(pid, targetOrgId, note);
              await loadOrgData(activeOrgId);
            }}
          />
        )}

        {activeTab === 'sources' && (
          <SourceStudio org={activeOrg} sources={sources} onRefresh={() => loadOrgData(activeOrgId)} />
        )}

        {activeTab === 'lens' && (
          <LensManager
            org={activeOrg}
            lens={lens}
            inheritedRedlines={inheritedRedlines}
            parentOrgName={parentOrgName}
            onSaved={() => loadOrgData(activeOrgId)}
          />
        )}

        {activeTab === 'push' && <PushBriefing org={activeOrg} />}

        {activeTab === 'deploy' && (
          <AgentDeploy org={activeOrg} llm={llm} onLlmUpdated={(next) => setLlm(next)} />
        )}
      </main>
    </div>
  );
}
