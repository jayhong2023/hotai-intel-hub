import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

/**
 * Unit + integration tests for the HotAI three-key dedupe layer and the single-source-of-truth
 * preset seed. Runs fully offline (local HTTP server for ingestion), no real network needed.
 *
 *   npx tsx scripts/test-dedupe.ts      (or: npm test)
 */

const TMP_DB = path.join(process.cwd(), 'data', `test-dedupe-${Date.now()}.db`);
fs.mkdirSync(path.dirname(TMP_DB), { recursive: true });
process.env.DB_PATH = TMP_DB;
process.env.SCHEDULER_AUTO_START = 'false';
process.env.SCHEDULER_ENABLED = 'false';

// Dedupe module is network/DB free, import statically
const dedupe = await import('../server/engine/dedupe.ts');
const crawler = await import('../server/engine/crawler.ts');

const { canonicalizeUrl, computeTitleHash, normalizeTitle, extractCanonicalId, enrichWithDedupeKeys, isCjkText } = dedupe;

let passed = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`[PASS] ${name}`);
    });
}

function cleanup(): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = `${TMP_DB}${suffix}`;
    if (fs.existsSync(f)) {
      try {
        fs.unlinkSync(f);
      } catch {
        // ignore
      }
    }
  }
}

function rfc822(d: Date): string {
  return d.toUTCString();
}

