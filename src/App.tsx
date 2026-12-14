import React, { useEffect, useState, useCallback } from 'react';
import { Building2, Sparkles, CheckCircle2 } from 'lucide-react';
import { Sidebar, type NavTab } from './components/Sidebar';
import { IntelFeed } from './components/IntelFeed';
import { SourceStudio } from './components/SourceStudio';
import { LensManager } from './components/LensManager';
import { PushBriefing } from './components/PushBriefing';
import { AgentDeploy } from './components/AgentDeploy';
import { PresetWizardModal } from './components/PresetWizardModal';
import { api } from './api';
import type {
  Tenant,
  Organization,
  Lens,
  Source,
  EnrichedEvent,
  LlmStatus,
  WorkspaceModeState,
} from './types';

type SettingsSubTab = 'sources' | 'lens' | 'deploy' | 'workspace';

export default function App() {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceModeState>({
    personalPureMode: false,
    hasDemoTenant: true,
    demoTenantId: 'tenant-ctf',
    personalTenantId: 'tenant-personal',
    updatedAt: '',
  });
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
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('sources');
  const [showPresetWizard, setShowPresetWizard] = useState(false);
  const [bannerToast, setBannerToast] = useState<string | null>(null);

  const [lens, setLens] = useState<Lens | null>(null);
  const [inheritedRedlines, setInheritedRedlines] = useState<string[]>([]);
  const [parentOrgName, setParentOrgName] = useState<string | null>(null);
  const [stats, setStats] = useState({ totalEvents: 0, redlineCount: 0, activeSources: 0, escalatedInboxCount: 0 });
  const [events, setEvents] = useState<EnrichedEvent[]>([]);
  const [sources, setSources] = useState<Source[]>([]);

  const [loading, setLoading] = useState(true);
  const [ingesting, setIngesting] = useState(false);
  const [ingestMessage, setIngestMessage] = useState<string | null>(null);

  const loadBootstrap = useCallback(
    async (preferTenantId?: string, preferOrgId?: string) => {
      const boot = await api.bootstrap();
      setTenants(boot.tenants);
      setOrganizations(boot.organizations);
      setLlm(boot.llm);
      setWorkspaceMode(boot.workspaceMode);

      let nextTenantId = preferTenantId || activeTenantId;
      if (!boot.tenants.some((t) => t.id === nextTenantId)) {
        nextTenantId = boot.tenants[0]?.id || '';
      }

      const orgsOfTenant = boot.organizations.filter((o) => o.tenantId === nextTenantId);
      let nextOrgId = preferOrgId || activeOrgId;
      if (!orgsOfTenant.some((o) => o.id === nextOrgId)) {
        const root = orgsOfTenant.find((o) => !o.parentId) || orgsOfTenant[0];
        nextOrgId = root?.id || '';
      }

      setActiveTenantId(nextTenantId);
      setActiveOrgId(nextOrgId);
      setLoading(false);
    },
    [activeTenantId, activeOrgId]
  );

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
    // Support direct deep links from Feishu 5-section card action buttons (?orgId=...&tab=push|lens|feed)
    const params = new URLSearchParams(window.location.search);
    const qOrgId = params.get('orgId') || undefined;
    const qTab = params.get('tab') as NavTab | null;

    api.bootstrap().then((boot) => {
      setTenants(boot.tenants);
      setOrganizations(boot.organizations);
      setLlm(boot.llm);
      setWorkspaceMode(boot.workspaceMode);

      const matchedOrg = qOrgId ? boot.organizations.find((o) => o.id === qOrgId) : undefined;
      const nextTenantId = matchedOrg?.tenantId || boot.tenants[0]?.id || '';
      const orgsOfTenant = boot.organizations.filter((o) => o.tenantId === nextTenantId);
      const nextOrgId = matchedOrg?.id || orgsOfTenant.find((o) => !o.parentId)?.id || orgsOfTenant[0]?.id || '';
      setActiveTenantId(nextTenantId);
      setActiveOrgId(nextOrgId);

      const pure =
        boot.workspaceMode.personalPureMode &&
        boot.tenants.length === 1 &&
        boot.tenants[0]?.type === 'personal' &&
        boot.organizations.length === 1;

      if (qTab && ['feed', 'sources', 'lens', 'push', 'deploy', 'settings'].includes(qTab)) {
        if (pure && (qTab === 'sources' || qTab === 'lens' || qTab === 'deploy')) {
          setActiveTab('settings');
          setSettingsSubTab(qTab);
        } else {
          setActiveTab(qTab);
        }
      }
      setLoading(false);
    });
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
        `已完成 ${res.sourcesProcessed} 个信源采集：抓取 ${res.itemsFetched} 条原始资讯，经分级双盲打分入选 ${res.articlesAccepted} 条，聚簇更新 ${res.eventsUpdatedOrCreated} 个事件${
          res.errorCount > 0 ? `（${res.errorCount} 个信源异常/降级）` : ''
        }。`
      );
      await loadOrgData(activeOrgId);
    } finally {
      setIngesting(false);
    }
  }

  async function handleEnablePersonalPure() {
    await api.enablePersonalPureMode();
    await loadBootstrap('tenant-personal', 'org-personal-main');
    setActiveTab('feed');
    setBannerToast('已切换为纯净个人 AI 模式：企业演示种子已清理，日常打开即零干扰个人情报站。');
  }

  async function handleLoadDemoEnterprise() {
    await api.loadDemoWorkspace();
    await loadBootstrap('tenant-ctf', 'org-ctf-hq');
    setActiveTab('feed');
    setBannerToast('已一键载入「周大福集团多角色企业演示」数据，可切换各部门体验一鱼多吃效果。');
  }

  if (loading || !activeOrg) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center text-sm">
        正在初始化 HotAI Intel Hub 情报工作台...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex">
      <Sidebar
        tenants={tenants}
        organizations={organizations}
        workspaceMode={workspaceMode}
        activeTenantId={activeTenantId}
        activeOrgId={activeOrgId}
        activeTab={activeTab}
        onSelectTenant={handleSelectTenant}
        onSelectOrg={(id) => setActiveOrgId(id)}
        onSelectTab={setActiveTab}
        onOpenPresetWizard={() => setShowPresetWizard(true)}
        onEnablePersonalPure={handleEnablePersonalPure}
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

      <main className="flex-1 min-w-0 p-6 overflow-y-auto space-y-4">
        {bannerToast && (
          <div className="px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{bannerToast}</span>
            </div>
            <button
              onClick={() => setBannerToast(null)}
              className="text-[11px] text-emerald-300 hover:text-white cursor-pointer shrink-0"
            >
              关闭
            </button>
          </div>
        )}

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

        {/* Unified Clean Settings Tab for Personal Pure Mode */}
        {activeTab === 'settings' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 flex-wrap border-b border-slate-800 pb-3">
              {[
                { id: 'sources' as const, label: '信源配置 (20 实测源)' },
                { id: 'lens' as const, label: '关注词与滤镜 Lens' },
                { id: 'deploy' as const, label: '大模型网关 & Agent API' },
                { id: 'workspace' as const, label: '工作区模式与企业演示' },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setSettingsSubTab(t.id)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    settingsSubTab === t.id
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {settingsSubTab === 'sources' && (
              <SourceStudio org={activeOrg} sources={sources} onRefresh={() => loadOrgData(activeOrgId)} />
            )}
            {settingsSubTab === 'lens' && (
              <LensManager
                org={activeOrg}
                lens={lens}
                inheritedRedlines={inheritedRedlines}
                parentOrgName={parentOrgName}
                onSaved={() => loadOrgData(activeOrgId)}
              />
            )}
            {settingsSubTab === 'deploy' && (
              <AgentDeploy org={activeOrg} llm={llm} onLlmUpdated={(next) => setLlm(next)} />
            )}
            {settingsSubTab === 'workspace' && (
              <div className="max-w-3xl bg-slate-900/70 border border-slate-800 rounded-xl p-6 space-y-4">
                <div className="flex items-center gap-2.5">
                  <Building2 className="w-5 h-5 text-amber-400" />
                  <div>
                    <h2 className="text-sm font-bold text-white">工作区模式与多租户企业扩展</h2>
                    <p className="text-xs text-slate-400">
                      当前为「纯净个人模式」，已隐藏多租户/多角色管理栏；需要演示或拓展 B 端企业时，可一键恢复演示数据或通过 3 步向导快速创建。
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3 flex-wrap pt-2">
                  <button
                    onClick={handleLoadDemoEnterprise}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                  >
                    <Building2 className="w-4 h-4" /> 一键载入企业演示数据（周大福多角色）
                  </button>
                  <button
                    onClick={() => setShowPresetWizard(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" /> 打开 B 端 3 步快速配置向导
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      <PresetWizardModal
        open={showPresetWizard}
        llm={llm}
        onClose={() => setShowPresetWizard(false)}
        onApplied={async ({ tenantId, rootOrgId, summary }) => {
          await loadBootstrap(tenantId, rootOrgId);
          setActiveTab('feed');
          setBannerToast(summary);
        }}
      />
    </div>
  );
}
