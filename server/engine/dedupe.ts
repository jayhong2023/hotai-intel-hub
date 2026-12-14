import crypto from 'node:crypto';

/**
 * Three-key dedupe primitives shared by crawler, pipeline and DB migrations.
 *
 *  - url_canon    : canonicalized URL (scheme/host lowercased, www stripped, tracking params dropped,
 *                   fragment dropped, trailing slash dropped, arXiv version suffix stripped)
 *  - canonical_id : strong identity extracted when possible (arxiv / doi / gh release tag / aihot / openrouter model),
 *                   falling back to `url:<url_canon>`
 *  - title_hash   : 16-char sha1 of the NFKC-normalized title with a language prefix (zh/en)
 */

export function sha1Hex(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex');
}

const TRACKING_PARAM_RE =
  /^(utm_.*|spm|scm|from|source|ref|ref_src|fbclid|gclid|yclid|mc_cid|mc_eid|_hsenc|_hsmi|share_token|share_source|igshid|s_cid)$/i;

const ARXIV_PATH_RE = /^\/(abs|pdf)\/((?:[a-z-]+(?:\.[a-z]{2})?\/)?\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?$/i;

export function canonicalizeUrl(raw: string): string {
  const original = (raw || '').trim();
  if (!original) return '';
  try {
    const u = new URL(original);
    // Unify http/https (dedupe key only — never used for fetching) and normalize host casing / www.
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      u.protocol = 'https:';
      u.port = '';
      u.username = '';
      u.password = '';
      u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    }
    u.hash = '';

    let pathname = u.pathname || '/';
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
    pathname = pathname.replace(/\/index\.html?$/i, '/');
    const arxiv = pathname.match(ARXIV_PATH_RE);
    if (arxiv) {
      pathname = `/${arxiv[1].toLowerCase()}/${arxiv[2]}`;
    }
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
    if (!pathname) pathname = '/';
    u.pathname = pathname;

    const params = new URLSearchParams(u.search);
    for (const key of [...params.keys()]) {
      if (TRACKING_PARAM_RE.test(key)) params.delete(key);
    }
    const sorted = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
    u.search = sorted.length > 0 ? `?${new URLSearchParams(sorted).toString()}` : '';

    return u.toString();
  } catch {
    return original;
  }
}

export function isCjkText(text: string): boolean {
  return /[\u3400-\u4dbf\u4e00-\u9fff]/.test(text);
}

export function normalizeTitle(title: string): string {
  return (title || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeTitleHash(title: string): string {
  const normalized = normalizeTitle(title);
  const lang = isCjkText(normalized) ? 'zh' : 'en';
  return sha1Hex(`${lang}:${normalized}`).slice(0, 16);
}

/**
 * Extract a strong canonical id from a URL / RSS guid / explicit adapter hint.
 * Returns null when no strong identity can be extracted (caller falls back to `url:<url_canon>`).
 */
export function extractCanonicalId(input: { url?: string; guid?: string; explicit?: string | null }): string | null {
  const explicit = (input.explicit || '').trim();
  if (explicit) return explicit;

  for (const raw of [input.url, input.guid]) {
    if (!raw) continue;
    try {
      const u = new URL(raw.trim());
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      const pathname = decodeURIComponent(u.pathname);

      // arXiv: /abs/2612.12345v2 or /pdf/2612.12345v2.pdf
      const arxiv = pathname.match(ARXIV_PATH_RE);
      if (arxiv && (host === 'arxiv.org' || host.endsWith('.arxiv.org'))) {
        return `arxiv:${arxiv[2]}`;
      }

      // DOI
      if (host === 'doi.org' || host.endsWith('.doi.org')) {
        const doi = pathname.replace(/^\//, '').trim();
        if (doi) return `doi:${doi.toLowerCase()}`;
      }
      const doiPath = pathname.match(/^\/doi\/(10\.[^/]+\/.+)$/i);
      if (doiPath) return `doi:${doiPath[1].toLowerCase()}`;

      // GitHub release tag page
      if (host === 'github.com') {
        const rel = pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/tag\/(.+?)\/?$/i);
        if (rel) return `gh:${rel[1].toLowerCase()}/${rel[2].toLowerCase()}@${rel[3]}`;
      }
      // GitHub API release payload url (https://api.github.com/repos/<o>/<r>/releases/<id>) — tag unknown here,
      // adapters always pass html_url instead, so this is only a safety net.
      if (host === 'api.github.com') {
        const apiRel = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/releases\/(\d+)$/i);
        if (apiRel) return `gh-api:${apiRel[1].toLowerCase()}/${apiRel[2].toLowerCase()}#${apiRel[3]}`;
      }
    } catch {
      // not a parseable URL — try next candidate
    }
  }
  return null;
}

export interface CanonicalizableItem {
  url: string;
  title: string;
  guid?: string;
  canonicalId?: string;
}

export function resolveUrlCanon(item: CanonicalizableItem): string {
  return item.url && item.url.trim() ? canonicalizeUrl(item.url) : '';
}

export function resolveCanonicalId(item: CanonicalizableItem): string {
  const urlCanon = resolveUrlCanon(item);
  const extracted = extractCanonicalId({ url: item.url, guid: item.guid, explicit: item.canonicalId });
  return extracted || `url:${urlCanon}`;
}

export function resolveTitleHash(item: Pick<CanonicalizableItem, 'title'>): string {
  return computeTitleHash(item.title);
}

/** Attach the three dedupe keys to every crawled item (idempotent). */
export function enrichWithDedupeKeys<T extends CanonicalizableItem>(items: T[]): Array<T & { urlCanon: string; titleHash: string; canonicalId: string }> {
  return items.map((item) => ({
    ...item,
    urlCanon: resolveUrlCanon(item),
    titleHash: resolveTitleHash(item),
    canonicalId: resolveCanonicalId(item),
  }));
}