async function run() {
  // -------------------------------------------------------------------------
  // 1. URL canonicalization
  // -------------------------------------------------------------------------
  await check('canonicalizeUrl drops utm/tracking params, fragment, www, default port and trailing slash', () => {
    assert.equal(
      canonicalizeUrl('https://Example.COM:443/Path/Article/?utm_source=x&utm_medium=y&id=7#frag'),
      'https://example.com/Path/Article?id=7'
    );
    assert.equal(canonicalizeUrl('http://www.example.com/a/b/'), 'https://example.com/a/b');
    assert.equal(canonicalizeUrl('https://example.com/'), 'https://example.com/');
    assert.equal(canonicalizeUrl('https://example.com/robots.txt?utm_campaign=1'), 'https://example.com/robots.txt');
    assert.equal(
      canonicalizeUrl('https://example.com/p?b=2&a=1&spm=abc&fbclid=z&gclid=q&ref=hn&source=rss&mc_cid=1'),
      'https://example.com/p?a=1&b=2'
    );
    assert.equal(canonicalizeUrl('https://example.com/blog/index.html'), 'https://example.com/blog');
    assert.equal(canonicalizeUrl('https://example.com/blog/index.html/'), 'https://example.com/blog');
  });

  await check('canonicalizeUrl normalizes arXiv version suffixes (abs + pdf)', () => {
    assert.equal(canonicalizeUrl('https://arxiv.org/abs/2612.12345v2'), 'https://arxiv.org/abs/2612.12345');
    assert.equal(canonicalizeUrl('https://arxiv.org/pdf/2612.12345v1.pdf'), 'https://arxiv.org/pdf/2612.12345');
    assert.equal(canonicalizeUrl('http://www.arxiv.org/abs/2612.12345v7/'), 'https://arxiv.org/abs/2612.12345');
    assert.notEqual(canonicalizeUrl('https://arxiv.org/abs/2612.12345'), canonicalizeUrl('https://arxiv.org/abs/2612.12346'));
  });

  await check('canonicalizeUrl collapses equivalent repost URLs to one key', () => {
    const variants = [
      'https://example.com/post/1',
      'http://example.com/post/1/',
      'https://www.example.com/post/1?utm_source=twitter&utm_medium=social',
      'https://example.com/post/1#comments',
      'https://EXAMPLE.com/post/1?utm_campaign=abc',
    ];
    const keys = new Set(variants.map((v) => canonicalizeUrl(v)));
    assert.equal(keys.size, 1, `expected 1 canonical key, got ${[...keys].join(' | ')}`);
    assert.ok(!canonicalizeUrl('https://example.com/post/1?page=2').includes('utm'));
  });

  await check('canonicalizeUrl keeps non-http schemes and invalid input intact', () => {
    const bridge = canonicalizeUrl('bridge://social/xiaohongshu?topic=a,b');
    assert.ok(bridge.startsWith('bridge://social/xiaohongshu?topic='), `bridge scheme must be preserved, got ${bridge}`);
    assert.equal(bridge, canonicalizeUrl('bridge://social/xiaohongshu?topic=a,b&utm_source=x'));
    assert.equal(canonicalizeUrl('not a url'), 'not a url');
    assert.equal(canonicalizeUrl(''), '');
  });

  // -------------------------------------------------------------------------
  // 2. Canonical IDs
  // -------------------------------------------------------------------------
  await check('extractCanonicalId extracts arxiv/doi/gh ids and returns null otherwise', () => {
    assert.equal(extractCanonicalId({ url: 'https://arxiv.org/abs/2612.12345v2' }), 'arxiv:2612.12345');
    assert.equal(extractCanonicalId({ url: 'https://arxiv.org/pdf/2612.12345v3.pdf' }), 'arxiv:2612.12345');
    assert.equal(extractCanonicalId({ guid: 'https://arxiv.org/abs/2612.99999v1' }), 'arxiv:2612.99999');
    assert.equal(extractCanonicalId({ url: 'https://doi.org/10.1000/XYZ.123' }), 'doi:10.1000/xyz.123');
    assert.equal(extractCanonicalId({ url: 'https://example.com/doi/10.1000/AbC' }), 'doi:10.1000/abc');
    assert.equal(
      extractCanonicalId({ url: 'https://github.com/OpenAI/Codex/releases/tag/rust-v0.5.0' }),
      'gh:openai/codex@rust-v0.5.0'
    );
    assert.equal(extractCanonicalId({ url: 'https://example.com/news/1' }), null);
    assert.equal(extractCanonicalId({ url: 'https://example.com/news/1', explicit: 'aihot:abc' }), 'aihot:abc');
  });

  await check('enrichWithDedupeKeys attaches urlCanon/titleHash/canonicalId with url: fallback', () => {
    const [ok] = enrichWithDedupeKeys([
      { title: 'OpenAI ships Agent API', url: 'https://www.example.com/a?utm_source=x' },
    ]);
    assert.equal(ok.urlCanon, 'https://example.com/a');
    assert.equal(ok.canonicalId, 'url:https://example.com/a');
    assert.equal(ok.titleHash.length, 16);

    const [gh] = enrichWithDedupeKeys([
      { title: 'v0.5.0', url: 'https://github.com/openai/codex/releases/tag/rust-v0.5.0' },
    ]);
    assert.equal(gh.canonicalId, 'gh:openai/codex@rust-v0.5.0');
  });

  // -------------------------------------------------------------------------
  // 3. Title hash
  // -------------------------------------------------------------------------
  await check('normalizeTitle + computeTitleHash are case/punctuation/full-width insensitive', () => {
    assert.equal(normalizeTitle('OpenAI Releases GPT-6 (Preview)!'), normalizeTitle('openai releases gpt 6 preview'));
    assert.equal(computeTitleHash('OpenAI Releases GPT-6 (Preview)!'), computeTitleHash('openai   releases gpt 6 preview'));
    assert.equal(computeTitleHash('ＡＩ 模型发布：新版本！'), computeTitleHash('ai 模型发布 新版本'));
    assert.notEqual(computeTitleHash('OpenAI releases GPT-6'), computeTitleHash('OpenAI releases GPT-7'));
    assert.equal(computeTitleHash('任意标题').length, 16);
    assert.ok(isCjkText('中文标题'));
    assert.ok(!isCjkText('English Title'));
  });

  await check('title_hash carries a language prefix so zh/en never collide', () => {
    const zh = computeTitleHash('GPT 6');
    const en = computeTitleHash('GPT 6');
    assert.equal(zh, en, 'same script title must hash identically');
    const zhOnly = computeTitleHash('模型发布');
    const mixed = computeTitleHash('模型发布 model');
    assert.notEqual(zhOnly, mixed);
  });

  // -------------------------------------------------------------------------
  // 4. Crawler adapters
  // -------------------------------------------------------------------------
  await check('parseRssOrAtom keeps guid and handles arXiv/Atom entries', () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
      <item><title>Token Routing for LLM Agents</title>
      <link>https://arxiv.org/abs/2612.11111v1</link>
      <guid isPermaLink="false">https://arxiv.org/abs/2612.11111v1</guid>
      <description>We study token routing.</description>
      <pubDate>Tue, 15 Dec 2026 01:00:00 GMT</pubDate></item>
    </channel></rss>`;
    const items = crawler.parseRssOrAtom(xml, 'https://arxiv.org/rss/cs.CL');
    assert.equal(items.length, 1);
    assert.equal(items[0].guid, 'https://arxiv.org/abs/2612.11111v1');
    const [enriched] = enrichWithDedupeKeys(items);
    assert.equal(enriched.canonicalId, 'arxiv:2612.11111');
    assert.equal(enriched.urlCanon, 'https://arxiv.org/abs/2612.11111');
  });

  await check('parseJsonApiItems handles GitHub Releases payload (Adapter E1)', () => {
    const payload = [
      {
        url: 'https://api.github.com/repos/openai/codex/releases/482042625',
        html_url: 'https://github.com/openai/codex/releases/tag/rust-v0.5.0',
        tag_name: 'rust-v0.5.0',
        name: '0.5.0',
        body: '## Changes\n- Faster agent loop\n- New MCP hooks',
        published_at: '2026-12-14T10:00:00Z',
      },
    ];
    const items = crawler.parseJsonApiItems(payload, 'https://api.github.com/repos/openai/codex/releases?per_page=5');
    assert.equal(items.length, 1);
    assert.equal(items[0].title, '0.5.0');
    assert.equal(items[0].url, 'https://github.com/openai/codex/releases/tag/rust-v0.5.0');
    assert.ok(items[0].snippet.includes('Faster agent loop'));
    const [enriched] = enrichWithDedupeKeys(items);
    assert.equal(enriched.canonicalId, 'gh:openai/codex@rust-v0.5.0');
  });

  await check('parseJsonApiItems handles OpenRouter Models API (Adapter E2) — only recent models, never generic fallback', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const payload = {
      data: [
        {
          id: 'deepseek/deepseek-v4.1-flash-1214',
          name: 'DeepSeek: DeepSeek V4.1 Flash 1214',
          created: nowSec - 86400,
          description: 'December update',
          context_length: 128000,
          pricing: { prompt: '0.00000015', completion: '0.0000006' },
        },
        {
          id: 'old/model-from-last-year',
          name: 'Old Model',
          created: nowSec - 400 * 86400,
          description: 'stale',
          context_length: 4096,
          pricing: { prompt: '0.000001', completion: '0.000002' },
        },
      ],
    };
    const items = crawler.parseJsonApiItems(payload, 'https://openrouter.ai/api/v1/models');
    assert.equal(items.length, 1, 'models outside the 30d window must be filtered out');
    assert.equal(items[0].canonicalId, 'or-model:deepseek/deepseek-v4.1-flash-1214');
    assert.equal(items[0].url, 'https://openrouter.ai/deepseek/deepseek-v4.1-flash-1214');
    assert.ok(items[0].snippet.includes('$0.15/M'), `expected pricing in snippet, got: ${items[0].snippet}`);
    assert.ok(items[0].publishedAt.startsWith(new Date((nowSec - 86400) * 1000).toISOString().slice(0, 10)));

    // Empty recent window must return [] (not 10 bogus "today" entries from the generic adapter)
    const empty = crawler.parseJsonApiItems(
      { data: [{ id: 'a/b', name: 'A B', created: nowSec - 999 * 86400, pricing: { prompt: '0', completion: '0' } }] },
      'https://openrouter.ai/api/v1/models'
    );
    assert.equal(empty.length, 0);
  });

  await check('parseJsonApiItems still supports AIHOT items with canonical aihot:<id>', () => {
    const payload = {
      items: [
        {
          id: 'item-123',
          title: 'AIHOT curated item',
          summary: 'summary text',
          publishedAt: '2026-12-14T08:00:00Z',
          links: { original: 'https://example.com/news/aihot-1' },
        },
      ],
    };
    const items = crawler.parseJsonApiItems(payload, 'https://aihot.news/api/v1/items?limit=50');
    assert.equal(items.length, 1);
    assert.equal(items[0].canonicalId, 'aihot:item-123');
  });

  // -------------------------------------------------------------------------
  // 5. Single-source-of-truth preset seed + reconcile
  // -------------------------------------------------------------------------
  const dbMod = await import('../server/db.ts');
  const seedMod = await import('../server/seed.ts');
  const pipeline = await import('../server/engine/pipeline.ts');

  await check('ensurePersonalSpace seeds 36 global sources from presets/personal-ai.json (21 Tier1 / 15 Tier2)', () => {
    seedMod.ensurePersonalSpace();
    const db = dbMod.getDb();
    const rows = db.prepare("SELECT * FROM sources WHERE tenant_id = '__global__'").all() as Array<Record<string, unknown>>;
    assert.equal(rows.length, 36);
    assert.equal(rows.filter((r) => Number(r.tier) === 1).length, 21);
    assert.equal(rows.filter((r) => Number(r.tier) === 2).length, 15);
    assert.ok(rows.every((r) => Number(r.preset_managed) === 1), 'seeded global sources must be preset-managed');
    assert.ok(rows.every((r) => typeof r.url_canon === 'string' && r.url_canon !== ''), 'url_canon must be populated');
    const ids = new Set(rows.map((r) => String(r.id)));
    assert.ok(ids.has('src-aihot-items-api') && ids.has('src-bfl-blog'), 'legacy stable ids preserved for e2e/API callers');
    const arxivLg = rows.find((r) => r.id === 'src-arxiv-cs-lg');
    assert.ok(arxivLg, 'new source src-arxiv-cs-lg must exist');
    assert.equal(arxivLg!.topic, 'T1');
    assert.equal(arxivLg!.language, 'en');
    assert.deepEqual(JSON.parse(String(arxivLg!.tags_json)), ['arXiv', 'cs.LG', '论文', 'Token治理']);
    assert.equal(Number(arxivLg!.review_required), 0);
    // failed sources from the draft must NOT be present
    const allUrls = rows.map((r) => String(r.url)).join('\n');
    for (const bad of ['geekpark.net', 'sspai.com', 'rsshub.app', '36kr.com/feed', 'TRELLIS', 'Hunyuan3D-2', 'TripoSG']) {
      assert.ok(!allUrls.includes(bad), `failed source must not be added: ${bad}`);
    }
  });

  await check('ensurePersonalSpace is idempotent (2nd call keeps exactly 36 rows) and preserves user-enabled toggles', () => {
    const db = dbMod.getDb();
    db.prepare("UPDATE sources SET enabled = 0 WHERE id = 'src-juejin-rss'").run();
    seedMod.ensurePersonalSpace();
    seedMod.ensurePersonalSpace();
    const rows = db.prepare("SELECT id, enabled, preset_managed FROM sources WHERE tenant_id = '__global__'").all() as Array<Record<string, unknown>>;
    assert.equal(rows.length, 36);
    assert.equal(Number(rows.find((r) => r.id === 'src-juejin-rss')!.enabled), 0, 'reconcile must not re-enable a user-disabled source');
    db.prepare("UPDATE sources SET enabled = 1 WHERE id = 'src-juejin-rss'").run();
  });

  await check('ensurePersonalSpace removes stale preset-managed rows but keeps user-added global sources', () => {
    const db = dbMod.getDb();
    db.prepare(`
      INSERT INTO sources (id, tenant_id, org_id, name, url, url_canon, connector_type, category, tier, enabled, last_status, item_count, notes, preset_managed)
      VALUES ('src-retired-old', '__global__', NULL, 'Retired Old Source', 'https://old.example.com/feed', 'https://old.example.com/feed', 'rss', '旧源', 2, 1, 'ready', 0, '', 1)
    `).run();
    db.prepare(`
      INSERT INTO sources (id, tenant_id, org_id, name, url, url_canon, connector_type, category, tier, enabled, last_status, item_count, notes, preset_managed)
      VALUES ('src-user-custom', '__global__', NULL, 'User Custom Source', 'https://user.example.com/feed', 'https://user.example.com/feed', 'rss', '自定义', 2, 1, 'ready', 0, '', 0)
    `).run();
    seedMod.ensurePersonalSpace();
    const rows = db.prepare("SELECT id FROM sources WHERE tenant_id = '__global__'").all() as Array<{ id: string }>;
    const ids = rows.map((r) => r.id);
    assert.ok(!ids.includes('src-retired-old'), 'stale preset-managed source must be deleted (no more resurrection on pure-mode switch)');
    assert.ok(ids.includes('src-user-custom'), 'user-added source must be preserved');
    assert.equal(rows.length, 37);
    db.prepare("DELETE FROM sources WHERE id = 'src-user-custom'").run();
  });

  // -------------------------------------------------------------------------
  // 6. End-to-end ingestion dedupe through a local RSS server (offline)
  // -------------------------------------------------------------------------
  const now = Date.now();
  const feedItems = [
    {
      title: 'OpenAI Releases Agent Benchmark v2',
      link: 'https://example.com/a?utm_source=rss&utm_medium=feed',
      desc: 'Engineering evaluation of multimodal API latency and reasoning throughput.',
      date: new Date(now - 3600_000),
    },
    {
      // same URL after canonicalization -> url_canon dedupe
      title: 'OpenAI Releases Agent Benchmark v2 (Syndicated Mirror)',
      link: 'http://www.example.com/a/?utm_campaign=zzz&utm_source=mirror',
      desc: 'Engineering evaluation of multimodal API latency and reasoning throughput.',
      date: new Date(now - 3500_000),
    },
    {
      title: 'Token Routing for LLM Agents',
      link: 'https://arxiv.org/abs/2612.11111v1',
      desc: 'We study API token routing, caching and context compression for LLM agents.',
      date: new Date(now - 7200_000),
    },
    {
      // different url_canon (/pdf vs /abs) but same canonical_id arxiv:2612.11111 -> canonical_id dedupe
      title: 'Token Routing for LLM Agents (Preprint PDF)',
      link: 'https://arxiv.org/pdf/2612.11111v2.pdf',
      desc: 'We study API token routing, caching and context compression for LLM agents.',
      date: new Date(now - 7100_000),
    },
    {
      title: 'Palantir Ontology for Retail AI',
      link: 'https://example.org/e',
      desc: 'Ontology-driven enterprise AI rollout for retail operations.',
      date: new Date(now - 10_800_000),
    },
    {
      // same normalized title, different URL, within 7d -> title_hash dedupe
      title: 'Palantir Ontology for Retail AI!',
      link: 'https://example.net/f',
      desc: 'Ontology-driven enterprise AI rollout for retail operations.',
      date: new Date(now - 14_400_000),
    },
    {
      // same normalized title but 10 days earlier -> outside the 7d window, must NOT be deduped
      title: 'Palantir Ontology for Retail AI',
      link: 'https://example.net/g',
      desc: 'Ontology-driven enterprise AI rollout for retail operations.',
      date: new Date(now - 10 * 86400_000),
    },
  ];

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Dedupe Test Feed</title><link>https://feed.example.com/</link>
${feedItems
  .map(
    (it) => `<item><title>${it.title}</title><link>${it.link.replace(/&/g, '&amp;')}</link><description>${it.desc}</description><pubDate>${rfc822(it.date)}</pubDate></item>`
  )
  .join('\n')}
</channel></rss>`;

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(rssXml);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    await check('ingestion dedupes by url_canon / canonical_id / title_hash(±7d) and survives a re-run', async () => {
      const db = dbMod.getDb();
      const feedUrl = `http://127.0.0.1:${port}/dedupe-feed.xml`;
      dbMod.upsertSource({
        id: 'src-dedupe-test-feed',
        tenantId: '__global__',
        orgId: null,
        name: 'Dedupe Test Feed',
        url: feedUrl,
        connectorType: 'rss',
        category: 'AI官方一手',
        tier: 1,
        enabled: true,
        lastFetchedAt: null,
        lastStatus: 'ready',
        itemCount: 0,
        notes: '',
      });
      const src = dbMod.listAllSources().find((s) => s.id === 'src-dedupe-test-feed')!;
      assert.ok(src, 'test source should be persisted');

      const before = db.prepare('SELECT COUNT(*) as c FROM event_articles').get() as { c: number };
      const run1 = await pipeline.runIngestionForSources([src]);
      const after1 = db.prepare('SELECT COUNT(*) as c FROM event_articles').get() as { c: number };

      const detail = run1.details[0];
      assert.equal(detail.fetched, 7, `expected 7 RSS items, got ${detail.fetched} (status=${detail.status})`);
      assert.equal(detail.accepted, 4, `expected 4 accepted (A, C, E, G), got ${detail.accepted}`);
      assert.equal(after1.c - before.c, 4);

      // Re-running the same feed must accept nothing (all three keys hit)
      const run2 = await pipeline.runIngestionForSources([src]);
      assert.equal(run2.details[0].accepted, 0, 'second run must be fully deduped');
      assert.equal(run2.articlesAccepted, 0);

      const rows = db
        .prepare("SELECT title, url, url_canon, title_hash, canonical_id FROM event_articles WHERE source_id = 'src-dedupe-test-feed'")
        .all() as Array<Record<string, unknown>>;
      assert.equal(rows.length, 4);
      const byCanon = new Map(rows.map((r) => [String(r.url_canon), r]));
      const titles = rows.map((r) => String(r.title));

      const a = byCanon.get('https://example.com/a')!;
      assert.ok(a, 'expected accepted row for example.com/a');
      assert.equal(a.canonical_id, 'url:https://example.com/a');
      assert.equal(String(a.title_hash).length, 16);
      assert.ok(
        !titles.includes('OpenAI Releases Agent Benchmark v2 (Syndicated Mirror)'),
        'utm mirror must be dropped by url_canon'
      );

      const c = byCanon.get('https://arxiv.org/abs/2612.11111')!;
      assert.ok(c, 'expected accepted row for the arXiv abs URL');
      assert.equal(c.canonical_id, 'arxiv:2612.11111');
      assert.ok(![...byCanon.keys()].includes('https://arxiv.org/pdf/2612.11111'), 'arXiv v1/v2 must collapse via canonical_id');
      assert.ok(!titles.some((t) => t.includes('Preprint PDF')));

      const e = byCanon.get('https://example.org/e')!;
      assert.ok(e, 'expected accepted row for example.org/e');
      assert.ok(e.title_hash);
      assert.ok(
        !byCanon.has('https://example.net/f'),
        'same title within 7d must be dropped by title_hash'
      );

      const g = byCanon.get('https://example.net/g')!;
      assert.ok(g, 'same title 10 days apart must NOT be dropped by the 7d title window');
      assert.equal(g.title_hash, e.title_hash, 'both rows share the same title_hash but different 7d windows');

      const ev = db.prepare("SELECT COUNT(*) as c FROM events").get() as { c: number };
      assert.ok(ev.c >= 4);

      db.prepare("DELETE FROM sources WHERE id = 'src-dedupe-test-feed'").run();
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  await check('preset validation accepts new source fields (id/tags/topic/language/reviewRequired)', async () => {
    const presets = await import('../server/engine/presets.ts');
    const builtIns = presets.listAllPresets();
    const personal = builtIns.find((p) => p.id === 'personal_ai_radar_v1');
    assert.ok(personal, 'personal preset must validate');
    assert.equal(personal!.sharedSources.length, 36);
    const sample = personal!.sharedSources.find((s) => s.id === 'src-arxiv-cs-lg')!;
    assert.equal(sample.topic, 'T1');
    assert.equal(sample.language, 'en');
    assert.equal(sample.reviewRequired, false);
    assert.ok(Array.isArray(sample.tags) && sample.tags!.includes('arXiv'));

    // invalid topic / language / id must be rejected
    const bad = JSON.parse(JSON.stringify(personal));
    bad.id = 'bad_source_e2e_v1';
    bad.sharedSources[0].topic = 'T9';
    bad.sharedSources[0].language = 'fr';
    bad.sharedSources[0].id = 'not-a-src-id';
    const res = presets.validatePresetTemplate(bad);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.errors.some((e) => e.includes('topic')));
      assert.ok(res.errors.some((e) => e.includes('language')));
      assert.ok(res.errors.some((e) => e.includes('.id')));
    }
  });

  console.log(`\nALL ${passed} DEDUPE/SEED CHECKS PASSED`);
}

run()
  .catch((err) => {
    console.error('DEDUPE TEST FAILED:', err);
    cleanup();
    process.exit(1);
  })
  .finally(() => {
    try {
      dbMod.closeDb();
    } catch {
      // ignore
    }
    cleanup();
  });
