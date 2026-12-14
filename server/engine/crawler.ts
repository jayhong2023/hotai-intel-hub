import zlib from 'node:zlib';
import type { Source } from '../types.ts';
import { enrichWithDedupeKeys } from './dedupe.ts';

export interface CrawledItem {
  title: string;
  url: string;
  snippet: string;
  publishedAt: string;
  /** RSS/Atom <guid>/<id>, used as an extra canonical-id extraction hint. */
  guid?: string;
  /** Adapter-provided canonical id (e.g. `aihot:<id>`, `or-model:<id>`). */
  canonicalId?: string;
  /** Filled by crawlSource via enrichWithDedupeKeys(). */
  urlCanon?: string;
  titleHash?: string;
}

export interface CrawlResult {
  items: CrawledItem[];
  status: string;
  mode: 'live' | 'plugin';
  error?: string;
  durationMs: number;
  bytesRead?: number;
}

export type ConnectorPlugin = (source: Source) => Promise<CrawlResult>;

const connectorPlugins = new Map<'social_bridge' | 'internal', ConnectorPlugin>();

export function registerConnectorPlugin(type: 'social_bridge' | 'internal', plugin: ConnectorPlugin): void {
  connectorPlugins.set(type, plugin);
}

const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_CONCURRENCY = 4;
const HOST_MIN_INTERVAL_MS = 300;
// >= 2 MB to accommodate large primary feeds such as OpenAI News RSS (~887 KB)
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const USER_AGENT =
  'Mozilla/5.0 (compatible; HotAI-Intel-Hub/1.0; +https://github.com/hotai-intel-hub)';

// Lightweight concurrency & per-host rate limiter
let activeRequests = 0;
const waitQueue: Array<() => void> = [];
const hostLastRequest = new Map<string, number>();

async function acquireSlot(urlStr: string): Promise<void> {
  while (activeRequests >= MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  activeRequests++;

  try {
    const host = new URL(urlStr).hostname;
    const last = hostLastRequest.get(host) || 0;
    const delta = Date.now() - last;
    if (delta < HOST_MIN_INTERVAL_MS) {
      await new Promise((r) => setTimeout(r, HOST_MIN_INTERVAL_MS - delta));
    }
    hostLastRequest.set(host, Date.now());
  } catch {
    // ignore URL parse error here; fetch will handle it
  }
}

function releaseSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  const next = waitQueue.shift();
  if (next) next();
}

// ---------------------------------------------------------------------------
// Response cache (ETag / If-Modified-Since + TTL) and GitHub API rate budgeting.
// GitHub Releases API allows only 60 anonymous requests/hour per IP, so each
// api.github.com source is cached (default 45 min) + conditionally revalidated
// (304 responses do not count against the GitHub quota) and globally budgeted.
// ---------------------------------------------------------------------------
interface ResponseCacheEntry {
  etag?: string;
  lastModified?: string;
  items: CrawledItem[];
  status: string;
  bytesRead?: number;
  fetchedAt: number;
}

const responseCache = new Map<string, ResponseCacheEntry>();
const GITHUB_API_HOST = 'api.github.com';
const GITHUB_CACHE_TTL_MS =
  Math.max(1, Number(process.env.GITHUB_CACHE_TTL_MINUTES || 45)) * 60_000;
const GITHUB_HOURLY_BUDGET = Math.max(1, Number(process.env.GITHUB_HOURLY_BUDGET || 40));
const githubRequestTimestamps: number[] = [];

function isGithubApiUrl(urlStr: string): boolean {
  try {
    return new URL(urlStr).hostname.toLowerCase() === GITHUB_API_HOST;
  } catch {
    return false;
  }
}

function githubBudgetRemaining(): number {
  const cutoff = Date.now() - 3600_000;
  while (githubRequestTimestamps.length > 0 && githubRequestTimestamps[0] < cutoff) {
    githubRequestTimestamps.shift();
  }
  return GITHUB_HOURLY_BUDGET - githubRequestTimestamps.length;
}

function cachedCrawlResult(entry: ResponseCacheEntry, started: number, status: string): CrawlResult {
  return {
    items: entry.items,
    status: `${status} (${entry.items.length})`,
    mode: 'live',
    durationMs: Date.now() - started,
    bytesRead: entry.bytesRead,
  };
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeResolveUrl(href: string, baseUrl: string): string | null {
  try {
    const trimmed = decodeHtmlEntities(href).trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('javascript:') || trimmed.startsWith('mailto:')) {
      return null;
    }
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    resolved.hash = '';
    return resolved.toString();
  } catch {
    return null;
  }
}

