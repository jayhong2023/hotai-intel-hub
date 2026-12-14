import React, { useState, useEffect } from 'react';
import { Terminal, Server, Cpu, Copy, Check, Shield, PlugZap, CheckCircle2, AlertCircle, RotateCcw } from 'lucide-react';
import type { Organization, LlmStatus } from '../types';
import { api } from '../api';

interface AgentDeployProps {
  org: Organization;
  llm: LlmStatus;
  onLlmUpdated: (next: LlmStatus) => void;
}

const PRESETS = [
  {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    fastModel: 'deepseek-chat',
    strongModel: 'deepseek-chat',
  },
  {
    label: '阿里云百炼 (Qwen)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    fastModel: 'qwen-turbo',
    strongModel: 'qwen-plus',
  },
  {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    fastModel: 'gpt-4o-mini',
    strongModel: 'gpt-4o',
  },
  {
    label: '内网 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    fastModel: 'qwen2.5:7b',
    strongModel: 'qwen2.5:14b',
  },
];

export const AgentDeploy: React.FC<AgentDeployProps> = ({ org, llm, onLlmUpdated }) => {
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(llm.baseUrl);
  const [fastModel, setFastModel] = useState(llm.fastModel);
  const [strongModel, setStrongModel] = useState(llm.strongModel);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    model: string;
    replyPreview?: string;
    error?: string;
  } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    setBaseUrl(llm.baseUrl);
    setFastModel(llm.fastModel);
    setStrongModel(llm.strongModel);
  }, [llm]);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3001';
  const agentEventsUrl = `${origin}/api/v1/agent/events?orgId=${org.id}&limit=5`;
  const agentBriefingUrl = `${origin}/api/v1/agent/briefing?orgId=${org.id}`;

  const mcpSnippet = `{
  "mcpServers": {
    "hotai-intel-hub": {
      "endpoint": "${agentEventsUrl}",
      "description": "查询【${org.name}】实时聚簇热点与角色化研判",
      "authMode": "org_scoped_token"
    }
  }
}`;

  async function saveGateway(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setTestResult(null);
    try {
      const res = await api.updateLlm({
        apiKey: apiKey.trim() || undefined,
        baseUrl,
        fastModel,
        strongModel,
      });
      onLlmUpdated(res);
      setApiKey('');
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } finally {
      setSaving(false);
    }
  }

  async function handleClearKey() {
    const res = await api.updateLlm({ clearApiKey: true });
    onLlmUpdated(res);
    setApiKey('');
    setTestResult(null);
  }

  async function handleTestConnection() {
    setTesting(true);
    setTestResult(null);
    try {
      // Save unsaved input first if user typed a key before clicking test
      if (apiKey.trim()) {
        const updated = await api.updateLlm({
          apiKey: apiKey.trim(),
          baseUrl,
          fastModel,
          strongModel,
        });
        onLlmUpdated(updated);
        setApiKey('');
      }
      const res = await api.testLlm();
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  }

  function copyText(key: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 1800);
  }

  return (
    <div className="space-y-5 max-w-5xl">
      {/* LLM Gateway Config */}
      <form onSubmit={saveGateway} className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-5 h-5 text-amber-400" />
            <div>
              <h2 className="text-sm font-bold text-white">OpenAI 兼容大模型网关（自动持久化到 .env）</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                当前状态：
                {llm.configured ? (
                  <span className="text-emerald-400 font-semibold ml-1">
                    已启用真实 LLM ({llm.strongModel}) · Key {llm.maskedKey} {llm.persistedToEnv ? '· 已写入 .env 永久生效' : ''}
                  </span>
                ) : (
                  <span className="text-amber-300 font-semibold ml-1">
                    未配置 Key（当前为内置零 Key 启发式引擎）
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {llm.configured && (
              <button
                type="button"
                onClick={handleClearKey}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs text-slate-300 hover:text-rose-300 bg-slate-800 hover:bg-slate-700 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> 清除 Key
              </button>
            )}
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-300 disabled:opacity-50 cursor-pointer"
            >
              <PlugZap className="w-3.5 h-3.5" />
              {testing ? '测试连通性中...' : '测试模型连通性'}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 cursor-pointer"
            >
              {saved ? '已写入 .env ✓' : saving ? '保存中...' : '保存并写入 .env'}
            </button>
          </div>
        </div>

        {/* One-Click Presets */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] text-slate-400">快速填充服务商模板：</span>
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setBaseUrl(p.baseUrl);
                setFastModel(p.fastModel);
                setStrongModel(p.strongModel);
              }}
              className="text-[11px] px-2.5 py-1 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
            >
              {p.label}
            </button>
          ))}
        </div>

        {testResult && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
              testResult.ok
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5">
              {testResult.ok ? (
                <>
                  <div className="font-semibold">
                    真实大模型连通成功！模型：{testResult.model} · 延迟 {testResult.latencyMs}ms
                  </div>
                  <div className="text-[11px] text-emerald-300/80">模型返回：{testResult.replyPreview}</div>
                </>
              ) : (
                <>
                  <div className="font-semibold">连通失败（耗时 {testResult.latencyMs}ms）</div>
                  <div className="text-[11px] font-mono break-all">{testResult.error}</div>
                </>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Base URL（支持 DeepSeek / 百炼 / OpenAI / 集团内网 vLLM）</label>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              API Key {llm.configured ? `（当前已保存 ${llm.maskedKey}，留空则保持不变）` : '（填入后自动写入本地 .env）'}
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={llm.configured ? '留空保持当前已保存 Key，或输入新 Key 覆盖' : 'sk-...'}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">L2 轻量初筛与打分模型 (Fast Model)</label>
            <input
              value={fastModel}
              onChange={(e) => setFastModel(e.target.value)}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">L3 角色化深度解读与日报模型 (Strong Model)</label>
            <input
              value={strongModel}
              onChange={(e) => setStrongModel(e.target.value)}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white font-mono"
            />
          </div>
        </div>
      </form>

      {/* Agent-First Open API & MCP */}
      <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Terminal className="w-5 h-5 text-sky-400" />
          <div>
            <h2 className="text-sm font-bold text-white">Agent-First 开放接口（面向 Claude / Cursor / 企业内网 Agent）</h2>
            <p className="text-xs text-slate-400">
              任何 AI Agent 可直接按组织 ID 读取实时聚簇热点与角色化简报，打破模型知识截止限制
            </p>
          </div>
        </div>

        <div className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 p-3 rounded-lg bg-slate-950 border border-slate-800">
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">结构化热点事件流 API（当前组织：{org.name}）</div>
              <div className="font-mono text-sky-300 truncate">{agentEventsUrl}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <a
                href={agentEventsUrl}
                target="_blank"
                rel="noreferrer"
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px]"
              >
                新窗口查看 JSON
              </a>
              <button
                onClick={() => copyText('events', agentEventsUrl)}
                className="p-1.5 rounded bg-slate-800 text-slate-300 cursor-pointer"
              >
                {copied === 'events' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 p-3 rounded-lg bg-slate-950 border border-slate-800">
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">实时 Markdown 日报 API</div>
              <div className="font-mono text-emerald-300 truncate">{agentBriefingUrl}</div>
            </div>
            <button
              onClick={() => copyText('briefing', agentBriefingUrl)}
              className="p-1.5 rounded bg-slate-800 text-slate-300 shrink-0 cursor-pointer"
            >
              {copied === 'briefing' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>

          <div>
            <div className="text-[11px] text-slate-400 mb-1">Agent Skill / MCP 接入配置示例：</div>
            <pre className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto">
              {mcpSnippet}
            </pre>
          </div>
        </div>
      </div>

      {/* Private Deployment Architecture Readiness */}
      <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2.5">
          <Server className="w-5 h-5 text-emerald-400" />
          <div>
            <h2 className="text-sm font-bold text-white">集团私有化部署就绪包 (On-Premise Ready)</h2>
            <p className="text-xs text-slate-400">
              同一套代码同时支持多租户 SaaS 运营与大型集团（如周大福）独立内网交付
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 space-y-1">
            <div className="font-semibold text-emerald-300 flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5" /> 数据行级强隔离 (RLS)
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              项目内置 <code className="text-slate-200">db/postgres_rls_schema.sql</code>，生产级 PostgreSQL + pgvector 行级安全隔离，私有信源与组织研判永不跨租户泄露。
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 space-y-1">
            <div className="font-semibold text-sky-300">Docker Compose 一键交付</div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              已内置 <code className="text-slate-200">Dockerfile</code> 与 <code className="text-slate-200">docker-compose.yml</code>，执行 <code className="text-slate-200">docker compose up -d</code> 即可在客户内网集群拉起全套服务。
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 space-y-1">
            <div className="font-semibold text-amber-300">企微 / 飞书 + 内网模型闭环</div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              大模型网关兼容 vLLM / Ollama 私有化模型，搭配企微/飞书内网 Webhook，实现“数据不出域、情报直达群”。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
