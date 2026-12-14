import crypto from 'node:crypto';
import { getDb, getTenant } from '../db.ts';
import type { EnrichedEvent, Organization, PushChannelInternal, PushMode } from '../types.ts';

export function formatBeijingDate(date = new Date()): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(date); // YYYY-MM-DD
}

export function formatBeijingDateTime(date = new Date()): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const g = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}`;
}

function getWebBaseUrl(): string {
  return (process.env.PUBLIC_WEB_URL || `http://127.0.0.1:${process.env.PORT || 3001}`).replace(/\/$/, '');
}

function clampText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').replace(/\|/g, '｜').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function inferMaturityTag(ev: EnrichedEvent): string {
  if (ev.perspective.isRedlineAlert) return '[红线预警]';
  const text = `${ev.title} ${ev.summary}`.toLowerCase();
  if (/\bapi\b|sdk|endpoint|定价|pricing|responses api/.test(text)) return '[可用API]';
  if (/开源|open[- ]?source|github|hugging ?face|weights|权重|apache|mit/.test(text)) return '[开源可用]';
  if (ev.articles.some((a) => a.sourceTier === 1)) return '[一手发布]';
  return '[行业趋势]';
}

function resolveRoleLabel(org: Organization, channel?: PushChannelInternal): string {
  if (channel?.titlePrefix?.trim()) {
    return channel.titlePrefix.trim().replace(/^\[|\]$/g, '');
  }
  const parts = org.name.split('·').map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : org.name;
}

/**
 * Official Feishu Custom Bot Signature specification:
 * string_to_sign = `${timestamp}\n${secret}`
 * sign = base64(HMAC-SHA256(key = string_to_sign, data = ""))
 */
export function computeFeishuSignature(
  secret: string,
  timestampSec?: number
): { timestamp: string; sign: string } {
  const ts = String(timestampSec ?? Math.floor(Date.now() / 1000));
  const stringToSign = `${ts}\n${secret}`;
  const sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
  return { timestamp: ts, sign };
}

export function buildDailyBriefingMarkdown(
  org: Organization,
  events: EnrichedEvent[],
  tenantName?: string
): {
  title: string;
  markdown: string;
  hasRedline: boolean;
  dateStr: string;
  tenantLabel: string;
  conclusions: string[];
} {
  const dateStr = formatBeijingDate();
  const tenant = tenantName || getTenant(org.tenantId)?.name || org.tenantId;
  const redlines = events.filter((e) => e.perspective.isRedlineAlert);
  const topEvents = events.slice(0, 5);

  const conclusions: string[] = [];
  if (redlines.length > 0) {
    conclusions.push(clampText(`红线预警 ${redlines.length} 条：${redlines[0].title}`, 40));
  }
  for (const ev of topEvents) {
    if (conclusions.length >= 3) break;
    if (redlines.some((r) => r.id === ev.id)) continue;
    const tag = inferMaturityTag(ev);
    conclusions.push(clampText(`${tag} ${ev.title}`, 40));
  }
  if (conclusions.length === 0) {
    conclusions.push('今日暂无达到滤镜阈值的新增热点事件');
  }

  const lines: string[] = [];
  const roleLabel = resolveRoleLabel(org);
  const headerTitle =
    org.roleType === 'personal'
      ? `HotAI 个人每日精选 (${dateStr})`
      : `[${roleLabel}] ${tenant} · AI 情报日报 (${dateStr})`;

  lines.push(`# 📡 ${headerTitle}`);
  lines.push(`> 租户：${tenant} | 视角：${org.name} (${org.code}) | 覆盖事件：${events.length} 条 | 红线：${redlines.length} 条`);
  lines.push('');
  lines.push('## 核心结论');
  conclusions.forEach((c) => lines.push(`- ${c}`));
  lines.push('');

  lines.push('## 精选事件与本视角建议');
  if (topEvents.length === 0) {
    lines.push('暂无达到当前滤镜阈值的核心事件，系统将在下个抓取周期自动更新。');
  } else {
    topEvents.forEach((ev, idx) => {
      const tag = inferMaturityTag(ev);
      const primaryLink = ev.articles[0]?.url || `${getWebBaseUrl()}/?orgId=${org.id}`;
      const primarySource = ev.articles[0]?.sourceName || 'Web 详情';
      lines.push(`### ${idx + 1}. ${tag} ${ev.title}`);
      lines.push(`- 热度 \`${ev.globalHeat}\` · 相关度 \`${ev.perspective.relevanceScore}\` · 独立信源 \`${ev.participantCount}家\``);
      lines.push(`- 事实：${clampText(ev.summary, 110)}`);
      lines.push(`- 建议：${clampText(ev.perspective.actionAdvice, 90)}`);
      lines.push(`- 来源：[${primarySource}](${primaryLink})`);
      lines.push('');
    });
  }

  lines.push(`---`);
  lines.push(`信息边界提示：统计截止北京时间 ${formatBeijingDateTime()}，基于公开一手信源自动聚簇提炼，正式商业决策前请核对原始链接。`);

  return {
    title: headerTitle,
    markdown: lines.join('\n'),
    hasRedline: redlines.length > 0,
    dateStr,
    tenantLabel: tenant,
    conclusions,
  };
}