function parseDateSafe(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const parsed = Date.parse(cleaned);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString();
  }
  const ymd = cleaned.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymd) {
    const iso = `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}T00:00:00.000Z`;
    if (!Number.isNaN(Date.parse(iso))) return iso;
  }
  return null;
}

function extractXmlTag(block: string, tag: string): string {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(regex);
  return m ? stripTags(m[1]) : '';
}

function extractAtomLink(block: string): string {
  const alt =
    block.match(/<link[^>]+rel=["']alternate["'][^>]+href=["']([^"']+)["'][^>]*>/i) ||
    block.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']alternate["'][^>]*>/i);
  if (alt) return decodeHtmlEntities(alt[1]).trim();
  const anyHref = block.match(/<link[^>]+href=["']([^"']+)["'][^>]*>/i);
  return anyHref ? decodeHtmlEntities(anyHref[1]).trim() : extractXmlTag(block, 'link');
}

export function looksLikeRssOrAtomContent(raw: string): boolean {
  const cleaned = raw.replace(/^\uFEFF/, '').trimStart().slice(0, 1000);
  return (
    /^<\?xml\b/i.test(cleaned) ||
    /^<rss[\s>]/i.test(cleaned) ||
    /^<feed[\s>]/i.test(cleaned) ||
    /^<rdf:RDF[\s>]/i.test(cleaned) ||
    /<(rss|feed)[\s>]/i.test(cleaned)
  );
}

export function parseRssOrAtom(xml: string, baseUrl: string, limit = 8): CrawledItem[] {
  const cleanedXml = xml.replace(/^\uFEFF/, '');
  const items: CrawledItem[] = [];
  const itemRegex = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  const entryRegex = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi;

  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(cleanedXml)) !== null && items.length < limit) {
    const block = match[1];
    const title = extractXmlTag(block, 'title');
    const rawUrl = extractXmlTag(block, 'link') || extractXmlTag(block, 'guid');
    const url = safeResolveUrl(rawUrl, baseUrl);
    const snippet = (extractXmlTag(block, 'description') || extractXmlTag(block, 'content:encoded')).slice(0, 300);
    const pub = extractXmlTag(block, 'pubDate') || extractXmlTag(block, 'dc:date') || extractXmlTag(block, 'date');
    const publishedAt = parseDateSafe(pub) || new Date().toISOString();
    const guid = extractXmlTag(block, 'guid') || undefined;
    if (title && url) {
      items.push({ title, url, snippet: snippet || title, publishedAt, guid });
    }
  }

  if (items.length === 0) {
    while ((match = entryRegex.exec(cleanedXml)) !== null && items.length < limit) {
      const block = match[1];
      const title = extractXmlTag(block, 'title');
      const rawUrl = extractAtomLink(block);
      const url = safeResolveUrl(rawUrl, baseUrl);
      const snippet = (extractXmlTag(block, 'summary') || extractXmlTag(block, 'content')).slice(0, 300);
      const pub = extractXmlTag(block, 'published') || extractXmlTag(block, 'updated');
      const publishedAt = parseDateSafe(pub) || new Date().toISOString();
      const guid = extractXmlTag(block, 'id') || undefined;
      if (title && url) {
        items.push({ title, url, snippet: snippet || title, publishedAt, guid });
      }
    }
  }

  return items;
}

/**
 * Dedicated JSON API adapters:
 * 1) AIHOT Public Items API (/api/v1/items)
 * 2) Hugging Face Daily Papers API (/api/daily_papers)
 * 3) Hacker News Algolia High-Signal API (/api/v1/search_by_date)
 * 4) GitHub Releases API ([{ tag_name, name, html_url, body, published_at }])
 * 5) OpenRouter Models API ({ data: [{ id, name, created, pricing }] }) — only models created within the recent window
 * 6) Generic JSON array / { items | data | articles | hits }
 */
