import crypto from 'node:crypto';
import {
  getOrganization,
  getSchedulerConfig,
  insertSchedulerLog,
  listAllSources,
  listOrganizations,
  listPushChannelsInternal,
  listSchedulerLogs,
  listSourcesForOrg,
  saveSchedulerConfig,
} from '../db.ts';
import type { PushMode, SchedulerConfig, SchedulerLog } from '../types.ts';
import { getEnrichedEventsForOrg, runIngestionForSources } from './pipeline.ts';
import { dispatchPush } from '../integrations/pusher.ts';

export interface TimeParts {
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:mm
  hour: number;
  minute: number;
  totalMinutes: number;
  display: string;
}

export function getZonedTimeParts(date = new Date(), timezone = 'Asia/Shanghai'): TimeParts {
  let tz = timezone || 'Asia/Shanghai';
  try {
    // Validate timezone
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(date);
  } catch {
    tz = 'Asia/Shanghai';
  }

  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  const second = get('second');
  const dateStr = `${year}-${month}-${day}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return {
    dateStr,
    timeStr,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    display: `${dateStr} ${timeStr}:${second} (${tz})`,
  };
}

export function parseHHmm(val: string): number | null {
  const m = val.trim().match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function shouldRunScheduledCrawl(config: SchedulerConfig, nowMs = Date.now()): boolean {
  if (!config.enabled) return false;
  if (!config.lastCrawlAt) return true;
  const lastMs = Date.parse(config.lastCrawlAt);
  if (Number.isNaN(lastMs)) return true;
  return nowMs - lastMs >= config.crawlIntervalMinutes * 60_000;
}

/**
 * Checks whether the daily Feishu/WeCom briefing should fire now:
 * - Scheduler & dailyPushEnabled must be true
 * - Must NOT have already pushed on the same calendar day in the configured timezone (Asia/Shanghai)
 * - Current zoned time must be within [targetTime, targetTime + 15min) so restarts don't miss it,
 *   while starting the server later in the evening does not unexpectedly fire a morning briefing.
 */
export function shouldRunDailyPush(config: SchedulerConfig, now = new Date()): boolean {
  if (!config.enabled || !config.dailyPushEnabled) return false;
  const targetMinutes = parseHHmm(config.dailyPushTime);
  if (targetMinutes === null) return false;

  const zoned = getZonedTimeParts(now, config.timezone);
  if (config.lastPushDate === zoned.dateStr) return false;
  return zoned.totalMinutes >= targetMinutes && zoned.totalMinutes < targetMinutes + 15;
}

let timerHandle: ReturnType<typeof setInterval> | null = null;
let isCrawling = false;
let isPushing = false;

export function updateSchedulerSettings(patch: {
  enabled?: boolean;
  crawlIntervalMinutes?: number;
  dailyPushEnabled?: boolean;
  dailyPushTime?: string;
  timezone?: string;
}): { ok: true; config: SchedulerConfig } | { ok: false; error: string } {
  const updates: Partial<SchedulerConfig> = {};

  if (patch.enabled !== undefined) {
    updates.enabled = Boolean(patch.enabled);
  }
  if (patch.dailyPushEnabled !== undefined) {
    updates.dailyPushEnabled = Boolean(patch.dailyPushEnabled);
  }
  if (patch.crawlIntervalMinutes !== undefined) {
    const mins = Number(patch.crawlIntervalMinutes);
    if (!Number.isFinite(mins) || mins < 5 || mins > 1440) {
      return { ok: false, error: 'crawlIntervalMinutes 必须在 5 到 1440 分钟之间' };
    }
    updates.crawlIntervalMinutes = Math.round(mins);
  }
  if (patch.dailyPushTime !== undefined) {
    if (parseHHmm(patch.dailyPushTime) === null) {
      return { ok: false, error: 'dailyPushTime 必须为 HH:mm 格式（例如 08:30）' };
    }
    updates.dailyPushTime = patch.dailyPushTime.trim();
  }
  if (patch.timezone !== undefined && patch.timezone.trim()) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: patch.timezone.trim() }).format(new Date());
      updates.timezone = patch.timezone.trim();
    } catch {
      return { ok: false, error: `无效时区：${patch.timezone}` };
    }
  }

  const config = saveSchedulerConfig(updates);
  return { ok: true, config };
}

export async function triggerCrawlNow(options?: {
  triggerSource?: 'cron' | 'manual';
  orgId?: string;
}): Promise<{
  ok: boolean;
  skipped?: boolean;
  summary: string;
  log: SchedulerLog;
  ingestion?: Awaited<ReturnType<typeof runIngestionForSources>>;
}> {
  const triggerSource = options?.triggerSource || 'manual';
  const startedAt = new Date().toISOString();

  if (isCrawling) {
    const log: SchedulerLog = {
      id: `slog-${crypto.randomUUID().slice(0, 8)}`,
      jobType: triggerSource === 'cron' ? 'crawl' : 'manual_crawl',
      triggerSource,
      status: 'skipped',
      summary: '已有抓取任务正在执行中，跳过重复触发',
      errorMessage: '',
      details: {},
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    insertSchedulerLog(log);
    return { ok: false, skipped: true, summary: log.summary, log };
  }

  isCrawling = true;
  try {
    let sources = listAllSources().filter((s) => s.enabled);
    if (options?.orgId) {
      const org = getOrganization(options.orgId);
      if (org) {
        sources = listSourcesForOrg(org.tenantId, org.id).filter((s) => s.enabled);
      }
    }

    const ingestion = await runIngestionForSources(sources, { orgId: options?.orgId });
    const finishedAt = new Date().toISOString();
    const status: SchedulerLog['status'] =
      ingestion.sourcesProcessed === 0
        ? 'skipped'
        : ingestion.errorCount === 0
          ? 'ok'
          : ingestion.itemsFetched > 0
            ? 'partial'
            : 'error';

    const errors = ingestion.details
      .filter((d) => d.error)
      .map((d) => `${d.name}: ${d.error}`)
      .slice(0, 5);

    const summary = `抓取 ${ingestion.sourcesProcessed} 个信源：获取 ${ingestion.itemsFetched} 条，入选 ${ingestion.articlesAccepted} 条，聚簇更新 ${ingestion.eventsUpdatedOrCreated} 事件${
      ingestion.errorCount > 0 ? `（${ingestion.errorCount} 个信源异常/降级）` : ''
    }`;

    saveSchedulerConfig({
      lastCrawlAt: finishedAt,
      lastCrawlStatus: status,
      lastError: errors.join(' ; '),
    });

    const log: SchedulerLog = {
      id: `slog-${crypto.randomUUID().slice(0, 8)}`,
      jobType: triggerSource === 'cron' ? 'crawl' : 'manual_crawl',
      triggerSource,
      status,
      summary,
      errorMessage: errors.join(' ; '),
      details: {
        sourcesProcessed: ingestion.sourcesProcessed,
        itemsFetched: ingestion.itemsFetched,
        articlesAccepted: ingestion.articlesAccepted,
        eventsUpdatedOrCreated: ingestion.eventsUpdatedOrCreated,
        errorCount: ingestion.errorCount,
      },
      startedAt,
      finishedAt,
    };
    insertSchedulerLog(log);

    return { ok: status !== 'error', summary, log, ingestion };
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const msg = err instanceof Error ? err.message : String(err);
    saveSchedulerConfig({
      lastCrawlAt: finishedAt,
      lastCrawlStatus: 'error',
      lastError: msg,
    });
    const log: SchedulerLog = {
      id: `slog-${crypto.randomUUID().slice(0, 8)}`,
      jobType: triggerSource === 'cron' ? 'crawl' : 'manual_crawl',
      triggerSource,
      status: 'error',
      summary: `抓取任务执行失败：${msg}`,
      errorMessage: msg,
      details: {},
      startedAt,
      finishedAt,
    };
    insertSchedulerLog(log);
    return { ok: false, summary: log.summary, log };
  } finally {
    isCrawling = false;
  }
}

export async function triggerDailyPushNow(options?: {
  triggerSource?: 'cron' | 'manual';
  mode?: PushMode;
  orgId?: string;
  channelId?: string;
}): Promise<{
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
}> {
  const triggerSource = options?.triggerSource || 'manual';
  const normalizedMode: 'dry-run' | 'live' = options?.mode === 'live' ? 'live' : 'dry-run';
  const startedAt = new Date().toISOString();

  if (isPushing) {
    const log: SchedulerLog = {
      id: `slog-${crypto.randomUUID().slice(0, 8)}`,
      jobType: triggerSource === 'cron' ? 'daily_push' : 'manual_push',
      triggerSource,
      status: 'skipped',
      summary: '已有推送任务正在执行中，跳过重复触发',
      errorMessage: '',
      details: {},
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    insertSchedulerLog(log);
    return { ok: false, skipped: true, mode: normalizedMode, summary: log.summary, log, results: [] };
  }

  isPushing = true;
  try {
    const config = getSchedulerConfig();
    const zoned = getZonedTimeParts(new Date(), config.timezone);

    const activeOrgs = new Map(listOrganizations().map((o) => [o.id, o]));
    let channels = listPushChannelsInternal(options?.orgId).filter((c) => activeOrgs.has(c.orgId));
    if (options?.channelId) {
      channels = channels.filter((c) => c.id === options.channelId);
    } else {
      channels = channels.filter((c) => c.enabled && c.pushDaily);
    }

    const results: Array<{
      channelId: string;
      channelName: string;
      orgId: string;
      orgName: string;
      platform: string;
      ok: boolean;
      signed: boolean;
      statusText: string;
      payload?: Record<string, unknown>;
    }> = [];

    for (const ch of channels) {
      const org = activeOrgs.get(ch.orgId);
      if (!org) continue;
      const events = getEnrichedEventsForOrg(org.id);
      const res = await dispatchPush(ch, org, events, normalizedMode);
      results.push({
        channelId: ch.id,
        channelName: ch.name,
        orgId: org.id,
        orgName: org.name,
        platform: ch.platform,
        ok: res.ok,
        signed: res.signed,
        statusText: res.statusText,
        payload: res.payload,
      });
    }

    const finishedAt = new Date().toISOString();
    const okCount = results.filter((r) => r.ok).length;
    const failCount = results.length - okCount;
    const status: SchedulerLog['status'] =
      results.length === 0 ? 'skipped' : failCount === 0 ? 'ok' : okCount > 0 ? 'partial' : 'error';

    const errors = results
      .filter((r) => !r.ok)
      .map((r) => `${r.channelName}: ${r.statusText}`)
      .slice(0, 5);

    const summary =
      results.length === 0
        ? '未找到已启用的日报推送通道'
        : `推送 (${normalizedMode}) ${results.length} 个通道：成功 ${okCount} 个${failCount > 0 ? `，失败/跳过 ${failCount} 个` : ''}`;

    // Record global lastPushDate ONLY on cron trigger or full-broadcast live manual push (never on single org/channel test!)
    const isFullBroadcast = !options?.orgId && !options?.channelId;
    const configUpdate: Partial<SchedulerConfig> = {
      lastPushAt: finishedAt,
      lastPushStatus: `${normalizedMode}:${status}`,
      lastError: errors.join(' ; '),
    };
    if (triggerSource === 'cron' || (normalizedMode === 'live' && isFullBroadcast && okCount > 0)) {
      configUpdate.lastPushDate = zoned.dateStr;
    }
    saveSchedulerConfig(configUpdate);

    const log: SchedulerLog = {
      id: `slog-${crypto.randomUUID().slice(0, 8)}`,
      jobType: triggerSource === 'cron' ? 'daily_push' : 'manual_push',
      triggerSource,
      status,
      summary,
      errorMessage: errors.join(' ; '),
      details: {
        mode: normalizedMode,
        beijingDate: zoned.dateStr,
        totalChannels: results.length,
        okCount,
        failCount,
      },
      startedAt,
      finishedAt,
    };
    insertSchedulerLog(log);

    return {
      ok: status === 'ok' || status === 'partial',
      mode: normalizedMode,
      summary,
      log,
      results,
    };
  } finally {
    isPushing = false;
  }
}

async function schedulerTick(): Promise<void> {
  try {
    const config = getSchedulerConfig();
    if (!config.enabled) return;

    if (shouldRunScheduledCrawl(config) && !isCrawling) {
      await triggerCrawlNow({ triggerSource: 'cron' });
    }

    const latestConfig = getSchedulerConfig();
    if (shouldRunDailyPush(latestConfig) && !isPushing) {
      await triggerDailyPushNow({ triggerSource: 'cron', mode: 'live' });
    }
  } catch (err) {
    console.error('[Scheduler] tick error:', err);
  }
}

export function startScheduler(): void {
  if (timerHandle) return;
  // Check every 30 seconds; unref so standalone CLI scripts don't hang
  timerHandle = setInterval(() => {
    void schedulerTick();
  }, 30_000);
  if (typeof timerHandle.unref === 'function') {
    timerHandle.unref();
  }
}

export function stopScheduler(): void {
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
}

export function getSchedulerStatus() {
  const config = getSchedulerConfig();
  const beijingNow = getZonedTimeParts(new Date(), config.timezone);

  let nextCrawlAt: string | null = null;
  if (config.enabled) {
    const baseMs = config.lastCrawlAt ? Date.parse(config.lastCrawlAt) : Date.now();
    nextCrawlAt = new Date(
      (Number.isNaN(baseMs) ? Date.now() : baseMs) + config.crawlIntervalMinutes * 60_000
    ).toISOString();
  }

  return {
    config,
    runtime: {
      running: Boolean(timerHandle),
      isCrawling,
      isPushing,
      beijingNow: beijingNow.display,
      beijingDate: beijingNow.dateStr,
      beijingTime: beijingNow.timeStr,
      pushedToday: config.lastPushDate === beijingNow.dateStr,
      nextCrawlAt,
    },
    logs: listSchedulerLogs(20),
  };
}
