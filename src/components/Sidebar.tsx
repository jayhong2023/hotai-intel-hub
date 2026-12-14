import React, { useState } from 'react';
import {
  Flame,
  Radar,
  Sliders,
  Send,
  Terminal,
  Building2,
  User,
  Plus,
  ShieldCheck,
  GitBranch,
  Layers,
  X,
  Sparkles,
  Settings,
  Minimize2,
} from 'lucide-react';
import type { Tenant, Organization, WorkspaceModeState } from '../types';

export type NavTab = 'feed' | 'sources' | 'lens' | 'push' | 'deploy' | 'settings';

interface SidebarProps {
  tenants: Tenant[];
  organizations: Organization[];
  workspaceMode: WorkspaceModeState;
  activeTenantId: string;
  activeOrgId: string;
  activeTab: NavTab;
  onSelectTenant: (tenantId: string) => void;
  onSelectOrg: (orgId: string) => void;
  onSelectTab: (tab: NavTab) => void;
  onOpenPresetWizard: () => void;
  onEnablePersonalPure: () => Promise<void>;
  onCreateTenant: (payload: { name: string; type: 'personal' | 'org' | 'conglomerate'; deployMode: 'saas' | 'private' }) => Promise<void>;
  onCreateOrg: (payload: { tenantId: string; parentId: string | null; name: string; roleType: 'division' | 'department'; keywords: string[] }) => Promise<void>;
}