export function parseJsonApiItems(parsed: unknown, baseUrl: string, limit = 10): CrawledItem[] {
  const items: CrawledItem[] = [];

  // Adapter A: AIHOT Public Items API
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as Record<string, unknown>).items)
  ) {
    const rawItems = (parsed as { items: Array<Record<string, unknown>> }).items;
    for (const x of rawItems.slice(0, limit)) {
      const links = (x.links || {}) as Record<string, unknown>;
      const rawUrl = String(links.original || links.aihot || x.url || x.link || '');
      const url = safeResolveUrl(rawUrl, baseUrl) || baseUrl;
      const title = String(x.title || x.originalTitle || x.name || '').trim();
      const summary = String(x.summary || x.reason || x.description || x.content || title).trim();
      const pub = parseDateSafe(String(x.publishedAt || x.discoveredAt || x.created_at || '')) || new Date().toISOString();
      const canonicalId = x.id !== undefined && x.id !== null && String(x.id).trim() ? `aihot:${String(x.id).trim()}` : undefined;
      if (title) {
        items.push({ title, url, snippet: summary.slice(0, 300), publishedAt: pub, canonicalId });
      }
    }
    if (items.length > 0) return items;
  }

  // Adapter B: Hacker News Algolia API ({ hits: [...] })
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as Record<string, unknown>).hits)
  ) {
    const hits = (parsed as { hits: Array<Record<string, unknown>> }).hits;
    for (const hit of hits.slice(0, limit)) {
      const title = String(hit.title || hit.story_title || '').trim();
      const objectId = String(hit.objectID || '');
      const fallbackHn = objectId ? `https://news.ycombinator.com/item?id=${objectId}` : baseUrl;
      const url = safeResolveUrl(String(hit.url || hit.story_url || fallbackHn), baseUrl) || fallbackHn;
      const points = Number(hit.points || 0);
      const comments = Number(hit.num_comments || 0);
      const storyText = typeof hit.story_text === 'string' && hit.story_text.trim() ? stripTags(hit.story_text) : '';
      const snippet = storyText
        ? `${storyText.slice(0, 220)} (HN ${points} pts / ${comments} comments)`
        : `Hacker News 高热讨论 (${points} points · ${comments} comments): ${title}`;
      const pub = parseDateSafe(String(hit.created_at || '')) || new Date().toISOString();
      if (title) {
        items.push({ title, url, snippet: snippet.slice(0, 300), publishedAt: pub });
      }
    }
    if (items.length > 0) return items;
  }

  // Adapter C: Hugging Face Daily Papers API ([{ paper: { id, title, summary, publishedAt }, ... }])
  if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] && 'paper' in (parsed[0] as Record<string, unknown>)) {
    for (const row of (parsed as Array<Record<string, unknown>>).slice(0, limit)) {
      const paper = (row.paper || {}) as Record<string, unknown>;
      const paperId = String(paper.id || '').trim();
      const title = String(row.title || paper.title || '').trim();
      const summary = String(row.summary || paper.summary || title).replace(/\s+/g, ' ').trim();
      const url = paperId ? `https://huggingface.co/papers/${paperId}` : baseUrl;
      const pub = parseDateSafe(String(row.publishedAt || paper.publishedAt || '')) || new Date().toISOString();
      if (title) {
        items.push({ title, url, snippet: summary.slice(0, 300), publishedAt: pub });
      }
    }
    if (items.length > 0) return items;
  }

  // Adapter E1: GitHub Releases API ([{ tag_name, name, html_url, body, published_at }])
  if (
    Array.isArray(parsed) &&
    parsed.length > 0 &&
    parsed[0] &&
    typeof parsed[0] === 'object' &&
    ('tag_name' in (parsed[0] as Record<string, unknown>) || 'html_url' in (parsed[0] as Record<string, unknown>))
  ) {
    for (const rel of (parsed as Array<Record<string, unknown>>).slice(0, limit)) {
      const tag = String(rel.tag_name || '').trim();
      const title = String(rel.name || '').trim() || tag;
      const htmlUrl = String(rel.html_url || '').trim();
      const url = htmlUrl ? safeResolveUrl(htmlUrl, baseUrl) : null;
      const bodyText = typeof rel.body === 'string' ? stripTags(rel.body) : '';
      const snippet = (bodyText || `Release ${tag}`).slice(0, 300);
      const pub = parseDateSafe(String(rel.published_at || rel.created_at || '')) || new Date().toISOString();
      if (title && url) {
        items.push({ title, url, snippet, publishedAt: pub });
      }
    }
    if (items.length > 0) return items;
  }

  // Adapter E2: OpenRouter Models API ({ data: [{ id, name, created, pricing, context_length }] })
  // Without persistent state we only surface models created inside the recent window; pricing-change
  // detection is a follow-up (see notes in presets/personal-ai.json).
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Array.isArray((parsed as Record<string, unknown>).data)
  ) {
    const rawModels = (parsed as { data: Array<Record<string, unknown>> }).data;
    const firstModel = rawModels.length > 0 && rawModels[0] && typeof rawModels[0] === 'object' ? rawModels[0] : null;
    if (firstModel && 'pricing' in firstModel && 'created' in firstModel) {
      const windowDaysRaw = Number(process.env.OPENROUTER_NEW_MODEL_WINDOW_DAYS);
      const windowDays = Number.isFinite(windowDaysRaw) && windowDaysRaw > 0 ? Math.min(365, windowDaysRaw) : 30;
      const cutoffSec = Math.floor(Date.now() / 1000) - windowDays * 86400;
      const recent = rawModels
        .filter((m) => m && Number(m.created || 0) >= cutoffSec)
        .sort((a, b) => Number(b.created || 0) - Number(a.created || 0))
        .slice(0, limit);
      for (const m of recent) {
        const id = String(m.id || '').trim();
        const name = String(m.name || id).trim();
        if (!id || !name) continue;
        const pricing = (m.pricing || {}) as Record<string, unknown>;
        const fmt = (v: unknown) => {
          const n = Number(v);
          return Number.isFinite(n) && n > 0 ? `$${(n * 1e6).toFixed(2)}/M` : '$0/M';
        };
        const desc = stripTags(String(m.description || ''));
        const priceNote = `定价 输入 ${fmt(pricing.prompt)} · 输出 ${fmt(pricing.completion)} · 上下文 ${Math.round(
          Number(m.context_length || 0) / 1000
        )}K`;
        const snippet = `${priceNote}${desc ? ` · ${desc}` : ''}`.slice(0, 300);
        const created = Number(m.created || 0);
        const url = `https://openrouter.ai/${id}`;
        items.push({
          title: name,
          url,
          snippet,
          publishedAt: created > 0 ? new Date(created * 1000).toISOString() : new Date().toISOString(),
          canonicalId: `or-model:${id}`,
        });
      }
      // Recognized shape: never fall through to the generic adapter (which would mint bogus "today" entries).
      return items;
    }
  }

  // Adapter D: Generic JSON array / { data | articles }
  const arr = Array.isArray(parsed)
    ? (parsed as Array<Record<string, unknown>>)
    : (((parsed as Record<string, unknown>)?.data ||
        (parsed as Record<string, unknown>)?.articles ||
        []) as Array<Record<string, unknown>>);

  for (const x of arr.slice(0, limit)) {
    if (!x || typeof x !== 'object') continue;
    const title = String(x.title || x.name || x.headline || '').trim();
    if (!title) continue;
    const url = safeResolveUrl(String(x.url || x.link || baseUrl), baseUrl) || baseUrl;
    const snippet = String(x.summary || x.description || x.content || title).replace(/\s+/g, ' ').trim().slice(0, 300);
    const pub =
      parseDateSafe(String(x.publishedAt || x.published_at || x.date || x.created_at || '')) ||
      new Date().toISOString();
    items.push({ title, url, snippet, publishedAt: pub });
  }

  return items;
}

