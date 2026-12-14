import crypto from 'node:crypto';
import { getDb } from '../db.ts';
import type { EnrichedEvent, Organization, PushChannel } from '../types.ts';

export function buildDailyBriefingMarkdown(org: Organization, events: EnrichedEvent[]): {
  title: string;
  markdown: string;
  hasRedline: boolean;
} {
  const dateStr = new Date().toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const redlines = events.filter((e) => e.perspective.isRedlineAlert);
  const topEvents = events.slice(0, 5);

  const lines: string[] = [];
  lines.push(`# 📡 ${org.name} · AI 情报简报 (${dateStr})`);
  lines.push(`> 覆盖事件：${events.length} 条 | 红线预警：${redlines.length} 条 | 数据隔离范围：${org.code}`);
  lines.push('');

  if (redlines.length > 0) {
    lines.push('## 🚨 红线突发预警（需优先处置）');
    for (const ev of redlines) {
      lines.push(`- **${ev.title}**（综合分 ${ev.perspective.finalScore} / 独立信源 ${ev.participantCount}）`);
      lines.push(`  - 影响研判：${ev.perspective.impactSummary}`);
      lines.push(`  - 建议动作：${ev.perspective.actionAdvice}`);
    }
    lines.push('');
  }

  lines.push('## 🔥 核心热点与角色化解读');
  topEvents.forEach((ev, idx) => {
    lines.push(`### ${idx + 1}. ${ev.title}`);
    lines.push(`- **指标**：全网热度 \`${ev.globalHeat}\` · 组织相关度 \`${ev.perspective.relevanceScore}\` · 独立信源 \`${ev.participantCount}家\``);
    lines.push(`- **角色解读**：${ev.perspective.impactSummary}`);
    lines.push(`- **行动建议**：${ev.perspective.actionAdvice}`);
    lines.push('');
  });

  return {
    title: `${org.name} · AI 情报简报 (${dateStr})`,
    markdown: lines.join('\n'),
    hasRedline: redlines.length > 0,
  };
}

export function buildPlatformPayload(
  channel: PushChannel,
  title: string,
  markdown: string,
  hasRedline: boolean
): Record<string, unknown> {
  if (channel.platform === 'wecom') {
    // Enterprise WeChat (企业微信) Group Robot Webhook format
    return {
      msgtype: 'markdown',
      markdown: {
        content: markdown.slice(0, 3800),
      },
    };
  }

  if (channel.platform === 'feishu') {
    // Feishu / Lark (飞书) Interactive Card format
    return {
      msg_type: 'interactive',
      card: {
        config: { wide_screen_mode: true },
        header: {
          template: hasRedline ? 'red' : 'blue',
          title: {
            tag: 'plain_text',
            content: hasRedline ? `🚨 [红线预警] ${title}` : `📡 ${title}`,
          },
        },
        elements: [
          {
            tag: 'markdown',
            content: markdown.slice(0, 3500),
          },
          {
            tag: 'note',
            elements: [
              {
                tag: 'plain_text',
                content: '由 HotAI Intel Hub 多租户情报引擎自动生成 · 支持私有化部署与 MCP 调用',
              },
            ],
          },
        ],
      },
    };
  }

  // Generic Webhook
  return {
    event: hasRedline ? 'redline_alert' : 'daily_briefing',
    title,
    markdown,
    timestamp: new Date().toISOString(),
  };
}

export async function dispatchPush(
  channel: PushChannel,
  org: Organization,
  events: EnrichedEvent[],
  mode: 'preview' | 'live'
): Promise<{
  ok: boolean;
  mode: 'preview' | 'live';
  statusText: string;
  payload: Record<string, unknown>;
  markdown: string;
}> {
  const { title, markdown, hasRedline } = buildDailyBriefingMarkdown(org, events);
  const payload = buildPlatformPayload(channel, title, markdown, hasRedline);
  const db = getDb();
  const now = new Date().toISOString();

  let ok = true;
  let statusText = 'preview_generated';

  if (mode === 'live') {
    if (!channel.webhookUrl || channel.webhookUrl.includes('demo-replace')) {
      ok = false;
      statusText = 'skipped_demo_webhook_url (请先填入真实企微/飞书 Webhook 地址)';
    } else {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(channel.webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timer);
        ok = res.ok;
        statusText = res.ok ? `live_sent_http_${res.status}` : `live_failed_http_${res.status}`;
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
    title,
    JSON.stringify(payload).slice(0, 1200),
    mode,
    statusText,
    now
  );

  return { ok, mode, statusText, payload, markdown };
}
