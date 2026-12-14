import React, { useState } from 'react';
import {
  MessageSquareText,
  Sparkles,
  Plus,
  Check,
  Trash2,
  Power,
  RefreshCw,
  Database,
  Globe,
  Lock,
  Send,
} from 'lucide-react';
import type { Organization, Source, CopilotSuggestion, ConnectorType } from '../types';
import { api } from '../api';

interface SourceStudioProps {
  org: Organization;
  sources: Source[];
  onRefresh: () => Promise<void>;
}

interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  suggestions?: CopilotSuggestion[];
  recommendedKeywords?: string[];
}

export const SourceStudio: React.FC<SourceStudioProps> = ({ org, sources, onRefresh }) => {
  const [chat, setChat] = useState<ChatTurn[]>([
    {
      role: 'assistant',
      text: `你好！我是信源架构助手。你可以直接用自然语言告诉我【${org.name}】想追踪哪些行业、竞品、社媒话题，或者直接贴入 RSS/网站链接。我会帮你规划 L1/L2/L3 分级信源，你确认后一键即可固化到右侧后台配置表中。`,
    },
  ]);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const [committedUrls, setCommittedUrls] = useState<Record<string, boolean>>({});
  const [commitScope, setCommitScope] = useState<'org' | 'tenant' | 'global'>('org');
  const [crawlingId, setCrawlingId] = useState<string | null>(null);
  const [crawlToast, setCrawlToast] = useState<string | null>(null);

  // Manual form toggle
  const [showManual, setShowManual] = useState(false);
  const [mName, setMName] = useState('');
  const [mUrl, setMUrl] = useState('');
  const [mType, setMType] = useState<ConnectorType>('rss');
  const [mTier, setMTier] = useState<1 | 2 | 3>(2);
  const [mCategory, setMCategory] = useState('自定义关注');

  const quickPrompts = [
    '帮我配置追踪老铺黄金、周大福和小红书古法金口碑的信源',
    '我要追踪全球开源大模型、AI Agent 与 MCP 最新动态',
    '帮我找大湾区入境游、高端酒店和免税零售的权威信源',
    'https://openai.com/news/rss.xml',
  ];

  async function sendPrompt(textToSend?: string) {
    const q = (textToSend ?? input).trim();
    if (!q || thinking) return;
    setInput('');
    setChat((prev) => [...prev, { role: 'user', text: q }]);
    setThinking(true);
    try {
      const res = await api.discoverSources(org.id, q);
      setChat((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: res.reply,
          suggestions: res.suggestions,
          recommendedKeywords: res.recommendedKeywords,
        },
      ]);
    } catch (err) {
      setChat((prev) => [
        ...prev,
        { role: 'assistant', text: `解析失败：${err instanceof Error ? err.message : '未知错误'}` },
      ]);
    } finally {
      setThinking(false);
    }
  }

  async function commitSuggestion(s: CopilotSuggestion) {
    await api.addSource(org.id, {
      name: s.name,
      url: s.url,
      connectorType: s.connectorType,
      category: s.category,
      tier: s.tier,
      notes: s.notes || s.reason,
      scope: commitScope,
    });
    setCommittedUrls((prev) => ({ ...prev, [s.url]: true }));
    await onRefresh();
  }

  async function handleManualAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!mName.trim() || !mUrl.trim()) return;
    await api.addSource(org.id, {
      name: mName.trim(),
      url: mUrl.trim(),
      connectorType: mType,
      tier: mTier,
      category: mCategory.trim() || '自定义关注',
      notes: '后台手动配置',
      scope: commitScope,
    });
    setMName('');
    setMUrl('');
    setShowManual(false);
    await onRefresh();
  }

  async function handleTestCrawl(sourceId: string) {
    setCrawlingId(sourceId);
    setCrawlToast(null);
    try {
      const res = await api.runIngest(org.id, sourceId);
      const d = res.details[0];
      setCrawlToast(
        d
          ? `信源「${d.name}」采集完成：状态 ${d.status}，抓取 ${d.fetched} 条，通过双盲打分入库 ${d.accepted} 条`
          : '采集完成'
      );
      await onRefresh();
    } finally {
      setCrawlingId(null);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
      {/* Left: Interactive Source Discovery Copilot */}
      <div className="xl:col-span-5 flex flex-col bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden h-[calc(100vh-7rem)]">
        <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between bg-slate-900">
          <div className="flex items-center gap-2">
            <MessageSquareText className="w-4 h-4 text-amber-400" />
            <div>
              <h2 className="text-xs font-bold text-white">对话式信源发现与规划助手</h2>
              <p className="text-[10px] text-slate-400">聊清楚你要追踪什么 → 一键沉淀为后台固定配置</p>
            </div>
          </div>
          <select
            value={commitScope}
            onChange={(e) => setCommitScope(e.target.value as 'org' | 'tenant' | 'global')}
            className="text-[11px] bg-slate-950 border border-slate-700 rounded-md px-2 py-1 text-slate-200"
            title="新信源入库归属范围"
          >
            <option value="org">入库归属：本组织专属</option>
            <option value="tenant">入库归属：集团/租户共享</option>
            <option value="global">入库归属：全局公共池</option>
          </select>
        </div>

        {/* Chat Messages */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {chat.map((turn, idx) => (
            <div key={idx} className={`flex flex-col ${turn.role === 'user' ? 'items-end' : 'items-start'}`}>
              <div
                className={`max-w-[92%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                  turn.role === 'user'
                    ? 'bg-amber-500 text-slate-950 font-medium'
                    : 'bg-slate-950/90 border border-slate-800 text-slate-200'
                }`}
              >
                {turn.text}
              </div>

              {turn.suggestions && turn.suggestions.length > 0 && (
                <div className="w-full mt-2.5 space-y-2">
                  {turn.suggestions.map((s) => {
                    const alreadyInDb = sources.some((ex) => ex.url === s.url) || committedUrls[s.url];
                    return (
                      <div key={s.url + s.name} className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 font-mono">
                                L{s.tier}
                              </span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 uppercase">
                                {s.connectorType}
                              </span>
                              <span className="text-xs font-semibold text-white">{s.name}</span>
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 truncate mt-0.5">{s.url}</div>
                          </div>
                          <button
                            disabled={alreadyInDb}
                            onClick={() => commitSuggestion(s)}
                            className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer ${
                              alreadyInDb
                                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 cursor-default'
                                : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                            }`}
                          >
                            {alreadyInDb ? (
                              <>
                                <Check className="w-3 h-3" /> 已写入后台
                              </>
                            ) : (
                              <>
                                <Plus className="w-3 h-3" /> 固化到后台
                              </>
                            )}
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-400">{s.reason}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
          {thinking && (
            <div className="text-xs text-amber-300 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 animate-pulse" /> 正在分析业务场景并匹配分级信源...
            </div>
          )}
        </div>

        {/* Quick Prompts & Input */}
        <div className="p-3 border-t border-slate-800 bg-slate-900/90 space-y-2.5">
          <div className="flex flex-wrap gap-1.5">
            {quickPrompts.map((qp) => (
              <button
                key={qp}
                onClick={() => sendPrompt(qp)}
                className="text-[10px] px-2 py-1 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-300 transition-all cursor-pointer truncate max-w-full"
              >
                {qp}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendPrompt();
            }}
            className="flex items-center gap-2"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="描述你想追踪的行业/竞品，或直接贴入 RSS 网址..."
              className="flex-1 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-amber-500"
            />
            <button
              type="submit"
              disabled={thinking || !input.trim()}
              className="p-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 cursor-pointer"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>

      {/* Right: Persistent Backend Source Registry */}
      <div className="xl:col-span-7 flex flex-col bg-slate-900/70 border border-slate-800 rounded-xl overflow-hidden h-[calc(100vh-7rem)]">
        <div className="px-4 py-3.5 border-b border-slate-800 flex items-center justify-between bg-slate-900">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-sky-400" />
            <div>
              <h2 className="text-xs font-bold text-white">后台固定信源配置表 ({sources.length})</h2>
              <p className="text-[10px] text-slate-400">
                当前组织生效信源：全局公共池 + 上级继承源 + 本组织专属源
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowManual((v) => !v)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> 手动新增信源
          </button>
        </div>

        {crawlToast && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-sky-500/10 border border-sky-500/30 text-xs text-sky-200">
            {crawlToast}
          </div>
        )}

        {showManual && (
          <form onSubmit={handleManualAdd} className="mx-4 mt-3 p-3.5 rounded-lg bg-slate-950 border border-slate-700 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <input
                value={mName}
                onChange={(e) => setMName(e.target.value)}
                placeholder="信源名称（如：OpenAI 官方博客）"
                className="px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-md text-xs text-white"
                required
              />
              <input
                value={mUrl}
                onChange={(e) => setMUrl(e.target.value)}
                placeholder="RSS / API / 网页 URL"
                className="px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-md text-xs text-white"
                required
              />
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <select
                value={mType}
                onChange={(e) => setMType(e.target.value as ConnectorType)}
                className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-md text-xs text-white"
              >
                <option value="rss">RSS / Atom</option>
                <option value="web">Web 抓取</option>
                <option value="api">JSON API</option>
                <option value="social_bridge">社媒桥接器</option>
                <option value="internal">企业内部源</option>
              </select>
              <select
                value={mTier}
                onChange={(e) => setMTier(Number(e.target.value) as 1 | 2 | 3)}
                className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-md text-xs text-white"
              >
                <option value={1}>L1 官方一手（60分门槛）</option>
                <option value={2}>L2 垂直媒体（70分门槛）</option>
                <option value={3}>L3 社媒社区（76分门槛）</option>
              </select>
              <input
                value={mCategory}
                onChange={(e) => setMCategory(e.target.value)}
                placeholder="分类标签"
                className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-md text-xs text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowManual(false)} className="px-3 py-1 text-xs text-slate-400 cursor-pointer">
                取消
              </button>
              <button type="submit" className="px-3.5 py-1 rounded-md text-xs font-semibold bg-amber-500 text-slate-950 cursor-pointer">
                保存到后台
              </button>
            </div>
          </form>
        )}

        {/* Source List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {sources.map((src) => {
            const isGlobal = src.tenantId === '__global__';
            const isInherited = !isGlobal && src.orgId !== org.id;
            return (
              <div
                key={src.id}
                className={`p-3.5 rounded-xl border transition-all ${
                  src.enabled ? 'bg-slate-950/70 border-slate-800' : 'bg-slate-950/30 border-slate-800/40 opacity-60'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-mono font-semibold ${
                          src.tier === 1
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : src.tier === 2
                              ? 'bg-sky-500/15 text-sky-300'
                              : 'bg-purple-500/15 text-purple-300'
                        }`}
                      >
                        L{src.tier}
                      </span>
                      <span className="text-xs font-semibold text-white">{src.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 uppercase">
                        {src.connectorType}
                      </span>
                      {isGlobal ? (
                        <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-300">
                          <Globe className="w-2.5 h-2.5" /> 公共共享池
                        </span>
                      ) : isInherited ? (
                        <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300">
                          集团下发继承
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300">
                          <Lock className="w-2.5 h-2.5" /> 组织私有
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">{src.url}</div>
                    {src.notes && <div className="text-[11px] text-slate-400">{src.notes}</div>}
                    <div className="text-[10px] text-slate-500 flex items-center gap-3 pt-0.5">
                      <span>分类：{src.category}</span>
                      <span>状态：<span className="text-slate-300">{src.lastStatus}</span></span>
                      <span>累计入选：{src.itemCount} 条</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => handleTestCrawl(src.id)}
                      disabled={crawlingId === src.id || !src.enabled}
                      title="立即执行单源抓取与打分"
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 disabled:opacity-40 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${crawlingId === src.id ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      onClick={async () => {
                        await api.toggleSource(src.id);
                        await onRefresh();
                      }}
                      title={src.enabled ? '暂停信源' : '启用信源'}
                      className={`p-1.5 rounded-lg cursor-pointer ${
                        src.enabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-500'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={async () => {
                        await api.deleteSource(src.id);
                        await onRefresh();
                      }}
                      title="删除信源"
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