export const Sidebar: React.FC<SidebarProps> = ({
  tenants,
  organizations,
  workspaceMode,
  activeTenantId,
  activeOrgId,
  activeTab,
  onSelectTenant,
  onSelectOrg,
  onSelectTab,
  onOpenPresetWizard,
  onEnablePersonalPure,
  onCreateTenant,
  onCreateOrg,
}) => {
  const [showTenantModal, setShowTenantModal] = useState(false);
  const [showOrgModal, setShowOrgModal] = useState(false);
  const [newTenantName, setNewTenantName] = useState('');
  const [newTenantType, setNewTenantType] = useState<'personal' | 'org' | 'conglomerate'>('conglomerate');
  const [newDeployMode, setNewDeployMode] = useState<'saas' | 'private'>('saas');

  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgRole, setNewOrgRole] = useState<'division' | 'department'>('department');
  const [newOrgKeywords, setNewOrgKeywords] = useState('');

  const isSinglePersonalSpace =
    tenants.length === 1 && tenants[0]?.type === 'personal' && organizations.length === 1;
  const isPersonalPureView = workspaceMode.personalPureMode && isSinglePersonalSpace;

  const activeTenant = tenants.find((t) => t.id === activeTenantId);
  const tenantOrgs = organizations.filter((o) => o.tenantId === activeTenantId);
  const rootOrg = tenantOrgs.find((o) => !o.parentId) || tenantOrgs[0];
  const childOrgs = tenantOrgs.filter((o) => o.parentId);

  const personalNavItems: Array<{ id: NavTab; label: string; sub: string; icon: React.ReactNode }> = [
    { id: 'feed', label: '今日热点', sub: '20 实测 AI 源聚簇榜单', icon: <Flame className="w-4 h-4" /> },
    { id: 'push', label: '每日简报', sub: '飞书 5 段卡片 & Cron 定时', icon: <Send className="w-4 h-4" /> },
    { id: 'settings', label: '设置', sub: '信源 / 关注词 / 模型 / 模式', icon: <Settings className="w-4 h-4" /> },
  ];

  const fullNavItems: Array<{ id: NavTab; label: string; sub: string; icon: React.ReactNode }> = [
    { id: 'feed', label: '情报热榜', sub: '事件聚簇 & 视角研判', icon: <Flame className="w-4 h-4" /> },
    { id: 'sources', label: '信源对话 & 后台', sub: '交流定源 + 固化配置', icon: <Radar className="w-4 h-4" /> },
    { id: 'lens', label: '情报滤镜 Lens', sub: '阈值、Prompt与继承策略', icon: <Sliders className="w-4 h-4" /> },
    { id: 'push', label: '企微/飞书推送', sub: '每日简报 & Cron 调度', icon: <Send className="w-4 h-4" /> },
    { id: 'deploy', label: 'Agent & 私有化', sub: 'MCP API / 模型网关 / Docker', icon: <Terminal className="w-4 h-4" /> },
  ];

  const navItems = isPersonalPureView ? personalNavItems : fullNavItems;

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    if (!newTenantName.trim()) return;
    await onCreateTenant({ name: newTenantName.trim(), type: newTenantType, deployMode: newDeployMode });
    setNewTenantName('');
    setShowTenantModal(false);
  }

  async function handleCreateOrg(e: React.FormEvent) {
    e.preventDefault();
    if (!newOrgName.trim()) return;
    const kw = newOrgKeywords
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    await onCreateOrg({
      tenantId: activeTenantId,
      parentId: rootOrg ? rootOrg.id : null,
      name: newOrgName.trim(),
      roleType: newOrgRole,
      keywords: kw,
    });
    setNewOrgName('');
    setNewOrgKeywords('');
    setShowOrgModal(false);
  }

  return (
    <aside className="w-72 shrink-0 bg-slate-900/90 border-r border-slate-800 flex flex-col h-screen sticky top-0">
      {/* Brand */}
      <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-amber-500 via-orange-500 to-rose-600 flex items-center justify-center shadow-lg shadow-orange-500/20">
            <Layers className="w-4 h-4 text-white" />
          </div>
          <div>
            <div className="font-bold text-sm tracking-wide text-slate-100">HotAI Intel Hub</div>
            <div className="text-[11px] text-slate-400">
              {isPersonalPureView ? '个人纯净 AI 情报站' : '多租户 AI 情报聚合中枢'}
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Tenant Switcher & Org Tree — Automatically hidden in Personal Pure Zero-Distraction Mode */}
      {!isPersonalPureView && (
        <>
          <div className="p-3.5 border-b border-slate-800/80">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                多租户空间 (Tenant)
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={onOpenPresetWizard}
                  className="text-[11px] text-amber-400 hover:text-amber-300 flex items-center gap-0.5 cursor-pointer font-semibold"
                  title="3步快速装配企业/多角色模板"
                >
                  <Sparkles className="w-3 h-3" /> 模板新建
                </button>
                <button
                  onClick={() => setShowTenantModal(true)}
                  className="text-[11px] text-slate-400 hover:text-slate-200 flex items-center gap-0.5 cursor-pointer"
                  title="手动空白创建"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {tenants.map((t) => {
                const active = t.id === activeTenantId;
                return (
                  <button
                    key={t.id}
                    onClick={() => onSelectTenant(t.id)}
                    className={`w-full text-left px-3 py-2 rounded-lg border transition-all cursor-pointer ${
                      active
                        ? 'bg-amber-500/15 border-amber-500/50 text-amber-100'
                        : 'bg-slate-950/50 border-slate-800/80 text-slate-300 hover:border-slate-700 hover:bg-slate-800/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {t.type === 'personal' ? (
                          <User className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        ) : (
                          <Building2 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        )}
                        <span className="text-xs font-semibold truncate">{t.name}</span>
                      </div>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                          t.deployMode === 'private'
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                        }`}
                      >
                        {t.deployMode === 'private' ? '私有化' : 'SaaS'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Hierarchical Org Tree */}
          <div className="p-3.5 border-b border-slate-800/80 max-h-52 overflow-y-auto">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                <GitBranch className="w-3 h-3" /> 组织架构视图
              </span>
              {activeTenant?.type !== 'personal' && (
                <button
                  onClick={() => setShowOrgModal(true)}
                  className="text-[11px] text-amber-400 hover:text-amber-300 flex items-center gap-0.5 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> 下属组织
                </button>
              )}
            </div>
            <div className="space-y-1">
              {rootOrg && (
                <button
                  onClick={() => onSelectOrg(rootOrg.id)}
                  className={`w-full text-left px-2.5 py-2 rounded-lg text-xs transition-all cursor-pointer ${
                    activeOrgId === rootOrg.id
                      ? 'bg-slate-800 text-white font-semibold ring-1 ring-amber-500/40'
                      : 'text-slate-300 hover:bg-slate-800/50'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="truncate">{rootOrg.name}</span>
                    {rootOrg.roleType === 'hq' && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 shrink-0">HQ</span>
                    )}
                  </div>
                </button>
              )}

              {childOrgs.length > 0 && (
                <div className="pl-3 ml-2 border-l border-slate-800 space-y-1 mt-1">
                  {childOrgs.map((org) => (
                    <button
                      key={org.id}
                      onClick={() => onSelectOrg(org.id)}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer ${
                        activeOrgId === org.id
                          ? 'bg-slate-800 text-amber-200 font-medium ring-1 ring-amber-500/40'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate">{org.name}</span>
                        {org.inheritParentPolicies && (
                          <span title="继承上级红线策略">
                            <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
                          </span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Navigation */}
      <nav className="p-3 flex-1 overflow-y-auto space-y-1">
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectTab(item.id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all text-left cursor-pointer ${
                active
                  ? 'bg-gradient-to-r from-amber-500/20 to-orange-500/10 text-amber-200 border border-amber-500/30'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
              }`}
            >
              <span className={active ? 'text-amber-400' : 'text-slate-500'}>{item.icon}</span>
              <div className="min-w-0">
                <div className="text-xs font-semibold">{item.label}</div>
                <div className="text-[10px] text-slate-500 truncate">{item.sub}</div>
              </div>
            </button>
          );
        })}
      </nav>

      {/* Bottom Mode Switch / Low-Weight Scene Creator */}
      <div className="p-3 border-t border-slate-800/80 space-y-1.5">
        {isPersonalPureView ? (
          <button
            onClick={onOpenPresetWizard}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[11px] text-slate-400 hover:text-amber-300 hover:bg-slate-800/60 border border-dashed border-slate-800 hover:border-amber-500/40 transition-all cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> 新建场景 / 企业空间
          </button>
        ) : (
          <button
            onClick={onEnablePersonalPure}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[11px] text-slate-400 hover:text-sky-300 hover:bg-slate-800/60 border border-slate-800 transition-all cursor-pointer"
            title="隐藏演示企业，切回纯净零干扰个人 AI 情报站"
          >
            <Minimize2 className="w-3.5 h-3.5" /> 切换为纯净个人模式
          </button>
        )}
      </div>

      {/* Create Tenant Modal */}
      {showTenantModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleCreateTenant} className="bg-slate-900 border border-slate-700 rounded-xl p-5 w-full max-w-md space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">创建空白租户空间</h3>
              <button type="button" onClick={() => setShowTenantModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">租户/客户名称</label>
              <input
                value={newTenantName}
                onChange={(e) => setNewTenantName(e.target.value)}
                placeholder="例如：华润集团 / 个人投研站 / 新消费品牌A"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-amber-500"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">租户类型</label>
                <select
                  value={newTenantType}
                  onChange={(e) => setNewTenantType(e.target.value as 'personal' | 'org' | 'conglomerate')}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
                >
                  <option value="personal">个人空间</option>
                  <option value="org">单组织/团队</option>
                  <option value="conglomerate">大型多级集团</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">部署模式</label>
                <select
                  value={newDeployMode}
                  onChange={(e) => setNewDeployMode(e.target.value as 'saas' | 'private')}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
                >
                  <option value="saas">多租户 SaaS</option>
                  <option value="private">独立私有化部署</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowTenantModal(false)} className="px-3 py-1.5 text-xs text-slate-300 hover:text-white cursor-pointer">
                取消
              </button>
              <button type="submit" className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer">
                创建空间
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Sub-Org Modal */}
      {showOrgModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleCreateOrg} className="bg-slate-900 border border-slate-700 rounded-xl p-5 w-full max-w-md space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">新增下属组织（自动继承集团红线）</h3>
              <button type="button" onClick={() => setShowOrgModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">组织/部门名称</label>
              <input
                value={newOrgName}
                onChange={(e) => setNewOrgName(e.target.value)}
                placeholder="例如：电商直播事业部 / 海外拓展部"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-amber-500"
                required
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">层级角色</label>
              <select
                value={newOrgRole}
                onChange={(e) => setNewOrgRole(e.target.value as 'division' | 'department')}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
              >
                <option value="division">子公司 / 事业群 (Division)</option>
                <option value="department">职能部门 / 中心 (Department)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">初始关注关键词（逗号分隔）</label>
              <input
                value={newOrgKeywords}
                onChange={(e) => setNewOrgKeywords(e.target.value)}
                placeholder="例如：直播间, 轻克重, 抖音, 转化率"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowOrgModal(false)} className="px-3 py-1.5 text-xs text-slate-300 hover:text-white cursor-pointer">
                取消
              </button>
              <button type="submit" className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer">
                创建下属组织
              </button>
            </div>
          </form>
        </div>
      )}
    </aside>
  );
};
