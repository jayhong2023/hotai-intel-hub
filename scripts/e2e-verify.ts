import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EnvValidationError, validateEnvEntry } from '../server/env.ts';
import { crawlSource } from '../server/engine/crawler.ts';
import { dualScoreItem, DEFAULT_TIER_THRESHOLDS } from '../server/engine/pipeline.ts';
import { shouldRunDailyPush } from '../server/engine/scheduler.ts';
import { computeFeishuSignature } from '../server/integrations/pusher.ts';
import type { SchedulerConfig, Source } from '../server/types.ts';

const PORT = 3399;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(process.cwd(), 'data', `e2e-verify-${Date.now()}.db`);

async function waitForServer(timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Server did not become healthy within ${timeoutMs}ms`);
}

async function req<T>(endpoint: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE}${endpoint}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, data: data as T };
}

function makeTempSource(partial: Partial<Source> & { url: string; connectorType: Source['connectorType']; name: string }): Source {
  return {
    id: `test-${crypto.randomUUID().slice(0, 6)}`,
    tenantId: '__global__',
    orgId: null,
    category: 'E2E',
    tier: 1,
    enabled: true,
    lastFetchedAt: null,
    lastStatus: 'ready',
    itemCount: 0,
    notes: '',
    ...partial,
  };
}

function cleanupTempDb(): void {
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

async function run() {
  console.log('=== HotAI Intel Hub E2E Automated Verification ===');
  console.log(`Isolated DB: ${TMP_DB}`);

  const serverProc = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_PATH: TMP_DB,
      NODE_ENV: 'production',
      SCHEDULER_AUTO_START: 'true',
      PUBLIC_WEB_URL: BASE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrLog = '';
  serverProc.stderr?.on('data', (d) => {
    stderrLog += String(d);
  });

  try {
    await waitForServer();

    // ---------------------------------------------------------
    // 1. Homepage & Health Check & 20 Verified AI Sources Check
    // ---------------------------------------------------------
    const homeRes = await fetch(`${BASE}/`);
    assert.equal(homeRes.status, 200, 'Homepage should return 200');
    const homeHtml = await homeRes.text();
    assert.ok(homeHtml.includes('<div id="root">'), 'Homepage should serve built React app');

    const health = await req<{ ok: boolean; schedulerRunning: boolean; beijingNow: string }>('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.schedulerRunning, true);
    console.log(`[PASS] 1. Health & Homepage OK (schedulerRunning=true, beijingNow=${health.data.beijingNow})`);

    const personalSourcesRes = await req<{ sources: Source[] }>('/api/orgs/org-personal-main/sources');
    assert.equal(personalSourcesRes.status, 200);
    const tier1Count = personalSourcesRes.data.sources.filter((s) => s.tier === 1).length;
    const tier2Count = personalSourcesRes.data.sources.filter((s) => s.tier === 2).length;
    assert.equal(personalSourcesRes.data.sources.length, 36, 'Personal space should seed 36 sources (20 existing + 16 new)');
    assert.equal(tier1Count, 21, 'Should have 21 Tier 1 sources (10 official + 4 arXiv + 7 GitHub Releases)');
    assert.equal(tier2Count, 15, 'Should have 15 Tier 2 sources (10 original + smol.ai/Palantir/ProductHunt/掘金/OpenRouter Models)');
    assert.ok(
      !personalSourcesRes.data.sources.some((s) => s.url.includes('36kr.com/feed')),
      'Dead source 36kr.com/feed must be removed'
    );
    // Measured-failed sources from the draft must never be added
    const allSourceUrls = personalSourcesRes.data.sources.map((s) => s.url).join('\n');
    for (const banned of ['geekpark.net', 'sspai.com', 'rsshub.app', 'TRELLIS', 'Hunyuan3D-2', 'TripoSG']) {
      assert.ok(!allSourceUrls.includes(banned), `Measured-failed source must not be seeded: ${banned}`);
    }
    // New source metadata fields (id/topic/tags/language/urlCanon/reviewRequired) must round-trip from the preset
    const arxivLg = personalSourcesRes.data.sources.find((s) => s.id === 'src-arxiv-cs-lg');
    assert.ok(arxivLg, 'New source src-arxiv-cs-lg must exist');
    assert.equal(arxivLg!.topic, 'T1');
    assert.equal(arxivLg!.language, 'en');
    assert.equal(arxivLg!.reviewRequired, false);
    assert.ok(Array.isArray(arxivLg!.tags) && arxivLg!.tags!.includes('arXiv'));
    assert.equal(arxivLg!.urlCanon, 'https://rss.arxiv.org/rss/cs.LG');
    const ghCodex = personalSourcesRes.data.sources.find((s) => s.id === 'src-gh-codex-releases');
    assert.ok(ghCodex, 'GitHub Releases source src-gh-codex-releases must exist');
    assert.equal(ghCodex!.connectorType, 'api');
    assert.equal(ghCodex!.tier, 1);
    const openrouterModels = personalSourcesRes.data.sources.find((s) => s.id === 'src-openrouter-models-api');
    assert.ok(openrouterModels, 'OpenRouter Models API source must exist');
    assert.equal(openrouterModels!.tier, 2);
    console.log(
      `[PASS] 2. Default 36 Sources Loaded (Tier1=${tier1Count}, Tier2=${tier2Count}, dead/banned sources absent, new metadata fields present)`
    );

    // ---------------------------------------------------------
    // 2. Pure Personal Mode Toggle, Persistence & Demo Recovery
    // ---------------------------------------------------------
    const pureRes = await req<{ ok: boolean; workspaceMode: { personalPureMode: boolean; hasDemoTenant: boolean } }>(
      '/api/workspace/personal-pure',
      { method: 'POST' }
    );
    assert.equal(pureRes.status, 200);
    assert.equal(pureRes.data.workspaceMode.personalPureMode, true);
    assert.equal(pureRes.data.workspaceMode.hasDemoTenant, false);

    // Re-seeding on pure-mode switch must not resurrect retired sources or duplicate preset sources
    const pureSourcesRes = await req<{ sources: Source[] }>('/api/orgs/org-personal-main/sources');
    assert.equal(pureSourcesRes.status, 200);
    assert.equal(pureSourcesRes.data.sources.length, 36, 'Pure-mode re-seed must keep exactly 36 sources (idempotent by url_canon)');
    assert.equal(new Set(pureSourcesRes.data.sources.map((s) => s.urlCanon || s.url)).size, 36, 'No duplicate global sources after re-seed');

    // Simulate page refresh -> bootstrap must reflect persisted pure personal mode
    const bootPure = await req<{
      tenants: Array<{ id: string; type: string }>;
      organizations: Array<{ id: string }>;
      workspaceMode: { personalPureMode: boolean };
    }>('/api/bootstrap');
    assert.equal(bootPure.data.workspaceMode.personalPureMode, true);
    assert.equal(bootPure.data.tenants.length, 1);
    assert.equal(bootPure.data.tenants[0].id, 'tenant-personal');
    assert.equal(bootPure.data.organizations.length, 1);

    // Restore demo enterprise
    const demoRes = await req<{ ok: boolean; workspaceMode: { personalPureMode: boolean; hasDemoTenant: boolean } }>(
      '/api/workspace/load-demo',
      { method: 'POST' }
    );
    assert.equal(demoRes.status, 200);
    assert.equal(demoRes.data.workspaceMode.personalPureMode, false);
    assert.equal(demoRes.data.workspaceMode.hasDemoTenant, true);

    const bootRestored = await req<{ tenants: Array<{ id: string }> }>('/api/bootstrap');
    assert.ok(bootRestored.data.tenants.some((t) => t.id === 'tenant-ctf'), 'Demo enterprise restored');
    console.log('[PASS] 3. Personal Pure Mode toggle, persistence across refresh, and Demo recovery verified');

    // ---------------------------------------------------------
    // 3. Scheduler Config Persistence, Beijing Time Dedupe & Manual Trigger
    // ---------------------------------------------------------
    const schedUpdate = await req<{
      ok: boolean;
      config: SchedulerConfig;
    }>('/api/scheduler', {
      method: 'PUT',
      body: JSON.stringify({
        enabled: true,
        crawlIntervalMinutes: 30,
        dailyPushEnabled: true,
        dailyPushTime: '08:30',
        timezone: 'Asia/Shanghai',
      }),
    });
    assert.equal(schedUpdate.status, 200);
    assert.equal(schedUpdate.data.config.crawlIntervalMinutes, 30);
    assert.equal(schedUpdate.data.config.dailyPushTime, '08:30');

    // Verify Asia/Shanghai daily dedupe logic directly
    const baseCfg: SchedulerConfig = {
      ...schedUpdate.data.config,
      lastPushDate: null,
    };
    const bj0831 = new Date('2026-12-15T00:31:00.000Z'); // 08:31 Asia/Shanghai
    const bj2130 = new Date('2026-12-15T13:30:00.000Z'); // 21:30 Asia/Shanghai
    assert.equal(shouldRunDailyPush(baseCfg, bj0831), true, 'Should fire at 08:31 Beijing time');
    assert.equal(
      shouldRunDailyPush({ ...baseCfg, lastPushDate: '2026-12-15' }, bj0831),
      false,
      'Must NOT push twice on the same Beijing calendar day'
    );
    assert.equal(shouldRunDailyPush(baseCfg, bj2130), false, 'Should not fire morning briefing at 21:30 Beijing time');

    const schedGet = await req<{ config: SchedulerConfig }>('/api/scheduler');
    assert.equal(schedGet.data.config.crawlIntervalMinutes, 30);
    console.log('[PASS] 4. Scheduler config persistence & Asia/Shanghai same-day dedupe logic verified');

    // ---------------------------------------------------------
    // 4. Real Multi-Connector Crawling (4 Pitfalls + RSS/Web/API + Honest Failure)
    // ---------------------------------------------------------
    console.log('--- Running Real Live Crawls (RSS / Web / API + Failure Check) ---');
    const [aihotApiRes, aihotRssRes, openaiRssRes, mistralRssRes, hfPapersRes, hnAlgoliaRes, bflWebRes, anthropicWebRes, arxivLgRes, productHuntRes, ghCodexRes] =
      await Promise.all([
        crawlSource(makeTempSource({ name: 'AIHOT Public Items API', url: 'https://aihot.news/api/v1/items?limit=50', connectorType: 'api', tier: 2 })),
        crawlSource(makeTempSource({ name: 'AIHOT Daily Digest RSS', url: 'https://aihot.news/feed/daily.xml', connectorType: 'rss', tier: 2 })),
        crawlSource(makeTempSource({ name: 'OpenAI Official News', url: 'https://openai.com/news/rss.xml', connectorType: 'rss', tier: 1 })),
        crawlSource(makeTempSource({ name: 'Mistral AI Official News', url: 'https://mistral.ai/news/rss', connectorType: 'rss', tier: 1 })),
        crawlSource(makeTempSource({ name: 'Hugging Face Daily Papers API', url: 'https://huggingface.co/api/daily_papers', connectorType: 'api', tier: 2 })),
        crawlSource(makeTempSource({ name: 'Hacker News High-Signal API', url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters=points>50', connectorType: 'api', tier: 2 })),
        crawlSource(makeTempSource({ name: 'Black Forest Labs Blog', url: 'https://bfl.ai/blog', connectorType: 'web', tier: 1 })),
        crawlSource(makeTempSource({ name: 'Anthropic Newsroom', url: 'https://www.anthropic.com/news', connectorType: 'web', tier: 1 })),
        crawlSource(makeTempSource({ name: 'arXiv cs.LG RSS', url: 'https://rss.arxiv.org/rss/cs.LG', connectorType: 'rss', tier: 1 })),
        crawlSource(makeTempSource({ name: 'Product Hunt Feed', url: 'https://www.producthunt.com/feed', connectorType: 'rss', tier: 2 })),
        crawlSource(makeTempSource({ name: 'GitHub Releases · openai/codex', url: 'https://api.github.com/repos/openai/codex/releases?per_page=5', connectorType: 'api', tier: 1 })),
      ]);

    const liveChecks = [
      { label: 'AIHOT API (gzip/br)', r: aihotApiRes },
      { label: 'AIHOT Daily RSS (gzip/br)', r: aihotRssRes },
      { label: 'OpenAI RSS (>500KB)', r: openaiRssRes },
      { label: 'Mistral RSS (text/plain)', r: mistralRssRes },
      { label: 'HF Daily Papers (api)', r: hfPapersRes },
      { label: 'HN Algolia (api)', r: hnAlgoliaRes },
      { label: 'BFL Blog (web)', r: bflWebRes },
      { label: 'Anthropic News (web)', r: anthropicWebRes },
      { label: 'arXiv cs.LG (rss, new)', r: arxivLgRes },
      { label: 'Product Hunt (atom, new)', r: productHuntRes },
      { label: 'GitHub Releases codex (api, new)', r: ghCodexRes },
    ];
    for (const c of liveChecks) {
      assert.ok(c.r.items.length > 0, `${c.label} should fetch real items, got status=${c.r.status} err=${c.r.error}`);
      assert.equal(c.r.mode, 'live', `${c.label} must run in live mode`);
      console.log(
        `  [LIVE OK] ${c.label}: status=${c.r.status}, items=${c.r.items.length}, bytes=${c.r.bytesRead ?? 'n/a'}, sample="${c.r.items[0].title.slice(0, 72)}"`
      );
    }
    assert.ok((openaiRssRes.bytesRead || 0) > 400_000, 'OpenAI RSS should read full large response (>400KB)');
    assert.ok(ghCodexRes.status.startsWith('ok_live_json'), `GitHub Releases adapter should return ok_live_json, got ${ghCodexRes.status}`);
    assert.ok(ghCodexRes.items[0].url.includes('/releases/tag/'), 'GitHub Releases items must link to the tag page');
    assert.ok(
      (ghCodexRes.items[0].canonicalId || '').startsWith('gh:'),
      `GitHub Releases item must carry gh: canonical id, got ${ghCodexRes.items[0].canonicalId}`
    );
    assert.ok(arxivLgRes.items[0].canonicalId?.startsWith('arxiv:'), 'arXiv items must carry arxiv: canonical id');
    assert.ok(arxivLgRes.items[0].urlCanon?.startsWith('https://arxiv.org/abs/'), 'arXiv urlCanon must be version-normalized');
    // GitHub Releases API throttling/caching: a second crawl within TTL must be served from cache (no extra API call)
    const ghCodexAgain = await crawlSource(
      makeTempSource({ name: 'GitHub Releases · openai/codex', url: 'https://api.github.com/repos/openai/codex/releases?per_page=5', connectorType: 'api', tier: 1 })
    );
    assert.ok(
      ghCodexAgain.status.startsWith('ok_live_cache_hit'),
      `Second GitHub crawl within TTL must hit cache, got status=${ghCodexAgain.status}`
    );
    assert.equal(ghCodexAgain.items.length, ghCodexRes.items.length, 'Cached GitHub crawl must return the same item count');
    console.log(`[PASS] 4b. New sources live (arXiv/ProductHunt/GitHub Releases) + GitHub ETag cache hit verified`);

    // Ingest 2 real sources through the HTTP API (1 RSS + 1 Web) so real crawled events enter the shared fact base!
    const ingestRss = await req<{ itemsFetched: number; articlesAccepted: number; details: Array<{ status: string; sampleTitles: string[] }> }>(
      '/api/orgs/org-personal-main/ingest',
      { method: 'POST', body: JSON.stringify({ sourceId: 'src-aihot-items-api' }) }
    );
    assert.equal(ingestRss.status, 200);
    assert.ok(ingestRss.data.itemsFetched > 0, 'API ingest for AIHOT should fetch real items');

    // Three-key dedupe: re-ingesting the very same source must accept 0 new articles
    const ingestRssAgain = await req<{ itemsFetched: number; articlesAccepted: number; details: Array<{ status: string; accepted: number }> }>(
      '/api/orgs/org-personal-main/ingest',
      { method: 'POST', body: JSON.stringify({ sourceId: 'src-aihot-items-api' }) }
    );
    assert.equal(ingestRssAgain.status, 200);
    assert.ok(ingestRssAgain.data.itemsFetched > 0, 'Second AIHOT ingest should still fetch items');
    assert.equal(ingestRssAgain.data.articlesAccepted, 0, 'Second ingest of the same source must be fully deduped (url_canon/canonical_id/title_hash)');

    // Read-only cross-pipeline fingerprint feed exposes the three dedupe keys
    const fpRes = await req<{
      schema: string;
      count: number;
      fingerprints: Array<{ canonicalId: string; urlCanon: string; titleHash: string; eventId: string; topics: string[] }>;
    }>('/api/v1/agent/fingerprints?since=' + new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10));
    assert.equal(fpRes.status, 200);
    assert.equal(fpRes.data.schema, 'hotai.agent.fingerprints.v1');
    assert.ok(fpRes.data.count >= 1, 'Fingerprint feed should expose ingested article fingerprints');
    const aihotFp = fpRes.data.fingerprints.find((f) => f.canonicalId.startsWith('aihot:'));
    assert.ok(aihotFp, 'Fingerprints must include aihot:<id> canonical ids from the AIHOT ingest');
    assert.ok(aihotFp!.urlCanon.startsWith('https://'), 'Fingerprint urlCanon must be populated');
    assert.equal(aihotFp!.titleHash.length, 16, 'Fingerprint titleHash must be 16 hex chars');
    assert.ok(aihotFp!.eventId.startsWith('evt-'), 'Fingerprint must link back to its event');
    console.log(`[PASS] 4c. Three-key dedupe on re-ingest (accepted=0) + /api/v1/agent/fingerprints verified (count=${fpRes.data.count})`);

    const ingestWeb = await req<{ itemsFetched: number; articlesAccepted: number; details: Array<{ status: string; sampleTitles: string[] }> }>(
      '/api/orgs/org-personal-main/ingest',
      { method: 'POST', body: JSON.stringify({ sourceId: 'src-bfl-blog' }) }
    );
    assert.equal(ingestWeb.status, 200);
    assert.ok(ingestWeb.data.itemsFetched > 0, 'Web ingest for BFL Blog should fetch real items without mock');

    // Add a broken web URL and verify ZERO mock fallback + real error status logged
    const badSrcRes = await req<{ ok: boolean; source: Source }>('/api/orgs/org-personal-main/sources', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Broken Web Test Source',
        url: 'https://nonexistent-hotai-verify-9999.invalid/blog',
        connectorType: 'web',
        category: '测试',
        tier: 2,
        scope: 'org',
      }),
    });
    const badIngest = await req<{
      itemsFetched: number;
      errorCount: number;
      details: Array<{ status: string; error?: string; fetched: number }>;
    }>('/api/orgs/org-personal-main/ingest', {
      method: 'POST',
      body: JSON.stringify({ sourceId: badSrcRes.data.source.id }),
    });
    assert.equal(badIngest.data.itemsFetched, 0, 'Broken web URL must return 0 items (NO mock!)');
    assert.equal(badIngest.data.errorCount, 1, 'Broken web URL must increment errorCount');
    assert.ok(badIngest.data.details[0].status.startsWith('error_'), 'Broken web URL must record error status');
    console.log(
      `[PASS] 5. Broken Web URL degraded honestly: fetched=0, status=${badIngest.data.details[0].status}, error="${badIngest.data.details[0].error}"`
    );
    // Clean up test broken source
    await req(`/api/sources/${badSrcRes.data.source.id}`, { method: 'DELETE' });

    // Trigger manual scheduler crawl on personal org (disable slow sources or run directly via scheduler push log)
    const schedPushManual = await req<{ ok: boolean; log: { id: string; jobType: string } }>(
      '/api/scheduler/trigger-push',
      { method: 'POST', body: JSON.stringify({ mode: 'dry-run', orgId: 'org-personal-main' }) }
    );
    assert.equal(schedPushManual.status, 200);
    assert.equal(schedPushManual.data.ok, true);
    const schedLogsRes = await req<{ logs: Array<{ id: string; jobType: string; status: string }> }>('/api/scheduler/logs');
    assert.ok(schedLogsRes.data.logs.length >= 1, 'Scheduler logs should record triggered runs');
    console.log(`[PASS] 6. Scheduler manual trigger & log persistence verified (logs=${schedLogsRes.data.logs.length})`);

    // ---------------------------------------------------------
    // 5. Feishu Secret Masking + HMAC-SHA256 Signing + 5-Section Card Dry-Run
    // ---------------------------------------------------------
    const testSecret = 'feishu-verify-secret-xyz789';
    const saveCh = await req<{
      ok: boolean;
      id: string;
      channel: { id: string; hasSecret: boolean; maskedSecret: string; secret?: string };
    }>('/api/orgs/org-personal-main/push-channels', {
      method: 'POST',
      body: JSON.stringify({
        name: 'E2E 飞书加签测试群',
        platform: 'feishu',
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-e2e',
        secret: testSecret,
        deliveryMode: 'prod_multi_group',
      }),
    });
    assert.equal(saveCh.status, 200);
    assert.equal(saveCh.data.channel.hasSecret, true);
    assert.equal(saveCh.data.channel.maskedSecret, 'fe****89');
    assert.equal(saveCh.data.channel.secret, undefined, 'Must NEVER return plaintext secret!');

    const pushCenter = await req<{ channels: Array<Record<string, unknown>>; logs: unknown[] }>(
      '/api/orgs/org-personal-main/push-channels'
    );
    const serializedCenter = JSON.stringify(pushCenter.data);
    assert.ok(!serializedCenter.includes(testSecret), 'GET push-channels must never expose plaintext secret');

    const dryRunRes = await req<{
      ok: boolean;
      mode: string;
      signed: boolean;
      timestamp: string;
      validation: { hasFiveSections: boolean; cardValid: boolean; signatureReady: boolean };
      payload: {
        timestamp?: string;
        sign?: string;
        msg_type: string;
        card: {
          header: { template: string; title: { content: string } };
          elements: Array<Record<string, unknown>>;
        };
      };
    }>(`/api/orgs/org-personal-main/push-channels/${saveCh.data.id}/send`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'dry-run' }),
    });
    assert.equal(dryRunRes.status, 200);
    assert.equal(dryRunRes.data.ok, true);
    assert.equal(dryRunRes.data.signed, true);
    assert.equal(dryRunRes.data.validation.hasFiveSections, true);
    assert.equal(dryRunRes.data.validation.cardValid, true);
    assert.equal(dryRunRes.data.payload.msg_type, 'interactive');

    // Independently verify HMAC-SHA256(key = timestamp + "\n" + secret, data = "") -> Base64
    const expectedSign = crypto
      .createHmac('sha256', `${dryRunRes.data.payload.timestamp}\n${testSecret}`)
      .update('')
      .digest('base64');
    assert.equal(dryRunRes.data.payload.sign, expectedSign, 'Feishu HMAC-SHA256 signature must match official spec');
    assert.equal(
      computeFeishuSignature(testSecret, Number(dryRunRes.data.payload.timestamp)).sign,
      expectedSign
    );

    // Verify 5-section card constraints
    const card = dryRunRes.data.payload.card;
    assert.ok(['blue', 'turquoise', 'red'].includes(card.header.template), 'Header theme must be blue/turquoise/red');
    const firstMd = String(card.elements[0].content || '');
    const bullets = firstMd.split('\n').filter((l) => l.startsWith('• '));
    assert.ok(bullets.length >= 1 && bullets.length <= 3, 'Core conclusions must have 1..3 bullets');
    for (const b of bullets) {
      assert.ok(b.slice(2).length <= 40, `Each conclusion must be <= 40 chars, got: ${b}`);
    }
    assert.ok(!JSON.stringify(card.elements).includes('|---'), 'Card must NOT contain Markdown tables');
    assert.ok(card.elements.some((e) => e.tag === 'hr'), 'Card must separate event blocks with hr');
    assert.ok(card.elements.some((e) => e.tag === 'note'), 'Card must include boundary note');
    const actionEl = card.elements.find((e) => e.tag === 'action') as { actions?: Array<{ text: { content: string }; url: string }> };
    assert.equal(actionEl?.actions?.length, 2, 'Card must include 2 bottom URL action buttons');
    assert.equal(actionEl.actions![0].text.content, '打开 Web 完整日报');
    assert.equal(actionEl.actions![1].text.content, '微调关注词');
    console.log(
      `[PASS] 7. Feishu 5-section card + HMAC-SHA256 signature + secret masking verified (theme=${card.header.template}, conclusions=${bullets.length}, actions=2)`
    );

    // ---------------------------------------------------------
    // 6. B-End 3-Step Preset Engine (List, Import, Apply w/ Entity Replace + Demo/Prod Delivery + Shared Fact Reuse)
    // ---------------------------------------------------------
    const presetsList = await req<{ presets: Array<{ id: string; roles: Array<{ key: string; required?: boolean }> }> }>('/api/presets');
    assert.equal(presetsList.status, 200);
    const personalPreset = presetsList.data.presets.find((p) => p.id === 'personal_ai_radar_v1');
    const ctfPreset = presetsList.data.presets.find((p) => p.id === 'enterprise_retail_jewelry_ctf_v1');
    assert.ok(personalPreset, 'Built-in personal_ai_radar_v1 must exist');
    assert.ok(ctfPreset, 'Built-in enterprise_retail_jewelry_ctf_v1 must exist');
    assert.equal(ctfPreset.roles.filter((r) => r.required).length, 3, 'CTF preset must have 3 required roles');
    assert.equal(ctfPreset.roles.filter((r) => !r.required).length, 1, 'CTF preset must have 1 optional role');

    // Invalid preset import must fail with 400
    const badImport = await req<{ ok: boolean; errors: string[] }>('/api/presets/import', {
      method: 'POST',
      body: JSON.stringify({ id: 'BAD ID', name: 'x' }),
    });
    assert.equal(badImport.status, 400);
    assert.ok(badImport.data.errors.length > 0);

    // Valid custom preset import (includes primaryEntity inside redlineKeywords for regression test)
    const customPreset = {
      id: 'custom_ai_saas_e2e_v1',
      name: '自定义 SaaS 情报模板',
      version: '1.0.0',
      industry: '企业软件 SaaS',
      description: 'E2E 校验导入的自定义模板',
      tenant: {
        defaultName: '示例SaaS 团队',
        defaultSlug: 'demo-saas-team',
        primaryEntity: '示例SaaS',
        type: 'org',
        deployMode: 'saas',
        description: 'SaaS 情报空间',
      },
      sharedSources: [],
      roles: [
        {
          key: 'product-lead',
          name: '产品负责人',
          code: 'PROD',
          roleType: 'hq',
          parentRoleKey: null,
          inheritParentPolicies: false,
          description: '产品竞品与 AI 特性追踪',
          required: true,
          defaultSelected: true,
          lens: {
            name: '产品竞品滤镜',
            description: '追踪 AI 产品发布',
            keywords: ['AI', 'Agent', 'SaaS', 'API'],
            entities: ['示例SaaS', 'OpenAI'],
            redlineKeywords: ['示例SaaS故障', '安全漏洞'],
            tier1Threshold: 60,
            tier2Threshold: 76,
            tier3Threshold: 80,
            promptStandard: '关注一手产品发布与定价变化。',
            perspectivePrompt: '从产品经理视角给出功能跟进建议。',
            alphaGlobalHeat: 0.4,
            betaRelevance: 0.6,
          },
          sources: [],
          pushPlaceholders: [
            {
              platform: 'feishu',
              name: '产品组飞书群',
              webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-prod',
            },
          ],
        },
      ],
    };
    const goodImport = await req<{ ok: boolean; preset: { id: string } }>('/api/presets/import', {
      method: 'POST',
      body: JSON.stringify(customPreset),
    });
    assert.equal(goodImport.status, 200);
    assert.equal(goodImport.data.preset.id, 'custom_ai_saas_e2e_v1');

    // Regression: Built-in preset ID must NOT be overwritable via /api/presets/import
    const builtInOverwrite = await req<{ ok: boolean; errors: string[] }>('/api/presets/import', {
      method: 'POST',
      body: JSON.stringify({ ...customPreset, id: 'personal_ai_radar_v1' }),
    });
    assert.equal(builtInOverwrite.status, 400, 'Built-in preset ID overwrite must be rejected with 400');
    const builtInOverwrite2 = await req<{ ok: boolean; errors: string[] }>('/api/presets/import', {
      method: 'POST',
      body: JSON.stringify({ ...customPreset, id: 'enterprise_retail_jewelry_ctf_v1' }),
    });
    assert.equal(builtInOverwrite2.status, 400, 'Built-in CTF preset ID overwrite must be rejected with 400');

    // Regression: Apply custom preset with entityReplacement -> verify redlineKeywords replaced
    const applyCustom = await req<{ ok: boolean; rootOrgId: string }>('/api/presets/apply', {
      method: 'POST',
      body: JSON.stringify({
        presetId: 'custom_ai_saas_e2e_v1',
        entityReplacement: '星云SaaS',
      }),
    });
    assert.equal(applyCustom.status, 200);
    const customLensRes = await req<{ lens: { redlineKeywords: string[] } }>(`/api/orgs/${applyCustom.data.rootOrgId}/lens`);
    assert.ok(
      customLensRes.data.lens.redlineKeywords.includes('星云SaaS故障'),
      'Entity replacement must update redlineKeywords'
    );
    assert.ok(
      !customLensRes.data.lens.redlineKeywords.includes('示例SaaS故障'),
      'Old entity must be replaced in redlineKeywords'
    );

    // Apply CTF Preset with 5-second entity replacement ("周大福" -> "老凤祥") + Demo Single-Group mode
    // Pass ONLY optional role key to also verify server enforces the 3 required roles automatically!
    const applyDemo = await req<{
      ok: boolean;
      tenant: { id: string; name: string };
      organizations: Array<{ id: string; name: string; code: string }>;
      lensesCreated: number;
      sourcesCreated: number;
      pushChannelsCreated: number;
      entityApplied: string;
      pushDeliveryMode: string;
      reusedFactEventsCount: number;
      perspectivesGenerated: number;
    }>('/api/presets/apply', {
      method: 'POST',
      body: JSON.stringify({
        presetId: 'enterprise_retail_jewelry_ctf_v1',
        entityReplacement: '老凤祥',
        selectedRoleKeys: ['store-ecom-live'],
        pushDeliveryMode: 'demo_single_group',
        demoWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-single-group',
        demoSecret: 'demo-single-secret-1234',
      }),
    });
    assert.equal(applyDemo.status, 200);
    assert.equal(applyDemo.data.ok, true);
    assert.ok(applyDemo.data.tenant.name.includes('老凤祥'), `Expected entity replacement in tenant name, got ${applyDemo.data.tenant.name}`);
    assert.equal(applyDemo.data.organizations.length, 4, 'Server must auto-include 3 required roles + 1 selected optional role = 4');
    assert.equal(applyDemo.data.lensesCreated, 4);
    assert.equal(applyDemo.data.pushChannelsCreated, 4);
    assert.equal(applyDemo.data.pushDeliveryMode, 'demo_single_group');
    assert.ok(applyDemo.data.reusedFactEventsCount > 0, 'Must reuse existing shared fact events without re-crawling');
    assert.ok(applyDemo.data.perspectivesGenerated > 0, 'Must generate multi-role perspectives from reused shared facts');

    // Regression: Verify social_bridge URLs had "周大福" replaced with "老凤祥"
    const brandOrgForBridge = applyDemo.data.organizations.find((o) => o.code === 'CTF-BRAND')!;
    const liveOrgForBridge = applyDemo.data.organizations.find((o) => o.code === 'CTF-LIVE')!;
    const brandSourcesRes = await req<{ sources: Source[] }>(`/api/orgs/${brandOrgForBridge.id}/sources`);
    const xhsBridge = brandSourcesRes.data.sources.find((s) => s.connectorType === 'social_bridge');
    assert.ok(xhsBridge && xhsBridge.url.includes('老凤祥') && !xhsBridge.url.includes('周大福'), `social_bridge URL must replace entity: ${xhsBridge?.url}`);
    const liveSourcesRes = await req<{ sources: Source[] }>(`/api/orgs/${liveOrgForBridge.id}/sources`);
    const douyinBridge = liveSourcesRes.data.sources.find((s) => s.connectorType === 'social_bridge');
    assert.ok(douyinBridge && douyinBridge.url.includes('老凤祥') && !douyinBridge.url.includes('周大福'), `douyin social_bridge URL must replace entity: ${douyinBridge?.url}`);

    // Verify lens has replaced entity "老凤祥"
    const hqOrg = applyDemo.data.organizations[0];
    const brandOrg = applyDemo.data.organizations[1];
    const hqLensRes = await req<{ lens: { entities: string[]; perspectivePrompt: string } }>(`/api/orgs/${hqOrg.id}/lens`);
    assert.ok(hqLensRes.data.lens.entities.includes('老凤祥'), 'Lens entities should include replaced entity 老凤祥');
    assert.ok(hqLensRes.data.lens.perspectivePrompt.includes('老凤祥'), 'Lens prompt should include replaced entity 老凤祥');

    // Dry-run both HQ and Brand channels in Demo Single-Group mode -> verify same webhook + distinct [RoleName] headers + signed!
    const hqPushList = await req<{ channels: Array<{ id: string; webhookUrl: string; deliveryMode: string; hasSecret: boolean }> }>(
      `/api/orgs/${hqOrg.id}/push-channels`
    );
    const brandPushList = await req<{ channels: Array<{ id: string; webhookUrl: string; deliveryMode: string; hasSecret: boolean }> }>(
      `/api/orgs/${brandOrg.id}/push-channels`
    );
    assert.equal(hqPushList.data.channels[0].webhookUrl, brandPushList.data.channels[0].webhookUrl);
    assert.equal(hqPushList.data.channels[0].deliveryMode, 'demo_single_group');
    assert.equal(hqPushList.data.channels[0].hasSecret, true);

    const hqDry = await req<{ signed: boolean; payload: { card: { header: { title: { content: string } } } } }>(
      `/api/orgs/${hqOrg.id}/push-channels/${hqPushList.data.channels[0].id}/send`,
      { method: 'POST', body: JSON.stringify({ mode: 'dry-run' }) }
    );
    const brandDry = await req<{ signed: boolean; payload: { card: { header: { title: { content: string } } } } }>(
      `/api/orgs/${brandOrg.id}/push-channels/${brandPushList.data.channels[0].id}/send`,
      { method: 'POST', body: JSON.stringify({ mode: 'dry-run' }) }
    );
    assert.equal(hqDry.data.signed, true);
    assert.equal(brandDry.data.signed, true);
    assert.ok(hqDry.data.payload.card.header.title.content.includes('[集团战略与董办]'));
    assert.ok(brandDry.data.payload.card.header.title.content.includes('[品牌与内容营销]'));

    // Test Prod Multi-Group mode with distinct per-role webhooks
    const applyProd = await req<{ ok: boolean; organizations: Array<{ id: string }> }>('/api/presets/apply', {
      method: 'POST',
      body: JSON.stringify({
        presetId: 'enterprise_retail_jewelry_ctf_v1',
        tenantName: '周大福生产分群测试',
        tenantSlug: 'ctf-prod-multi',
        selectedRoleKeys: ['hq-strategy', 'brand-marketing', 'rd-supply-chain'],
        pushDeliveryMode: 'prod_multi_group',
        roleWebhooks: {
          'hq-strategy': { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-prod-hq' },
          'brand-marketing': { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-prod-brand' },
          'rd-supply-chain': { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-prod-rd' },
        },
      }),
    });
    assert.equal(applyProd.status, 200);
    const p0 = await req<{ channels: Array<{ webhookUrl: string; deliveryMode: string }> }>(
      `/api/orgs/${applyProd.data.organizations[0].id}/push-channels`
    );
    const p1 = await req<{ channels: Array<{ webhookUrl: string; deliveryMode: string }> }>(
      `/api/orgs/${applyProd.data.organizations[1].id}/push-channels`
    );
    assert.notEqual(p0.data.channels[0].webhookUrl, p1.data.channels[0].webhookUrl, 'Prod multi-group must isolate role webhooks');
    assert.equal(p0.data.channels[0].deliveryMode, 'prod_multi_group');

    console.log(
      `[PASS] 8. Preset Engine E2E verified (import + built-in guard + entity replace "周大福"->"老凤祥" incl. bridge:// & redlineKeywords + demo_single_group "[角色名]" + prod_multi_group + reusedFactEvents=${applyDemo.data.reusedFactEventsCount}, perspectives=${applyDemo.data.perspectivesGenerated})`
    );

    // ---------------------------------------------------------
    // 7. Security & Review Fix Regressions (B1 .env injection, B2 Tier2=76, Cross-org push isolation, Single-org lastPushDate)
    // ---------------------------------------------------------
    const envPath = path.join(process.cwd(), '.env');
    const envExistedBefore = fs.existsSync(envPath);
    const envBeforeContent = envExistedBefore ? fs.readFileSync(envPath, 'utf8') : null;

    // B1: Reject newline/TAB injection, non-string types, and non-http protocols with HTTP 400
    const injectRes = await req<{ error: string }>('/api/settings/llm', {
      method: 'PUT',
      body: JSON.stringify({ baseUrl: 'https://api.deepseek.com/v1\nINJECTED_EVIL=1' }),
    });
    assert.equal(injectRes.status, 400, 'Newline injection in baseUrl must return 400');

    const tabRes = await req<{ error: string }>('/api/settings/llm', {
      method: 'PUT',
      body: JSON.stringify({ fastModel: 'deepseek-chat\tINJECTED' }),
    });
    assert.equal(tabRes.status, 400, 'TAB (U+0009) control char in fastModel must return 400');

    assert.throws(
      () => validateEnvEntry('LLM_FAST_MODEL', 'deepseek-chat\tINJECTED'),
      (err: unknown) => err instanceof EnvValidationError,
      'validateEnvEntry must reject TAB (U+0009) control char'
    );

    const badTypeRes = await req<{ error: string }>('/api/settings/llm', {
      method: 'PUT',
      body: JSON.stringify({ baseUrl: 12345 }),
    });
    assert.equal(badTypeRes.status, 400, 'Non-string baseUrl must return 400 (not 500)');

    const badProtoRes = await req<{ error: string }>('/api/settings/llm', {
      method: 'PUT',
      body: JSON.stringify({ baseUrl: 'file:///etc/passwd' }),
    });
    assert.equal(badProtoRes.status, 400, 'Non-http(s) baseUrl must return 400');

    if (envExistedBefore) {
      assert.equal(fs.readFileSync(envPath, 'utf8'), envBeforeContent, '.env must remain completely untouched after rejected updates');
    } else {
      assert.equal(fs.existsSync(envPath), false, '.env must NOT be created after rejected updates');
    }

    // B2: Verify Tier 2 threshold = 76 filters 0-hit noise while passing high-signal Tier 2 & Tier 1
    assert.equal(DEFAULT_TIER_THRESHOLDS[1], 60);
    assert.equal(DEFAULT_TIER_THRESHOLDS[2], 76);
    assert.equal(DEFAULT_TIER_THRESHOLDS[3], 80);
    const tier2Src = makeTempSource({ name: 'Community Noise Test', url: 'https://example.com/rss', connectorType: 'rss', tier: 2 });
    const tier1Src = makeTempSource({ name: 'Official Primary Test', url: 'https://openai.com/news/rss.xml', connectorType: 'rss', tier: 1 });
    const noisyScore = await dualScoreItem(
      {
        title: 'Weekly neighborhood coffee recipes and pastry guide',
        url: 'https://example.com/coffee',
        snippet: 'A casual roundup of local cafe pastries, latte art, and weekend weather notes for readers.',
        publishedAt: new Date().toISOString(),
      },
      tier2Src
    );
    assert.ok(noisyScore.avgScore < 76, `0-hit Tier 2 noise must be < 76 threshold, got ${noisyScore.avgScore}`);
    const signalScore = await dualScoreItem(
      {
        title: 'OpenAI releases new Agent API reasoning benchmark',
        url: 'https://example.com/ai-signal',
        snippet: 'Detailed engineering evaluation of multimodal API latency, reasoning throughput, and model pricing.',
        publishedAt: new Date().toISOString(),
      },
      tier2Src
    );
    assert.ok(signalScore.avgScore >= 76, `High-signal Tier 2 item must pass >= 76 threshold, got ${signalScore.avgScore}`);
    const officialScore = await dualScoreItem(
      {
        title: 'Platform maintenance changelog update',
        url: 'https://openai.com/news/update',
        snippet: 'Official update note published on the vendor release page.',
        publishedAt: new Date().toISOString(),
      },
      tier1Src
    );
    assert.ok(officialScore.avgScore >= 60, `Tier 1 official item must pass >= 60 threshold, got ${officialScore.avgScore}`);

    // H7: Cross-org push channel overwrite must be rejected with 403
    const crossOrgOverwrite = await req<{ error: string }>(`/api/orgs/${brandOrg.id}/push-channels`, {
      method: 'POST',
      body: JSON.stringify({
        id: hqPushList.data.channels[0].id,
        name: 'Hijacked Channel',
        platform: 'feishu',
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/evil',
      }),
    });
    assert.equal(crossOrgOverwrite.status, 403, 'Updating another org push channel by id must return 403');

    // H6: Single-org manual push must NOT pollute global lastPushDate
    const schedAfterSingle = await req<{ config: SchedulerConfig }>('/api/scheduler');
    assert.equal(
      schedAfterSingle.data.config.lastPushDate,
      null,
      'Single-org manual dry-run push must NOT set global lastPushDate'
    );

    console.log(
      `[PASS] 9. Security & Review Regressions verified (B1 .env newline/TAB=400, B2 Tier2 noise=${noisyScore.avgScore}<76 filtered / signal=${signalScore.avgScore}>=76 passed, H6 lastPushDate clean, H7 cross-org push=403)`
    );
    console.log('\nALL E2E CHECKS PASSED SUCCESSFULLY!');
  } finally {
    serverProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 600));
    cleanupTempDb();
    if (stderrLog.trim()) {
      console.log('Server stderr notes:', stderrLog.trim().slice(0, 400));
    }
  }
}

run().catch((err) => {
  console.error('E2E VERIFICATION FAILED:', err);
  cleanupTempDb();
  process.exit(1);
});
