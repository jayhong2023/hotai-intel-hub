import React, { useState } from 'react';
import {
  Flame,
  AlertTriangle,
  RefreshCw,
  ThumbsUp,
  ThumbsDown,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Eye,
  ShieldAlert,
  ExternalLink,
  Sparkles,
  CheckCircle2,
  X,
} from 'lucide-react';
import type { EnrichedEvent, Organization } from '../types';

interface IntelFeedProps {
  org: Organization;
  parentOrg: Organization | null;
  inheritedRedlines: string[];
  stats: {
    totalEvents: number;
    redlineCount: number;
    activeSources: number;
    escalatedInboxCount: number;
  };
  events: EnrichedEvent[];
  ingesting: boolean;
  ingestMessage: string | null;
  onRunIngest: () => Promise<void>;
  onFeedback: (perspectiveId: string, feedback: 'useful' | 'noise' | null) => Promise<void>;
  onEscalate: (perspectiveId: string, targetOrgId: string, note: string) => Promise<void>;
}

export const IntelFeed: React.FC<IntelFeedProps> = ({
  org,
  parentOrg,
  inheritedRedlines,
  stats,
  events,
  ingesting,
  ingestMessage,
  onRunIngest,
  onFeedback,
  onEscalate,
}) => {
  const [expandedArticles, setExpandedArticles] = useState<Record<string, boolean>>({});
  const [expandedSiblings, setExpandedSiblings] = useState<Record<string, boolean>>({});
  const [filterMode, setFilterMode] = useState<'all' | 'redline' | 'escalated'>('all');
  const [escalateTarget, setEscalateTarget] = useState<EnrichedEvent | null>(null);
  const [escalateNote, setEscalateNote] = useState('');

  const filteredEvents = events.filter((ev) => {
    if (filterMode === 'redline') return ev.perspective.isRedlineAlert;
    if (filterMode === 'escalated') return Boolean(ev.perspective.escalatedFromOrgName);
    return true;
  });

  async function submitEscalation(e: React.FormEvent) {
    e.preventDefault();
    if (!escalateTarget || !parentOrg) return;
    await onEscalate(
      escalateTarget.perspective.id,
      parentOrg.id,
      escalateNote.trim() || `由【${org.name}】上报：建议总部关注此事件的跨部门波及。`
    );
    setEscalateTarget(null);
    setEscalateNote('');
  }

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="flex flex-wrap items-start justify-between gap-4 bg-slate-900/70 border border-slate-800 rounded-xl p-5">
        <div className="space-y-1.5 max-w-2xl">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700">
              {org.code}
            </span>
            <h1 className="text-lg font-bold text-white">{org.name}</h1>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">{org.description}</p>
          {inheritedRedlines.length > 0 && parentOrg && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              <span className="text-[11px] text-emerald-400 flex items-center gap-1 font-medium">
                <ShieldAlert className="w-3.5 h-3.5" /> 已继承「{parentOrg.name}」全局红线策略：
              </span>
              {inheritedRedlines.slice(0, 6).map((kw) => (
                <span key={kw} className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20">
                  {kw}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={onRunIngest}
            disabled={ingesting}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 transition-all shadow-lg shadow-amber-500/20 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${ingesting ? 'animate-spin' : ''}`} />
            {ingesting ? '正在执行多源采集 & 双盲打分...' : '立即采集并重算热榜'}
          </button>
        </div>
      </div>

      {ingestMessage && (
        <div className="px-4 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{ingestMessage}</span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-400">命中本组织视角事件</div>
          <div className="text-2xl font-bold text-white mt-1">{stats.totalEvents}</div>
          <div className="text-[10px] text-slate-500 mt-0.5">已自动屏蔽无关行业噪音</div>
        </div>
        <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-400">红线突发预警</div>
          <div className={`text-2xl font-bold mt-1 ${stats.redlineCount > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
            {stats.redlineCount}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">命中红线词将置顶并触发预警</div>
        </div>
        <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-400">生效信源数</div>
          <div className="text-2xl font-bold text-sky-400 mt-1">{stats.activeSources}</div>
          <div className="text-[10px] text-slate-500 mt-0.5">公共共享池 + 组织私有源</div>
        </div>
        <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-400">跨级上报收件</div>
          <div className="text-2xl font-bold text-amber-400 mt-1">{stats.escalatedInboxCount}</div>
          <div className="text-[10px] text-slate-500 mt-0.5">下属组织主动上报的研判</div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 bg-slate-900 p-1 rounded-lg border border-slate-800">
          {[
            { id: 'all', label: `全部情报 (${events.length})` },
            { id: 'redline', label: `红线预警 (${stats.redlineCount})` },
            { id: 'escalated', label: `下级上报 (${stats.escalatedInboxCount})` },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setFilterMode(tab.id as 'all' | 'redline' | 'escalated')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-all cursor-pointer ${
                filterMode === tab.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="text-[11px] text-slate-500">
          排序公式：综合分 = α × 48h独立信源衰减热度 + β × 组织视角相关性 + 红线提权
        </div>
      </div>

      {/* Event Feed */}
      <div className="space-y-4">
        {filteredEvents.length === 0 ? (
          <div className="text-center py-14 bg-slate-900/40 border border-dashed border-slate-800 rounded-xl text-slate-400 text-xs">
            当前筛选条件下暂无命中事件。可以前往「信源对话 & 后台」添加新信源或点击右上角“立即采集”。
          </div>
        ) : (
          filteredEvents.map((ev, idx) => {
            const p = ev.perspective;
            const showArticles = !!expandedArticles[ev.id];
            const showSiblings = !!expandedSiblings[ev.id];
            const hasMultiOrgComparison = (ev.siblingPerspectives?.length || 0) > 1;

            return (
              <article
                key={ev.id}
                className={`rounded-xl border p-5 transition-all ${
                  p.isRedlineAlert
                    ? 'bg-rose-950/20 border-rose-500/50 shadow-lg shadow-rose-950/30'
                    : 'bg-slate-900/70 border-slate-800 hover:border-slate-700'
                }`}
              >
                {/* Top Meta Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-mono font-bold text-slate-500">#{idx + 1}</span>
                    {p.isRedlineAlert && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                        <AlertTriangle className="w-3 h-3" /> 红线预警
                      </span>
                    )}
                    {p.escalatedFromOrgName && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                        <ArrowUpRight className="w-3 h-3" /> 来自「{p.escalatedFromOrgName}」上报
                      </span>
                    )}
                    <span className="text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                      {ev.category}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      独立信源 <strong className="text-slate-200">{ev.participantCount}</strong> 家
                    </span>
                  </div>

                  {/* Scores */}
                  <div className="flex items-center gap-3 text-xs">
                    <div className="flex items-center gap-1 text-orange-400" title="48h窗口 + 24h半衰期独立信源热度">
                      <Flame className="w-3.5 h-3.5" />
                      <span className="font-mono font-semibold">{ev.globalHeat}</span>
                    </div>
                    <div className="text-slate-400" title="与当前组织Lens的语义及实体相关度">
                      相关度 <span className="font-mono text-sky-300 font-semibold">{p.relevanceScore}</span>
                    </div>
                    <div className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 font-mono font-bold">
                      综合 {p.finalScore}
                    </div>
                  </div>
                </div>

                {/* Fact Title & Summary */}
                <h2 className="text-base font-bold text-white leading-snug mb-2">{ev.title}</h2>
                <p className="text-xs text-slate-300 leading-relaxed mb-3">{ev.summary}</p>

                {/* Entities */}
                <div className="flex items-center gap-1.5 flex-wrap mb-4">
                  {ev.entities.map((ent) => (
                    <span key={ent} className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800/90 text-slate-300 border border-slate-700/70">
                      #{ent}
                    </span>
                  ))}
                </div>

                {/* Escalation Note if present */}
                {p.escalationNote && p.escalatedFromOrgName && (
                  <div className="mb-3 px-3.5 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                    <strong>下级上报附言（{p.escalatedFromOrgName}）：</strong> {p.escalationNote}
                  </div>
                )}

                {/* Role-Specific AI Interpretation Box ("一鱼多吃") */}
                <div className="rounded-lg bg-slate-950/80 border border-slate-800 p-4 space-y-2.5 mb-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-amber-400 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5" /> AI 角色化研判 · 专为「{org.name}」生成
                    </span>
                    {hasMultiOrgComparison && (
                      <button
                        onClick={() => setExpandedSiblings((prev) => ({ ...prev, [ev.id]: !prev[ev.id] }))}
                        className="text-[11px] text-sky-400 hover:text-sky-300 flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {showSiblings ? '收起集团多组织视角对比' : `对比集团其他 ${ev.siblingPerspectives!.length} 个组织视角（一鱼多吃）`}
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">{p.impactSummary}</p>
                  <div className="text-xs text-emerald-300/90 bg-emerald-500/5 border border-emerald-500/20 rounded-md px-3 py-2">
                    <strong className="text-emerald-300">行动建议：</strong> {p.actionAdvice}
                  </div>

                  {/* Multi-Org Comparison Drawer */}
                  {showSiblings && ev.siblingPerspectives && (
                    <div className="pt-3 mt-2 border-t border-slate-800 space-y-2">
                      <div className="text-[11px] font-semibold text-slate-400">
                        同一事实底座 → 集团内不同组织的差异化 AI 解读：
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {ev.siblingPerspectives.map((sp) => (
                          <div
                            key={sp.orgId}
                            className={`p-3 rounded-lg border text-xs ${
                              sp.orgId === org.id
                                ? 'bg-amber-500/10 border-amber-500/40'
                                : 'bg-slate-900/80 border-slate-800'
                            }`}
                          >
                            <div className="flex items-center justify-between mb-1">
                              <span className="font-semibold text-slate-100">{sp.orgName}</span>
                              <span className="text-[10px] font-mono text-sky-300">相关度 {sp.relevanceScore}</span>
                            </div>
                            <p className="text-[11px] text-slate-300 leading-relaxed">{sp.impactSummary}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                  <button
                    onClick={() => setExpandedArticles((prev) => ({ ...prev, [ev.id]: !prev[ev.id] }))}
                    className="text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    {showArticles ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    查看聚簇来源与双盲打分明细 ({ev.articles.length} 篇)
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => onFeedback(p.id, p.feedback === 'useful' ? null : 'useful')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs border transition-all cursor-pointer ${
                        p.feedback === 'useful'
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <ThumbsUp className="w-3 h-3" /> 有价值
                    </button>
                    <button
                      onClick={() => onFeedback(p.id, p.feedback === 'noise' ? null : 'noise')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs border transition-all cursor-pointer ${
                        p.feedback === 'noise'
                          ? 'bg-rose-500/20 border-rose-500/50 text-rose-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <ThumbsDown className="w-3 h-3" /> 噪音降权
                    </button>
                    {parentOrg && !p.escalatedToOrgId && (
                      <button
                        onClick={() => setEscalateTarget(ev)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs bg-amber-500/15 border border-amber-500/40 text-amber-300 hover:bg-amber-500/25 cursor-pointer"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" /> 上报总部
                      </button>
                    )}
                    {parentOrg && p.escalatedToOrgId && (
                      <span className="text-[11px] text-emerald-400 px-2 py-1">已上报总部 ✓</span>
                    )}
                  </div>
                </div>

                {/* Clustered Articles & Dual-Scoring Details */}
                {showArticles && (
                  <div className="mt-3 pt-3 border-t border-slate-800 space-y-2">
                    {ev.articles.map((art) => (
                      <div key={art.id} className="flex items-start justify-between gap-3 p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/80 text-xs">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                                art.sourceTier === 1
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : art.sourceTier === 2
                                    ? 'bg-sky-500/15 text-sky-300'
                                    : 'bg-purple-500/15 text-purple-300'
                              }`}
                            >
                              L{art.sourceTier}
                            </span>
                            <span className="font-medium text-slate-300">{art.sourceName}</span>
                            <span className="text-[10px] text-slate-500">
                              {new Date(art.publishedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <a
                            href={art.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-slate-100 hover:text-amber-300 font-medium inline-flex items-center gap-1"
                          >
                            {art.title} <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                          <p className="text-[11px] text-slate-400 line-clamp-2">{art.snippet}</p>
                        </div>
                        <div className="text-right shrink-0 font-mono text-[10px] text-slate-400 space-y-0.5">
                          <div>初评 A: <span className="text-slate-200">{art.scoreA}</span></div>
                          <div>复评 B: <span className="text-slate-200">{art.scoreB}</span></div>
                          <div className="text-amber-300 font-bold">均分 {art.avgScore}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Escalate Modal */}
      {escalateTarget && parentOrg && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={submitEscalation} className="bg-slate-900 border border-slate-700 rounded-xl p-5 w-full max-w-lg space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">跨级情报上报 → {parentOrg.name}</h3>
              <button type="button" onClick={() => setEscalateTarget(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-slate-300 bg-slate-950 p-3 rounded-lg border border-slate-800">
              {escalateTarget.title}
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">一线研判附言（总部将直接看到你的批注）</label>
              <textarea
                rows={3}
                value={escalateNote}
                onChange={(e) => setEscalateNote(e.target.value)}
                placeholder="例如：华南区域多家门店反馈客群询问轻克重古法新品，建议集团加快补货及小红书同步投放。"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-amber-500"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEscalateTarget(null)} className="px-3 py-1.5 text-xs text-slate-300 cursor-pointer">
                取消
              </button>
              <button type="submit" className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer">
                确认上报总部
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