function getMetaContent(html: string, keys: string[]): string {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i'),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, 'i'),
    ];
    for (const re of patterns) {
      const m = html.match(re);
      if (m && m[1].trim()) return decodeHtmlEntities(m[1]).trim();
    }
  }
  return '';
}

function extractJsonLdObjects(html: string): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  const regex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim()) as unknown;
      const collect = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          node.forEach(collect);
          return;
        }
        const obj = node as Record<string, unknown>;
        results.push(obj);
        if (Array.isArray(obj['@graph'])) {
          (obj['@graph'] as unknown[]).forEach(collect);
        }
      };
      collect(parsed);
    } catch {
      // ignore malformed JSON-LD block
    }
  }
  return results;
}

function removeNoiseElements(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template[\s\S]*?<\/template>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

function removeChromeElements(html: string): string {
  return html
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ');
}

function extractPublishedTimeFromHtml(html: string, jsonLd: Array<Record<string, unknown>>): string {
  for (const obj of jsonLd) {
    const candidate = obj.datePublished || obj.dateCreated || obj.dateModified;
    if (typeof candidate === 'string') {
      const parsed = parseDateSafe(candidate);
      if (parsed) return parsed;
    }
  }
  const metaDate = getMetaContent(html, [
    'article:published_time',
    'og:published_time',
    'datePublished',
    'pubdate',
    'publishdate',
    'publish_date',
    'date',
    'DC.date.issued',
    'article:modified_time',
  ]);
  const parsedMeta = parseDateSafe(metaDate);
  if (parsedMeta) return parsedMeta;

  const timeMatch = html.match(/<time[^>]+datetime=["']([^"']+)["'][^>]*>/i);
  if (timeMatch) {
    const parsedTime = parseDateSafe(timeMatch[1]);
    if (parsedTime) return parsedTime;
  }

  const timeText = html.match(/<time[^>]*>([\s\S]*?)<\/time>/i);
  if (timeText) {
    const parsedTimeText = parseDateSafe(stripTags(timeText[1]));
    if (parsedTimeText) return parsedTimeText;
  }

  return new Date().toISOString();
}

function extractMainSnippet(cleanHtml: string, fallbackMetaDesc: string): string {
  const mainMatch =
    cleanHtml.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
    cleanHtml.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ||
    cleanHtml.match(/<div[^>]+role=["']main["'][^>]*>([\s\S]*?)<\/div>/i);

  const region = removeChromeElements(mainMatch ? mainMatch[1] : cleanHtml);
  const paragraphs: string[] = [];
  const pRegex = /<p[^>]*>([\s\S]*?)<\/p>/gi;
  let m: RegExpExecArray | null;
  while ((m = pRegex.exec(region)) !== null && paragraphs.join(' ').length < 340) {
    const txt = stripTags(m[1]);
    if (txt.length >= 25) {
      paragraphs.push(txt);
    }
  }

  if (paragraphs.length > 0) {
    return paragraphs.join(' ').slice(0, 320);
  }
  if (fallbackMetaDesc) {
    return fallbackMetaDesc.slice(0, 320);
  }
  return stripTags(region).slice(0, 300);
}

/**
 * Real HTML parser for blog/news listing pages, changelog pages, and single-article pages.
 * Extracts title, main content snippet, published time, and article links with zero mocking.
 */
export function parseHtmlPage(html: string, baseUrl: string, limit = 8): CrawledItem[] {
  const jsonLd = extractJsonLdObjects(html);
  const cleanHtml = removeNoiseElements(html);
  const pageDate = extractPublishedTimeFromHtml(html, jsonLd);

  const ogTitle = getMetaContent(html, ['og:title', 'twitter:title']);
  const htmlTitleMatch = cleanHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const h1Match = cleanHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const jsonLdHeadline = jsonLd.find((o) => typeof o.headline === 'string' || typeof o.name === 'string');
  const pageTitle = (
    ogTitle ||
    (typeof jsonLdHeadline?.headline === 'string' ? jsonLdHeadline.headline : '') ||
    (h1Match ? stripTags(h1Match[1]) : '') ||
    (htmlTitleMatch ? stripTags(htmlTitleMatch[1]) : '')
  ).trim();
  const metaDesc = getMetaContent(html, ['og:description', 'description', 'twitter:description']);

  const items: CrawledItem[] = [];
  const seenUrls = new Set<string>();
  const baseObj = new URL(baseUrl);
  const basePath = baseObj.pathname.replace(/\/$/, '');

  const pushUnique = (item: CrawledItem) => {
    const key = item.url.replace(/\/$/, '') + '::' + item.title.slice(0, 40);
    if (seenUrls.has(key)) return;
    if (item.title.length < 6) return;
    seenUrls.add(key);
    items.push({
      title: item.title.slice(0, 200),
      url: item.url,
      snippet: (item.snippet || item.title).slice(0, 300),
      publishedAt: item.publishedAt,
    });
  };

  // Strategy 1: JSON-LD ItemList / BlogPosting / NewsArticle list
  for (const obj of jsonLd) {
    const type = String(obj['@type'] || '');
    if (/ItemList/i.test(type) && Array.isArray(obj.itemListElement)) {
      for (const el of obj.itemListElement as Array<Record<string, unknown>>) {
        const entry = (el.item as Record<string, unknown>) || el;
        const t = typeof entry.headline === 'string' ? entry.headline : typeof entry.name === 'string' ? entry.name : '';
        const rawU = typeof entry.url === 'string' ? entry.url : '';
        const u = rawU ? safeResolveUrl(rawU, baseUrl) : null;
        if (t && u && items.length < limit) {
          pushUnique({
            title: decodeHtmlEntities(t).trim(),
            url: u,
            snippet: typeof entry.description === 'string' ? decodeHtmlEntities(entry.description).trim() : t,
            publishedAt: parseDateSafe(typeof entry.datePublished === 'string' ? entry.datePublished : null) || pageDate,
          });
        }
      }
    }
    if (/BlogPosting|NewsArticle|Article/i.test(type) && typeof obj.url === 'string') {
      const u = safeResolveUrl(obj.url, baseUrl);
      const t = typeof obj.headline === 'string' ? obj.headline : typeof obj.name === 'string' ? obj.name : '';
      if (u && t && u.replace(/\/$/, '') !== baseUrl.replace(/\/$/, '') && items.length < limit) {
        pushUnique({
          title: decodeHtmlEntities(t).trim(),
          url: u,
          snippet: typeof obj.description === 'string' ? decodeHtmlEntities(obj.description).trim() : t,
          publishedAt: parseDateSafe(typeof obj.datePublished === 'string' ? obj.datePublished : null) || pageDate,
        });
      }
    }
  }

  // Strategy 2: <article> cards in listing pages
  const bodyNoChrome = removeChromeElements(cleanHtml);
  const articleRegex = /<article[^>]*>([\s\S]*?)<\/article>/gi;
  let artMatch: RegExpExecArray | null;
  const articleMatches: string[] = [];
  while ((artMatch = articleRegex.exec(bodyNoChrome)) !== null) {
    articleMatches.push(artMatch[1]);
  }
  if (articleMatches.length >= 2) {
    for (const block of articleMatches) {
      if (items.length >= limit) break;
      const linkM = block.match(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!linkM) continue;
      const u = safeResolveUrl(linkM[1], baseUrl);
      if (!u) continue;
      const hMatch = block.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i);
      const title = stripTags(hMatch ? hMatch[1] : linkM[2]);
      const pMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
      const snippet = pMatch ? stripTags(pMatch[1]) : stripTags(block).slice(0, 220);
      const tMatch =
        block.match(/<time[^>]+datetime=["']([^"']+)["'][^>]*>/i) ||
        block.match(/<time[^>]*>([\s\S]*?)<\/time>/i);
      const dt = parseDateSafe(tMatch ? stripTags(tMatch[1]) : null) || pageDate;
      if (title.length >= 8) {
        pushUnique({ title, url: u, snippet: snippet || title, publishedAt: dt });
      }
    }
  }

  // Strategy 3: Semantic article links inside <main> or body
  if (items.length < 2) {
    const mainRegion = bodyNoChrome.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1] || bodyNoChrome;
    const anchorRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let aMatch: RegExpExecArray | null;
    while ((aMatch = anchorRegex.exec(mainRegion)) !== null && items.length < limit) {
      const href = aMatch[1];
      const inner = aMatch[2];
      const resolved = safeResolveUrl(href, baseUrl);
      if (!resolved) continue;
      const uObj = new URL(resolved);
      if (uObj.hostname !== baseObj.hostname) continue;
      const pathClean = uObj.pathname.replace(/\/$/, '');
      if (!pathClean || pathClean === basePath) continue;
      if (
        /\/(login|signup|signin|pricing|about|contact|privacy|terms|careers|tag|tags|category|author|page\/\d+)$/i.test(
          pathClean
        )
      ) {
        continue;
      }

      const isUnderBase = basePath.length > 1 && pathClean.startsWith(`${basePath}/`);
      const looksLikeArticle =
        isUnderBase ||
        /\/(blog|news|posts?|articles?|updates?|press|research|insights?|announcements?|media|items?|p)\/[^/]+/i.test(
          pathClean
        );
      if (!looksLikeArticle) continue;

      const heading = inner.match(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i);
      const cleanedTitle = stripTags(heading ? heading[1] : inner).replace(/\s+/g, ' ').trim();
      if (cleanedTitle.length < 10) continue;

      const pInAnchor = inner.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
      const snippet = pInAnchor ? stripTags(pInAnchor[1]) : cleanedTitle;
      const dateInAnchor =
        inner.match(/<time[^>]+datetime=["']([^"']+)["'][^>]*>/i)?.[1] ||
        inner.match(/\b(20\d{2}[-/]\d{1,2}[-/]\d{1,2})\b/)?.[1] ||
        inner.match(/\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+20\d{2})\b/i)?.[1];
      const dt = parseDateSafe(dateInAnchor) || pageDate;

      pushUnique({
        title: cleanedTitle,
        url: resolved,
        snippet: snippet || cleanedTitle,
        publishedAt: dt,
      });
    }
  }

  // Strategy 4: Changelog / Release-notes heading sections (e.g., Gemini API changelog, DeepSeek updates)
  if (items.length === 0 && /changelog|updates?|release-notes/i.test(baseObj.pathname)) {
    const mainRegion = bodyNoChrome.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1] || bodyNoChrome;
    const h2Regex = /<h[23][^>]*>([\s\S]*?)<\/h[23]>([\s\S]*?)(?=<h[23][^>]*>|$)/gi;
    let hMatch: RegExpExecArray | null;
    while ((hMatch = h2Regex.exec(mainRegion)) !== null && items.length < limit) {
      const headingText = stripTags(hMatch[1]);
      const sectionBody = stripTags(hMatch[2]).slice(0, 260);
      if (headingText.length >= 6 && sectionBody.length >= 20) {
        const dt = parseDateSafe(headingText) || pageDate;
        pushUnique({
          title: `${pageTitle ? `${pageTitle.split(/[|—-]/)[0].trim()}: ` : ''}${headingText}`,
          url: baseUrl,
          snippet: sectionBody,
          publishedAt: dt,
        });
      }
    }
  }

  // Strategy 5: Single-page article extraction
  if (items.length === 0 && pageTitle.length >= 4) {
    const snippet = extractMainSnippet(cleanHtml, metaDesc);
    if (snippet.length >= 10) {
      pushUnique({
        title: pageTitle,
        url: baseUrl,
        snippet,
        publishedAt: pageDate,
      });
    }
  }

  return items.slice(0, limit);
}

