import type { Source } from '../types.ts';

export interface CrawledItem {
  title: string;
  url: string;
  snippet: string;
  publishedAt: string;
}

function decodeHtml(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block: string, tag: string): string {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(regex);
  return m ? decodeHtml(m[1]) : '';
}

function extractAtomLink(block: string): string {
  const m = block.match(/<link[^>]+href=["']([^"']+)["'][^>]*>/i);
  return m ? m[1] : extractTag(block, 'link');
}

export function parseRssOrAtom(xml: string, limit = 8): CrawledItem[] {
  const items: CrawledItem[] = [];
  const itemRegex = /<item[\s>]([\s\S]*?)<\/item>/gi;
  const entryRegex = /<entry[\s>]([\s\S]*?)<\/entry>/gi;

  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    const title = extractTag(block, 'title');
    const url = extractTag(block, 'link') || extractTag(block, 'guid');
    const snippet = (extractTag(block, 'description') || extractTag(block, 'content:encoded')).slice(0, 260);
    const pub = extractTag(block, 'pubDate') || extractTag(block, 'dc:date');
    const parsedDate = pub && !Number.isNaN(Date.parse(pub)) ? new Date(pub).toISOString() : new Date().toISOString();
    if (title && url) {
      items.push({ title, url, snippet: snippet || title, publishedAt: parsedDate });
    }
  }

  if (items.length === 0) {
    while ((match = entryRegex.exec(xml)) !== null && items.length < limit) {
      const block = match[1];
      const title = extractTag(block, 'title');
      const url = extractAtomLink(block);
      const snippet = (extractTag(block, 'summary') || extractTag(block, 'content')).slice(0, 260);
      const pub = extractTag(block, 'updated') || extractTag(block, 'published');
      const parsedDate = pub && !Number.isNaN(Date.parse(pub)) ? new Date(pub).toISOString() : new Date().toISOString();
      if (title && url) {
        items.push({ title, url, snippet: snippet || title, publishedAt: parsedDate });
      }
    }
  }

  return items;
}

export async function crawlSource(source: Source): Promise<{ items: CrawledItem[]; status: string; mode: 'live' | 'simulated' }> {
  // Real HTTP fetch for standard RSS/Atom/JSON URLs
  if ((source.connectorType === 'rss' || source.connectorType === 'api') && /^https?:\/\//i.test(source.url) && !source.url.includes('internal.ctf-demo')) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const res = await fetch(source.url, {
        headers: { 'User-Agent': 'HotAI-Intel-Hub/0.1 (+https://hotai.local)' },
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.ok) {
        const text = await res.text();
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
          try {
            const parsed = JSON.parse(text);
            const arr = Array.isArray(parsed) ? parsed : parsed.items || parsed.data || [];
            const items: CrawledItem[] = arr.slice(0, 6).map((x: Record<string, unknown>) => ({
              title: String(x.title || x.name || 'Untitled'),
              url: String(x.url || x.link || source.url),
              snippet: String(x.summary || x.description || x.content || '').slice(0, 260),
              publishedAt: x.publishedAt ? String(x.publishedAt) : new Date().toISOString(),
            }));
            if (items.length > 0) return { items, status: `ok_live_json (${items.length})`, mode: 'live' };
          } catch {
            // Fall through to RSS parser
          }
        }
        const rssItems = parseRssOrAtom(text, 6);
        if (rssItems.length > 0) {
          return { items: rssItems, status: `ok_live_rss (${rssItems.length})`, mode: 'live' };
        }
      }
    } catch {
      // Network might be restricted or source unreachable; report cleanly
      return {
        items: [],
        status: 'unreachable_network_or_timeout',
        mode: 'live',
      };
    }
  }

  // Simulated connector output for social_bridge / internal demo connectors
  if (source.connectorType === 'social_bridge' || source.connectorType === 'internal' || source.connectorType === 'web') {
    const nowIso = new Date().toISOString();
    const demoItem: CrawledItem =
      source.category.includes('社媒') || source.url.includes('xiaohongshu')
        ? {
            title: `[实时桥接] 小红书“古法轻克重金饰+职场叠戴”话题近6小时新增笔记 1,240 篇`,
            url: source.url,
            snippet: '消费者对 2g-4g 轻克重硬足金与国潮联名款式讨论度持续升温，多位时尚KOL对比周大福、老铺黄金与周生生工艺细节。',
            publishedAt: nowIso,
          }
        : source.category.includes('文旅')
          ? {
              title: `[实时监测] 港澳及大湾区重点商圈年底免税及高端酒店联名套餐预订增长 28%`,
              url: source.url,
              snippet: '跨境商旅客流回升带动高端酒店套房与奢侈品私享会联合转化率提升。',
              publishedAt: nowIso,
            }
          : {
              title: `[实时监测] ${source.name} 捕获最新行业动态与关键价格信号`,
              url: source.url,
              snippet: `来自 ${source.name}（L${source.tier} 信源）的最新行业数据更新，涉及黄金工艺、零售AI及消费趋势变化。`,
              publishedAt: nowIso,
            };
    return { items: [demoItem], status: 'ok_connector_sync (1)', mode: 'simulated' };
  }

  return { items: [], status: 'no_items', mode: 'live' };
}