/**
 * Strict 5-section Feishu Interactive Card (zero Markdown tables, mobile-optimized):
 * 1. Header (blue / turquoise / red + personal or [RoleName] title)
 * 2. Core Conclusions (<= 3 bullets, each <= 40 chars)
 * 3. Selected Event Blocks separated by `hr` (each body <= 180 chars: [maturity] + 1-line fact + advice + primary link)
 * 4. Boundary & Verification `note`
 * 5. Bottom `action` with 2 URL jump buttons ("打开 Web 完整日报" & "微调关注词")
 */
export function buildFeishuInteractiveCard(
  channel: PushChannelInternal,
  org: Organization,
  events: EnrichedEvent[],
  briefing: {
    title: string;
    hasRedline: boolean;
    dateStr: string;
    tenantLabel: string;
    conclusions: string[];
  }
): Record<string, unknown> {
  const webBase = getWebBaseUrl();
  const roleLabel = resolveRoleLabel(org, channel);
  const topEvents = events.slice(0, 4);

  // 1. Header theme color: red (redline) / turquoise (personal or positive insights) / blue (standard enterprise)
  const positiveCount = topEvents.filter((e) => e.sentiment === 'positive').length;
  const headerTemplate: 'red' | 'turquoise' | 'blue' = briefing.hasRedline
    ? 'red'
    : org.roleType === 'personal' || (topEvents.length > 0 && positiveCount >= Math.ceil(topEvents.length / 2))
      ? 'turquoise'
      : 'blue';

  const cardTitle =
    org.roleType === 'personal' && channel.deliveryMode !== 'demo_single_group'
      ? `HotAI 每日 AI 精选 (${briefing.dateStr})`
      : `[${roleLabel}] ${briefing.tenantLabel} · 情报日报 (${briefing.dateStr})`;

  // 2. Core Conclusions (<= 3 bullets, each <= 40 chars)
  const conclusions = briefing.conclusions.slice(0, 3).map((c) => clampText(c, 40));
  const conclusionMd = [
    `**核心结论**（${briefing.dateStr} · 覆盖 ${events.length} 条）`,
    ...conclusions.map((c) => `• ${c}`),
  ].join('\n');

  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'markdown',
      content: conclusionMd,
    },
  ];

  // 3. Selected Event Blocks separated by `hr` (each <= 180 chars)
  if (topEvents.length === 0) {
    elements.push({ tag: 'hr' });
    elements.push({
      tag: 'markdown',
      content: '[待更新] 今日暂无达到滤镜阈值的新增热点，请点击下方按钮微调关注词或触发采集。',
    });
  } else {
    for (const ev of topEvents) {
      elements.push({ tag: 'hr' });
      const tag = inferMaturityTag(ev);
      const primaryUrl = ev.articles[0]?.url || `${webBase}/?orgId=${org.id}&tab=feed`;
      const linkText = `[原文](${primaryUrl})`;
      // Keep body strictly <= 180 chars (excluding URL href length, and total text compact)
      const headline = clampText(ev.title, 42);
      const fact = clampText(ev.summary, 48);
      const advice = clampText(ev.perspective.actionAdvice, 46);
      const meta = `热度 ${ev.globalHeat} · ${ev.participantCount}源`;
      let body = `${tag} **${headline}**\n${fact}\n建议：${advice}（${meta}）`;
      if (body.length > 170) {
        body = clampText(body, 170);
      }
      elements.push({
        tag: 'markdown',
        content: `${body} ${linkText}`,
      });
    }
  }

  // 4. Boundary & Verification Note
  const deliveryHint =
    channel.deliveryMode === 'demo_single_group' ? '演示单群同屏对比模式' : '生产独立分群模式';
  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: `边界与核实：截至北京时间 ${formatBeijingDateTime()} · ${briefing.tenantLabel}/${roleLabel} (${deliveryHint}) · 内容由公开信源自动提炼，正式决策请核对原文。`,
      },
    ],
  });

  // 5. Bottom URL Action Buttons (2 buttons)
  elements.push({
    tag: 'action',
    actions: [
      {
        tag: 'button',
        text: { tag: 'plain_text', content: '打开 Web 完整日报' },
        type: 'primary',
        url: `${webBase}/?orgId=${encodeURIComponent(org.id)}&tab=push`,
      },
      {
        tag: 'button',
        text: { tag: 'plain_text', content: '微调关注词' },
        type: 'default',
        url: `${webBase}/?orgId=${encodeURIComponent(org.id)}&tab=lens`,
      },
    ],
  });

  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true, enable_forward: true },
      header: {
        template: headerTemplate,
        title: {
          tag: 'plain_text',
          content: briefing.hasRedline ? `🚨 ${cardTitle}` : cardTitle,
        },
      },
      elements,
    },
  };
}