async function readResponseWithLimit(
  res: Response,
  maxBytes = MAX_RESPONSE_BYTES,
  signal?: AbortSignal
): Promise<{ text: string; bytesRead: number }> {
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    const sliced = buf.byteLength > maxBytes ? buf.subarray(0, maxBytes) : buf;
    return { text: sliced.toString('utf8'), bytesRead: sliced.byteLength };
  }

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }

  let buf = Buffer.concat(chunks, total);
  // Defensive decompression fallback if raw gzip/br bytes were returned undecoded
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      buf = zlib.gunzipSync(buf);
    } catch {
      // keep raw
    }
  }
  return { text: buf.toString('utf8'), bytesRead: buf.byteLength };
}

async function fetchAndReadWithTimeout(
  url: string,
  accept: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = MAX_RESPONSE_BYTES,
  extraHeaders: Record<string, string> = {}
): Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  contentType: string;
  text: string;
  bytesRead: number;
  etag: string;
  lastModified: string;
}> {
  await acquireSlot(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: accept,
        'Accept-Encoding': 'gzip, br',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...extraHeaders,
      },
      signal: controller.signal,
    });
    const { text, bytesRead } = await readResponseWithLimit(res, maxBytes, controller.signal);
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText || '',
      contentType: (res.headers.get('content-type') || '').toLowerCase(),
      text,
      bytesRead,
      etag: res.headers.get('etag') || '',
      lastModified: res.headers.get('last-modified') || '',
    };
  } finally {
    clearTimeout(timer);
    releaseSlot();
  }
}

