import React, { useState, useEffect } from 'react';
import {
  Send,
  Plus,
  Trash2,
  Eye,
  CheckCircle2,
  AlertCircle,
  Bell,
  Pencil,
  Check,
  X,
  Clock,
  RefreshCw,
  Lock,
  Play,
  RotateCcw,
} from 'lucide-react';
import type {
  Organization,
  PushChannel,
  PushDeliveryMode,
  PushPlatform,
  SchedulerConfig,
  SchedulerLog,
  SchedulerRuntime,
} from '../types';
import { api } from '../api';

interface PushBriefingProps {
  org: Organization;
}

export const PushBriefing: React.FC<PushBriefingProps> = ({ org }) => {
  const [channels, setChannels] = useState<PushChannel[]>([]);
  const [briefing, setBriefing] = useState<{ title: string; markdown: string; hasRedline: boolean } | null>(null);
  const [logs, setLogs] = useState<
    Array<{ id: string; platform: string; title: string; mode: string; status: string; created_at: string }>
  >([]);

  // Scheduler state
  const [schedConfig, setSchedConfig] = useState<SchedulerConfig | null>(null);
  const [schedRuntime, setSchedRuntime] = useState<SchedulerRuntime | null>(null);
  const [schedLogs, setSchedLogs] = useState<SchedulerLog[]>([]);
  const [schedEnabled, setSchedEnabled] = useState(true);
  const [crawlInterval, setCrawlInterval] = useState(60);
  const [dailyPushEnabled, setDailyPushEnabled] = useState(true);
  const [dailyPushTime, setDailyPushTime] = useState('08:30');
  const [savingSched, setSavingSched] = useState(false);
  const [schedToast, setSchedToast] = useState<string | null>(null);
  const [triggeringCrawl, setTriggeringCrawl] = useState(false);
  const [triggeringPush, setTriggeringPush] = useState(false);

  // Add channel state
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState<PushPlatform>('feishu');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [deliveryMode, setDeliveryMode] = useState<PushDeliveryMode>('prod_multi_group');

  // Edit channel state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editUrl, setEditUrl] = useState('');
  const [editSecret, setEditSecret] = useState('');
  const [editDeliveryMode, setEditDeliveryMode] = useState<PushDeliveryMode>('prod_multi_group');

  const [previewResult, setPreviewResult] = useState<{
    ok: boolean;
    mode: string;
    statusText: string;
    signed: boolean;
    timestamp?: string;
    validation?: {
      webhookConfigured: boolean;
      isPlaceholderUrl: boolean;
      signatureReady: boolean;
      cardValid: boolean;
      hasFiveSections: boolean;
    };
    payload: Record<string, unknown>;
  } | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);

  async function load() {
    const [pushRes, schedRes] = await Promise.all([api.getPushCenter(org.id), api.getScheduler()]);
    setChannels(pushRes.channels);
    setBriefing(pushRes.briefing);
    setLogs(pushRes.logs);

    setSchedConfig(schedRes.config);
    setSchedRuntime(schedRes.runtime);
    setSchedLogs(schedRes.logs);
    setSchedEnabled(schedRes.config.enabled);
    setCrawlInterval(schedRes.config.crawlIntervalMinutes);
    setDailyPushEnabled(schedRes.config.dailyPushEnabled);
    setDailyPushTime(schedRes.config.dailyPushTime);
  }

  useEffect(() => {
    setPreviewResult(null);
    setSchedToast(null);
    load();
  }, [org.id]);

  async function handleSaveScheduler(e: React.FormEvent) {
    e.preventDefault();
    setSavingSched(true);
    setSchedToast(null);
    try {
      const res = await api.updateScheduler({
        enabled: schedEnabled,
        crawlIntervalMinutes: crawlInterval,
        dailyPushEnabled,
        dailyPushTime,
        timezone: 'Asia/Shanghai',
      });
      setSchedConfig(res.config);
      setSchedRuntime(res.runtime);
      setSchedLogs(res.logs);
      setSchedToast('后台定时调度配置已保存并持久化。');
    } catch (err) {
      setSchedToast(`保存失败：${err instanceof Error ? err.message : '未知错误'}`);
    } finally {
      setSavingSched(false);
    }
  }

  async function handleTriggerCrawl() {
    setTriggeringCrawl(true);
    setSchedToast(null);
    try {
      const res = await api.triggerSchedulerCrawl(org.id);
      setSchedToast(res.summary);
      await load();
    } finally {
      setTriggeringCrawl(false);
    }
  }

  async function handleTriggerScheduledPush() {
    setTriggeringPush(true);
    setSchedToast(null);
    try {
      const res = await api.triggerSchedulerPush({ mode: 'dry-run', orgId: org.id });
      setSchedToast(res.summary);
      if (res.results[0]?.payload) {
        setPreviewResult({
          ok: res.results[0].ok,
          mode: res.mode,
          statusText: res.results[0].statusText,
          signed: res.results[0].signed,
          payload: res.results[0].payload,
        });
      }
      await load();
    } finally {
      setTriggeringPush(false);
    }
  }

  async function handleAddChannel(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    await api.savePushChannel(org.id, {
      name: name.trim(),
      platform,
      webhookUrl:
        webhookUrl.trim() ||
        (platform === 'wecom'
          ? 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo-replace'
          : 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace'),
      secret: secret.trim() || undefined,
      deliveryMode,
      enabled: true,
      pushDaily: true,
      pushRedline: true,
    });
    setName('');
    setWebhookUrl('');
    setSecret('');
    await load();
  }

  async function handleSend(channelId: string, mode: 'dry-run' | 'live') {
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
    <div className="space-y-5">
      {/* Top: Background Cron Scheduler Panel */}
      <form
        onSubmit={handleSaveScheduler}
        className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 space-y-4"
      >
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5">
            <Clock className="w-5 h-5 text-amber-400" />
            <div>
              <h2 className="text-sm font-bold text-white">后台定时调度与飞书每日推送 (Cron)</h2>
              <p className="text-[11px] text-slate-400">
                当前北京时间：<span className="font-mono text-slate-200">{schedRuntime?.beijingNow || '...'}</span>
                {schedRuntime?.pushedToday && (
                  <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">
                    今日已推送（防重复保护生效）
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleTriggerCrawl}
              disabled={triggeringCrawl}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${triggeringCrawl ? 'animate-spin' : ''}`} />
              {triggeringCrawl ? '抓取中...' : '立即抓取一次'}
            </button>
            <button
              type="button"
              onClick={handleTriggerScheduledPush}
              disabled={triggeringPush}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 disabled:opacity-50 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {triggeringPush ? '测试中...' : '立即测试推送 (Dry-Run)'}
            </button>
            <button
              type="submit"
              disabled={savingSched}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 cursor-pointer"
            >
              {savingSched ? '保存中...' : '保存调度配置'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <label className="flex items-center justify-between p-3 rounded-lg bg-slate-950 border border-slate-800 cursor-pointer">
            <div>
              <div className="font-semibold text-white">后台调度总开关</div>
              <div className="text-[10px] text-slate-400">自动执行抓取与日报</div>
            </div>
            <input
              type="checkbox"
              checked={schedEnabled}
              onChange={(e) => setSchedEnabled(e.target.checked)}
              className="accent-amber-500 w-4 h-4"
            />
          </label>

          <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
            <label className="block text-[10px] text-slate-400 mb-1">自动抓取间隔（分钟）</label>
            <select
              value={crawlInterval}
              onChange={(e) => setCrawlInterval(Number(e.target.value))}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-white"
            >
              <option value={15}>每 15 分钟</option>
              <option value={30}>每 30 分钟</option>
              <option value={60}>每 60 分钟（推荐）</option>
              <option value={120}>每 2 小时</option>
              <option value={240}>每 4 小时</option>
            </select>
          </div>

          <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
            <div className="flex items-center justify-between mb-1">
              <label className="text-[10px] text-slate-400">每日飞书推送时间 (北京时间)</label>
              <input
                type="checkbox"
                checked={dailyPushEnabled}
                onChange={(e) => setDailyPushEnabled(e.target.checked)}
                title="启用每日定时推送"
                className="accent-amber-500"
              />
            </div>
            <input
              type="time"
              value={dailyPushTime}
              onChange={(e) => setDailyPushTime(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-white"
            />
          </div>

          <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-1 text-[10px]">
            <div className="text-slate-400">
              上次抓取：<span className="text-slate-200 font-mono">{schedConfig?.lastCrawlStatus || 'never'}</span>
            </div>
            <div className="text-slate-400">
              上次推送：<span className="text-slate-200 font-mono">{schedConfig?.lastPushStatus || 'never'}</span>
            </div>
            {schedConfig?.lastError && (
              <div className="text-rose-300 truncate" title={schedConfig.lastError}>
                最近异常：{schedConfig.lastError}
              </div>
            )}
          </div>
        </div>

        {schedToast && (
          <div className="px-3 py-2 rounded-lg bg-sky-500/10 border border-sky-500/30 text-xs text-sky-200">
            {schedToast}
          </div>
        )}
      </form>

      {/* Main Split: Channels + Logs vs Briefing & Dry-Run Payload */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left: Channels + Add Form + Logs */}
        <div className="xl:col-span-6 space-y-4">
          <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <Bell className="w-4 h-4 text-amber-400" />
              <div>
                <h2 className="text-sm font-bold text-white">飞书 / 企微推送通道 — {org.name}</h2>
                <p className="text-[11px] text-slate-400">
                  支持飞书 5 段式交互卡片与可选 HMAC-SHA256 签名密钥（保存后脱敏，永不回传明文）
                </p>
              </div>
            </div>

            <div className="space-y-2.5">
              {channels.map((ch) => (
                <div key={ch.id} className="p-3.5 rounded-lg bg-slate-950/80 border border-slate-800 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded font-semibold ${
                            ch.platform === 'wecom'
                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              : ch.platform === 'feishu'
                                ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                                : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {ch.platform === 'wecom' ? '企业微信' : ch.platform === 'feishu' ? '飞书5段卡片' : 'Webhook'}
                        </span>
                        <span className="text-xs font-bold text-white">{ch.name}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                          {ch.deliveryMode === 'demo_single_group' ? '演示单群' : '生产分群'}
                        </span>
                        {ch.hasSecret && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            <Lock className="w-2.5 h-2.5" /> 加签 {ch.maskedSecret}
                          </span>
                        )}
                      </div>

                      {editingId === ch.id ? (
                        <div className="space-y-2 mt-2 p-2.5 rounded-lg bg-slate-900 border border-amber-500/40">
                          <input
                            value={editUrl}
                            onChange={(e) => setEditUrl(e.target.value)}
                            placeholder="粘贴真实飞书或企微 Webhook URL"
                            className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-[11px] font-mono text-white"
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <input
                              type="password"
                              value={editSecret}
                              onChange={(e) => setEditSecret(e.target.value)}
                              placeholder={ch.hasSecret ? '留空保持原 Secret，或输入新 Secret 覆盖' : '可选：飞书签名密钥 Secret'}
                              className="px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-[11px] font-mono text-white"
                            />
                            <select
                              value={editDeliveryMode}
                              onChange={(e) => setEditDeliveryMode(e.target.value as PushDeliveryMode)}
                              className="px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-[11px] text-white"
                            >
                              <option value="prod_multi_group">生产分群模式</option>
                              <option value="demo_single_group">演示单群同屏模式</option>
                            </select>
                          </div>
                          <div className="flex items-center justify-between pt-1">
                            {ch.hasSecret ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.savePushChannel(org.id, { ...ch, clearSecret: true });
                                  setEditingId(null);
                                  await load();
                                }}
                                className="inline-flex items-center gap-1 text-[10px] text-rose-300 hover:text-rose-200 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" /> 清除加签密钥
                              </button>
                            ) : (
                              <span />
                            )}
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="px-2 py-1 rounded bg-slate-800 text-[11px] text-slate-300 hover:text-white cursor-pointer"
                              >
                                <X className="w-3 h-3 inline mr-0.5" /> 取消
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.savePushChannel(org.id, {
                                    ...ch,
                                    webhookUrl: editUrl.trim() || ch.webhookUrl,
                                    secret: editSecret.trim() || undefined,
                                    deliveryMode: editDeliveryMode,
                                  });
                                  setEditingId(null);
                                  setEditSecret('');
                                  await load();
                                }}
                                className="px-2.5 py-1 rounded bg-emerald-500/20 text-[11px] text-emerald-300 hover:bg-emerald-500/30 font-semibold cursor-pointer"
                              >
                                <Check className="w-3 h-3 inline mr-0.5" /> 保存
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 mt-1">
                          <div className="text-[10px] font-mono text-slate-500 truncate">{ch.webhookUrl}</div>
                          <button
                            onClick={() => {
                              setEditingId(ch.id);
                              setEditUrl(ch.webhookUrl.includes('demo-replace') ? '' : ch.webhookUrl);
                              setEditSecret('');
                              setEditDeliveryMode(ch.deliveryMode);
                            }}
                            className="text-[10px] text-amber-400 hover:text-amber-300 inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
                          >
                            <Pencil className="w-2.5 h-2.5" /> 编辑配置
                          </button>
                        </div>
                      )}

                      <div className="text-[10px] text-slate-400 mt-1">
                        上次状态：<span className="text-slate-200 font-mono">{ch.lastPushStatus}</span>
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

                  <div className="flex items-center gap-2 pt-1 flex-wrap">
                    <button
                      onClick={() => handleSend(ch.id, 'dry-run')}
                      disabled={sendingId === ch.id + 'dry-run'}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" /> 立即测试推送 (Dry-Run 校验)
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
              <div className="text-xs font-semibold text-slate-300">绑定新的飞书 / 企微机器人</div>
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value as PushPlatform)}
                  className="px-2.5 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
                >
                  <option value="feishu">飞书自定义机器人</option>
                  <option value="wecom">企业微信机器人</option>
                  <option value="webhook">通用 Webhook</option>
                </select>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="群名称（如：个人 AI 每日早报群）"
                  className="col-span-2 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
                  required
                />
              </div>
              <input
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="Webhook URL（留空生成占位地址，可先 Dry-Run 测试）"
                className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white font-mono"
              />
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <input
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="可选：飞书签名密钥 Secret"
                  className="md:col-span-1 px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white font-mono"
                />
                <select
                  value={deliveryMode}
                  onChange={(e) => setDeliveryMode(e.target.value as PushDeliveryMode)}
                  className="px-2.5 py-2 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white"
                >
                  <option value="prod_multi_group">生产分群模式</option>
                  <option value="demo_single_group">演示单群模式</option>
                </select>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> 添加通道
                </button>
              </div>
            </form>
          </div>

          {/* Scheduler Execution Logs */}
          <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-2">
            <h3 className="text-xs font-bold text-slate-300">后台调度与推送执行日志 ({schedLogs.length})</h3>
            {schedLogs.length === 0 ? (
              <div className="text-[11px] text-slate-500">暂无调度执行记录，点击上方按钮可立即触发。</div>
            ) : (
              <div className="space-y-1.5 max-h-44 overflow-y-auto">
                {schedLogs.map((l) => (
                  <div
                    key={l.id}
                    className="flex items-center justify-between gap-2 text-[11px] px-2.5 py-1.5 rounded bg-slate-950/70 border border-slate-800/80"
                  >
                    <div className="min-w-0">
                      <span className="text-amber-300 font-mono mr-1.5">[{l.jobType}]</span>
                      <span className="text-slate-200">{l.summary}</span>
                    </div>
                    <span className="text-slate-400 font-mono shrink-0">{l.status}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Push Audit Logs */}
          {logs.length > 0 && (
            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-2">
              <h3 className="text-xs font-bold text-slate-300">本组织推送审计日志 ({logs.length})</h3>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {logs.map((l) => (
                  <div
                    key={l.id}
                    className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded bg-slate-950/70 border border-slate-800/80"
                  >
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

        {/* Right: Briefing Preview & Platform 5-Section JSON Payload */}
        <div className="xl:col-span-6 space-y-4">
          {previewResult && (
            <div
              className={`p-4 rounded-xl border text-xs space-y-2.5 ${
                previewResult.ok
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {previewResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-amber-400" />
                )}
                推送校验 ({previewResult.mode})：{previewResult.statusText}
              </div>

              {previewResult.validation && (
                <div className="flex flex-wrap gap-2 text-[10px]">
                  <span className="px-2 py-0.5 rounded bg-slate-950/80 border border-slate-700">
                    5段式卡片：{previewResult.validation.hasFiveSections ? '通过 ✓' : '待完善'}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-950/80 border border-slate-700">
                    HMAC-SHA256 加签：{previewResult.signed ? `已签名 (ts=${previewResult.timestamp})` : '未配置Secret（免签）'}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-950/80 border border-slate-700">
                    Webhook：{previewResult.validation.webhookConfigured ? '已填真实地址 ✓' : '占位地址（仅 Dry-Run）'}
                  </span>
                </div>
              )}

              <details className="text-[11px]" open>
                <summary className="cursor-pointer text-slate-300 hover:text-white">
                  查看飞书 5 段式交互卡片标准 JSON 报文
                </summary>
                <pre className="mt-2 p-3 rounded-lg bg-slate-950 text-slate-300 overflow-x-auto max-h-72 font-mono text-[10px]">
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
                  含红线预警（飞书卡片头将自动标红）
                </span>
              )}
            </div>
            <pre className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 whitespace-pre-wrap leading-relaxed font-sans max-h-[540px] overflow-y-auto">
              {briefing?.markdown || '正在生成简报...'}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