export function buildPlatformPayload(
  channel: PushChannelInternal,
  org: Organization,
  events: EnrichedEvent[],
  briefing: {
    title: string;
    markdown: string;
    hasRedline: boolean;
    dateStr: string;
    tenantLabel: string;
    conclusions: string[];
  },
  timestampSec?: number
): { payload: Record<string, unknown>; signed: boolean; timestamp?: string } {
  if (channel.platform === 'wecom') {
    return {
      payload: {
        msgtype: 'markdown',
        markdown: {
          content: briefing.markdown.slice(0, 3800),
        },
      },
      signed: false,
    };
  }

  if (channel.platform === 'feishu') {
    const cardPayload = buildFeishuInteractiveCard(channel, org, events, briefing);
    if (channel.secret && channel.secret.trim().length > 0) {
      const { timestamp, sign } = computeFeishuSignature(channel.secret.trim(), timestampSec);
      return {
        payload: {
          timestamp,
          sign,
          ...cardPayload,
        },
        signed: true,
        timestamp,
      };
    }
    return { payload: cardPayload, signed: false };
  }

  return {
    payload: {
      event: briefing.hasRedline ? 'redline_alert' : 'daily_briefing',
      tenant: briefing.tenantLabel,
      org: { id: org.id, name: org.name, code: org.code, roleType: org.roleType },
      deliveryMode: channel.deliveryMode,
      title: briefing.title,
      conclusions: briefing.conclusions,
      markdown: briefing.markdown,
      eventsCount: events.length,
      timestamp: new Date().toISOString(),
    },
    signed: false,
  };
}