export async function crawlSource(source: Source): Promise<CrawlResult> {
  const started = Date.now();

  // Extensible plugin hook for social_bridge / internal connectors
  if (source.connectorType === 'social_bridge' || source.connectorType === 'internal') {
    const plugin = connectorPlugins.get(source.connectorType);
    if (plugin) {
      return plugin(source);
    }
    const isRealHttp =
      source.connectorType === 'internal' &&
      /^https?:\/\//i.test(source.url) &&
      !source.url.includes('internal.ctf-demo') &&
      !source.url.includes('internal.enterprise');

    if (!isRealHttp) {
      return {
        items: [],
        status: `plugin_standby (${source.connectorType} 扩展点待接入外部采集器)`,
        mode: 'plugin',
        durationMs: Date.now() - started,
      };
    }
  }

  if (!/^https?:\/\//i.test(source.url)) {
    return {
      items: [],
      status: 'error_invalid_url',
      mode: 'live',
      error: `Invalid URL protocol: ${source.url}`,
      durationMs: Date.now() - started,
    };
  }

  const githubApi = isGithubApiUrl(source.url);
  const cached = responseCache.get(source.url);

  // Serve fresh cached items without hitting the network. Mandatory for the GitHub Releases
  // sources (anonymous quota 60/h shared per IP), and a cheap win wherever ETag is provided.
  if (githubApi && cached && Date.now() - cached.fetchedAt < GITHUB_CACHE_TTL_MS) {
    return cachedCrawlResult(cached, started, 'ok_live_cache_hit');
  }
  if (githubApi && githubBudgetRemaining() <= 0) {
    if (cached) return cachedCrawlResult(cached, started, 'ok_live_cache_hit_budget_guard');
    return {
      items: [],
      status: 'error_rate_budget_exhausted',
      mode: 'live',
      error: `GitHub API hourly budget (${GITHUB_HOURLY_BUDGET}) exhausted and no cached copy available`,
      durationMs: Date.now() - started,
    };
  }

  try {
    const accept = githubApi
      ? 'application/vnd.github+json'
      : source.connectorType === 'rss'
        ? 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/plain;q=0.8, */*;q=0.5'
        : source.connectorType === 'api'
          ? 'application/json, application/xml, text/xml;q=0.8, */*;q=0.5'
          : 'text/html, application/xhtml+xml, application/xml;q=0.9, */*;q=0.8';

    const extraHeaders: Record<string, string> = {};
    if (cached?.etag) extraHeaders['If-None-Match'] = cached.etag;
    if (cached?.lastModified) extraHeaders['If-Modified-Since'] = cached.lastModified;
    if (githubApi) {
      const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
      if (token) extraHeaders['Authorization'] = `Bearer ${token}`;
      extraHeaders['X-GitHub-Api-Version'] = '2022-11-28';
      githubRequestTimestamps.push(Date.now());
    }

    const res = await fetchAndReadWithTimeout(source.url, accept, DEFAULT_TIMEOUT_MS, MAX_RESPONSE_BYTES, extraHeaders);
    const { text, bytesRead } = res;

    // Conditional revalidation: 304 means unchanged -> reuse cached items (GitHub does not bill 304s).
    if (res.status === 304 && cached) {
      cached.fetchedAt = Date.now();
      return cachedCrawlResult(cached, started, 'ok_live_not_modified');
    }

    if (!res.ok) {
      return {
        items: [],
        status: `error_http_${res.status}`,
        mode: 'live',
        error: `HTTP ${res.status} ${res.statusText}`.trim(),
        durationMs: Date.now() - started,
        bytesRead,
      };
    }

    const trimmed = text.replace(/^\uFEFF/, '').trim();
    const ct = res.contentType;

    if (!trimmed) {
      return {
        items: [],
        status: 'error_empty_response',
        mode: 'live',
        error: 'Empty response body',
        durationMs: Date.now() - started,
        bytesRead,
      };
    }

    const finalize = (rawItems: CrawledItem[], status: string, error?: string): CrawlResult => {
      const items = rawItems.length > 0 ? enrichWithDedupeKeys(rawItems) : [];
      if (items.length > 0) {
        if (responseCache.size > 500) responseCache.clear();
        responseCache.set(source.url, {
          etag: res.etag || undefined,
          lastModified: res.lastModified || undefined,
          items,
          status,
          bytesRead: res.bytesRead,
          fetchedAt: Date.now(),
        });
      }
      return {
        items,
        status,
        mode: 'live',
        error,
        durationMs: Date.now() - started,
        bytesRead: res.bytesRead,
      };
    };

    // 1. JSON API payload (AIHOT API, HF Daily Papers, HN Algolia, GitHub Releases, OpenRouter Models, generic)
    if (ct.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const items = parseJsonApiItems(parsed, source.url, 10);
        if (items.length > 0) {
          return finalize(items, `ok_live_json (${items.length})`);
        }
        // Recognized JSON payload without extractable items: degrade honestly instead of
        // scraping the raw JSON text as HTML.
        return finalize([], 'degraded_no_extractable_items', 'JSON payload parsed but no new extractable items');
      } catch {
        // not valid JSON — fall through to XML/HTML parser
      }
    }

    // 2. RSS / Atom XML — content-first detection (accepts text/plain like mistral.ai/news/rss!)
    const isXmlByMime = ct.includes('xml') || ct.includes('rss') || ct.includes('atom');
    const isXmlByContent = looksLikeRssOrAtomContent(trimmed);

    if (isXmlByContent || isXmlByMime || source.connectorType === 'rss') {
      const rssItems = parseRssOrAtom(trimmed, source.url, 10);
      if (rssItems.length > 0) {
        return finalize(rssItems, `ok_live_rss (${rssItems.length})`);
      }
    }

    // 3. Real Generic HTML Web Scraping (zero mock data)
    const webItems = parseHtmlPage(trimmed, source.url, 8);
    if (webItems.length > 0) {
      return finalize(webItems, `ok_live_web (${webItems.length})`);
    }

    return finalize([], 'degraded_no_extractable_items', 'Fetched successfully but no structured articles/content could be extracted');
  } catch (err) {
    const durationMs = Date.now() - started;
    const isAbort = err instanceof Error && (err.name === 'AbortError' || /abort|timeout/i.test(err.message));
    const message = err instanceof Error ? err.message : String(err);
    return {
      items: [],
      status: isAbort ? 'error_timeout' : 'error_network',
      mode: 'live',
      error: isAbort ? `Request timed out after ${DEFAULT_TIMEOUT_MS}ms` : message,
      durationMs,
    };
  }
}
