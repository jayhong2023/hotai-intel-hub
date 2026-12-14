import React, { useState, useEffect } from 'react';
import { Send, Plus, Trash2, Eye, CheckCircle2, AlertCircle, Bell, Pencil, Check, X } from 'lucide-react';
import type { Organization, PushChannel, PushPlatform } from '../types';
import { api } from '../api';

interface PushBriefingProps {
  org: Organization;
}

export const PushBriefing: React.FC<PushBriefingProps> = ({ org }) => {
  const [channels, setChannels] = useState<PushChannel[]>([]);
  const [briefing, setBriefing] = useState<{ title: string; markdown: string; hasRedline: boolean } | null>(null);
  const [logs, setLogs] = useState<Array<{ id: string; platform: string; title: string; mode: string; status: string; created_at: string }>>([]);

  const [name, setName] = useState('');
  const [platform, setPlatform] = useState<PushPlatform>('wecom');
  const [webhookUrl, setWebhookUrl] = useState('');

  const [previewResult, setPreviewResult] = useState<{
    ok: boolean;
    mode: string;
    statusText: string;
    payload: Record<string, unknown>;
  } | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editUrl, setEditUrl] = useState('');

  async function load() {
    const res = await api.getPushCenter(org.id);
    setChannels(res.channels);
    setBriefing(res.briefing);
    setLogs(res.logs);
  }

  useEffect(() => {
    setPreviewResult(null);
    load();
  }, [org.id]);

  async function handleAddChannel(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    await api.savePushChannel(org.id, {
      name: name.trim(),
      platform,
      webhookUrl: webhookUrl.trim() || (platform === 'wecom' ? 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo-replace' : 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace'),
      enabled: true,
      pushDaily: true,
      pushRedline: true,
    });
    setName('');
    setWebhookUrl('');
    await load();
  }

  async function handleSend(channelId: string, mode: 'preview' | 'live') {
    setSendingId(channelId + mode);
    try {
      const res = await api.sendPush(org.id, channelId, mode);
      setPreviewResult(res);
      await load();
    } finally {
      setSendingId(null);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
      {/* Left: Channels + Add Form */}
      <div className="xl:col-span-6 space-y-4">
        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <Bell className="w-4 h-4 text-amber-400" />
            <div>
              <h2 className="text-sm font-bold text-white">企微 / 飞书推送通道 — {org.name}</h2>
              <p className="text-[11px] text-slate-400">
                每个组织/个人独立绑定群机器人 Webhook，支持每日定时简报 + 红线舆情秒级推送
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            {channels.map((ch) => (
              <div key={ch.id} className="p-3.5 rounded-lg bg-slate-950/80 border border-slate-800 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded font-semibold ${
                          ch.platform === 'wecom'
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : ch.platform === 'feishu'
                              ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                              : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {ch.platform === 'wecom' ? '企业微信' : ch.platform === 'feishu' ? '飞书卡片' : 'Webhook'}
                      </span>
                      <span className="text-xs font-bold text-white">{ch.name}</span>
                    </div>
                    {editingId === ch.id ? (
                      <div className="flex items-center gap-1.5 mt-1.5">
                        <input
                          value={editUrl}
                          onChange={(e) => setEditUrl(e.target.value)}
                          placeholder="粘贴真实的企微或飞书群机器人 Webhook URL"
                          className="flex-1 px-2.5 py-1 bg-slate-900 border border-amber-500/60 rounded text-[11px] font-mono text-white"
                        />
                        <button
                          onClick={async () => {
                            await api.savePushChannel(org.id, { ...ch, webhookUrl: editUrl.trim() });
                            setEditingId(null);
                            await load();
                          }}
                          title="保存并持久化到数据库"
                          className="p-1 rounded bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setEditingId(null)}
                          className="p-1 rounded bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 mt-1">
                        <div className="text-[10px] font-mono text-slate-500 truncate">{ch.webhookUrl}</div>
                        <button
                          onClick={() => {
                            setEditingId(ch.id);
                            setEditUrl(ch.webhookUrl.includes('demo-replace') ? '' : ch.webhookUrl);
                          }}
                          className="text-[10px] text-amber-400 hover:text-amber-300 inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
                        >
                          <Pencil className="w-2.5 h-2.5" /> 修改地址
                        </button>
                      </div>
                    )}
                    <div className="text-[10px] text-slate-400 mt-1">
                      上次状态：<span className="text-slate-200">{ch.lastPushStatus}</span>
                    </div>
                  </div>

                  <button
                    onClick={async () => {
                      await api.deletePushChannel(ch.id);
                      await load();
                    }}
                    className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    onClick={() => handleSend(ch.id, 'preview')}
                    disabled={sendingId === ch.id + 'preview'}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" /> 生成演示预览报文
                  </button>
                  <button
                    onClick={() => handleSend(ch.id, 'live')}
                    disabled={sendingId === ch.id + 'live'}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" /> 真实推送至群机器人
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Add New Channel */}
          <form onSubmit={handleAddChannel} className="pt-3 border-t border-slate-800 space-y-2.5">
            <div className="text-xs font-semibold text-slate-300">绑定新的企微 / 飞书机器人</div>
            <div className="grid grid-cols-3 gap-2">
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as PushPlatform)}
                className="px-2.5 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
              >
                <option value="wecom">企业微信机器人</option>
                <option value="feishu">飞书自定义机器人</option>
                <option value="webhook">通用 Webhook</option>
              </select>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="群名称（如：高管早报群）"
                className="col-span-2 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
                required
              />
            </div>
            <div className="flex gap-2">
              <input
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="填入企微 / 飞书 Webhook URL（留空则生成演示占位地址）"
                className="flex-1 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white font-mono"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 px-4 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> 添加
              </button>
            </div>
          </form>
        </div>

        {/* Recent Push Logs */}
        {logs.length > 0 && (
          <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-2">
            <h3 className="text-xs font-bold text-slate-300">最近推送审计日志</h3>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {logs.map((l) => (
                <div key={l.id} className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded bg-slate-950/70 border border-slate-800/80">
                  <span className="text-slate-300 truncate">
                    [{l.platform}] {l.title} ({l.mode})
                  </span>
                  <span className="text-slate-400 font-mono shrink-0 ml-2">{l.status}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Right: Briefing Preview & Platform JSON Payload */}
      <div className="xl:col-span-6 space-y-4">
        {previewResult && (
          <div
            className={`p-4 rounded-xl border text-xs space-y-2 ${
              previewResult.ok
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {previewResult.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertCircle className="w-4 h-4 text-amber-400" />}
              推送结果 ({previewResult.mode})：{previewResult.statusText}
            </div>
            <details className="text-[11px]">
              <summary className="cursor-pointer text-slate-300 hover:text-white">查看企微/飞书标准 JSON 协议报文</summary>
              <pre className="mt-2 p-3 rounded-lg bg-slate-950 text-slate-300 overflow-x-auto max-h-56 font-mono text-[10px]">
                {JSON.stringify(previewResult.payload, null, 2)}
              </pre>
            </details>
          </div>
        )}

        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-white">实时生成的组织专属日报预览</h3>
            {briefing?.hasRedline && (
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/30">
                含红线预警（飞书将自动标红卡片头）
              </span>
            )}
          </div>
          <pre className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 whitespace-pre-wrap leading-relaxed font-sans max-h-[540px] overflow-y-auto">
            {briefing?.markdown || '正在生成简报...'}
          </pre>
        </div>
      </div>
    </div>
  );
};