export async function dispatchPush(
  channel: PushChannelInternal,
  org: Organization,
  events: EnrichedEvent[],
  modeInput: PushMode
): Promise<{
  ok: boolean;
  mode: 'dry-run' | 'live';
  statusText: string;
  signed: boolean;
  timestamp?: string;
  deliveryMode: PushChannelInternal['deliveryMode'];
  validation: {
    webhookConfigured: boolean;
    isPlaceholderUrl: boolean;
    signatureReady: boolean;
    cardValid: boolean;
    hasFiveSections: boolean;
  };
  payload: Record<string, unknown>;
  markdown: string;
}> {
  const normalizedMode: 'dry-run' | 'live' = modeInput === 'live' ? 'live' : 'dry-run';
  const briefing = buildDailyBriefingMarkdown(org, events);
  const { payload, signed, timestamp } = buildPlatformPayload(channel, org, events, briefing);
  const db = getDb();
  const now = new Date().toISOString();

  const url = (channel.webhookUrl || '').trim();
  const isPlaceholderUrl = !url || url.includes('demo-replace') || url.includes('replace-with');
  const webhookConfigured = /^https?:\/\//i.test(url) && !isPlaceholderUrl;

  const cardObj = (payload.card || {}) as Record<string, unknown>;
  const cardElements = Array.isArray(cardObj.elements) ? (cardObj.elements as Array<Record<string, unknown>>) : [];
  const hasHeader = Boolean(cardObj.header);
  const hasConclusion = cardElements.length > 0 && cardElements[0]?.tag === 'markdown';
  const hasHrBlocks = cardElements.some((el) => el.tag === 'hr');
  const hasNote = cardElements.some((el) => el.tag === 'note');
  const actionEl = cardElements.find((el) => el.tag === 'action');
  const hasTwoActionButtons = Boolean(
    actionEl && Array.isArray(actionEl.actions) && (actionEl.actions as unknown[]).length === 2
  );
  const hasFiveSections =
    channel.platform === 'feishu' ? hasHeader && hasConclusion && hasHrBlocks && hasNote && hasTwoActionButtons : true;

  const cardValid = channel.platform === 'feishu' ? payload.msg_type === 'interactive' && hasFiveSections : true;
  const signatureReady =
    !channel.secret || (signed && typeof payload.sign === 'string' && typeof payload.timestamp === 'string');

  let ok = true;
  let statusText = signed ? 'dry_run_ok_signed' : 'dry_run_ok_unsigned';

  if (normalizedMode === 'live') {
    if (!webhookConfigured) {
      ok = false;
      statusText = 'skipped_placeholder_webhook (请先填入真实飞书/企微 Webhook 地址)';
    } else {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timer);
        const respText = await res.text().catch(() => '');
        let apiOk = res.ok;
        let apiDetail = '';
        if (channel.platform === 'feishu' && respText) {
          try {
            const parsed = JSON.parse(respText) as { code?: number; StatusCode?: number; msg?: string };
            const code = parsed.code ?? parsed.StatusCode;
            if (typeof code === 'number' && code !== 0) {
              apiOk = false;
              apiDetail = ` code=${code} ${parsed.msg || ''}`.trim();
            }
          } catch {
            // non-JSON
          }
        }
        ok = apiOk;
        statusText = apiOk
          ? `live_sent_http_${res.status}${signed ? '_signed' : ''}`
          : `live_failed_http_${res.status}${apiDetail ? ` (${apiDetail})` : ''}`;
      } catch (err) {
        ok = false;
        statusText = `live_error: ${err instanceof Error ? err.message : 'network_error'}`;
      }
    }
  }

  db.prepare('UPDATE push_channels SET last_pushed_at = ?, last_push_status = ? WHERE id = ?').run(
    now,
    statusText,
    channel.id
  );

  db.prepare(`
    INSERT INTO push_logs (id, channel_id, org_id, platform, title, payload_preview, mode, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `plog-${crypto.randomUUID().slice(0, 8)}`,
    channel.id,
    org.id,
    channel.platform,
    briefing.title,
    JSON.stringify(payload).slice(0, 2200),
    normalizedMode,
    statusText,
    now
  );

  return {
    ok,
    mode: normalizedMode,
    statusText,
    signed,
    timestamp,
    deliveryMode: channel.deliveryMode,
    validation: {
      webhookConfigured,
      isPlaceholderUrl,
      signatureReady,
      cardValid,
      hasFiveSections,
    },
    payload,
    markdown: briefing.markdown,
  };
}
