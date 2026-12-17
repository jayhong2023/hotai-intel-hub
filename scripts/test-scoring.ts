import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { EventItem, Source } from '../server/types.ts';

/**
 * Unit tests for 7-theme highSignalTerms, Tier 2 gate filtering (noise rejection vs valid theme pass),
 * personal lens single-source seeding & perspective matching, and PostgreSQL RLS schema parity.
 * Runs fully offline with an isolated temporary SQLite DB.
 *
 *   npx tsx scripts/test-scoring.ts     (or: npm test)
 */

const TMP_DB = path.join(process.cwd(), 'data', `test-scoring-${Date.now()}.db`);
fs.mkdirSync(path.dirname(TMP_DB), { recursive: true });
process.env.DB_PATH = TMP_DB;
process.env.SCHEDULER_AUTO_START = 'false';
process.env.SCHEDULER_ENABLED = 'false';
// Ensure heuristic scoring path is exercised deterministically even if shell has LLM keys.
delete process.env.LLM_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.DEEPSEEK_API_KEY;

const dbMod = await import('../server/db.ts');
const seedMod = await import('../server/seed.ts');
const pipeline = await import('../server/engine/pipeline.ts');

const {
  DEFAULT_TIER_THRESHOLDS,
  HIGH_SIGNAL_TERMS,
  dualScoreItem,
  generatePerspectivesForEvent,
  isBroadTier2Source,
  matchesSignalTerm,
  passesTierGate,
} = pipeline;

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

function makeSource(overrides: Partial<Source> & Pick<Source, 'id' | 'name' | 'url' | 'tier'>): Source {
  return {
    tenantId: '__global__',
    orgId: null,
    connectorType: 'rss',
    category: '测试',
    enabled: true,
    lastFetchedAt: null,
    lastStatus: 'ready',
    itemCount: 0,
    notes: '',
    ...overrides,
  };
}

async function run() {
  const nowIso = new Date().toISOString();

  // -------------------------------------------------------------------------
  // 1. Word-boundary matching safety (no substring leaks on short acronyms)
  // -------------------------------------------------------------------------
  await check('matchesSignalTerm prevents short-acronym substring collisions while matching CJK & English forms', () => {
    assert.equal(matchesSignalTerm('Daily newsletter for email readers', 'AI'), false);
    assert.equal(matchesSignalTerm('Version 2.0 parsing library release', 'RSI'), false);
    assert.equal(matchesSignalTerm('Rapid capital growth report', 'API'), false);
    assert.equal(matchesSignalTerm('Popcorn recipe for movie night', 'OPC'), false);
    assert.equal(matchesSignalTerm('Remodel your kitchen cabinet', 'model'), false);

    assert.equal(matchesSignalTerm('AI模型与智能体实战', 'AI'), true);
    assert.equal(matchesSignalTerm('OpenAI releases new Agent APIs and LLMs', 'release'), true);
    assert.equal(matchesSignalTerm('OpenAI releases new Agent APIs and LLMs', 'API'), true);
    assert.equal(matchesSignalTerm('OpenAI releases new Agent APIs and LLMs', 'LLM'), true);
    assert.equal(matchesSignalTerm('Operational Ontologies in Foundry', 'Ontology'), true);
    assert.equal(matchesSignalTerm('Agent harnesses and RSI weekly review', 'Harness'), true);
    assert.equal(matchesSignalTerm('Agent harnesses and RSI weekly review', 'RSI'), true);
    assert.equal(matchesSignalTerm('OPC一人公司AI出海指南', 'OPC'), true);
    assert.equal(matchesSignalTerm('单图 2D→3D 珠宝起版方案', '2D→3D'), true);
    assert.equal(matchesSignalTerm('A股多因子回测防未来函数', 'A股'), true);
  });

  // -------------------------------------------------------------------------
  // 2. All 7 owner themes covered in HIGH_SIGNAL_TERMS and pass Tier 2=76
  // -------------------------------------------------------------------------
  const tier2Sources = {
    openrouter: makeSource({
      id: 'src-openrouter-models-api',
      name: 'OpenRouter Models API',
      url: 'https://openrouter.ai/api/v1/models',
      connectorType: 'api',
      category: 'T1·Token治理/成本',
      topic: 'T1',
      tags: ['OpenRouter', '模型定价', '新模型'],
      tier: 2,
    }),
    smol: makeSource({
      id: 'src-smol-ai-news',
      name: 'AINews (smol.ai)',
      url: 'https://news.smol.ai/rss.xml',
      category: 'T2·Harness/RSI',
      topic: 'T2',
      tags: ['AINews', 'smol.ai', '每日摘要', 'Harness'],
      tier: 2,
    }),
    palantir: makeSource({
      id: 'src-palantir-blog',
      name: 'Palantir Blog RSS',
      url: 'https://blog.palantir.com/feed',
      category: 'T4·珠宝3D/企业AI',
      topic: 'T4',
      tags: ['Palantir', 'Ontology', '企业AI'],
      tier: 2,
    }),
    productHunt: makeSource({
      id: 'src-producthunt-feed',
      name: 'Product Hunt Feed',
      url: 'https://www.producthunt.com/feed',
      category: 'T3·OPC/出海',
      topic: 'T3',
      tags: ['Product Hunt', '独立产品', '出海'],
      tier: 2,
    }),
    juejin: makeSource({
      id: 'src-juejin-rss',
      name: '掘金 RSS',
      url: 'https://juejin.cn/rss',
      category: 'T5·A股量化',
      topic: 'T5',
      tags: ['掘金', '中文开发者', '全站RSS'],
      tier: 2,
    }),
  };

  await check('isBroadTier2Source identifies full-site/general Tier 2 feeds (掘金 / Product Hunt) only', () => {
    assert.equal(isBroadTier2Source(tier2Sources.juejin), true);
    assert.equal(isBroadTier2Source(tier2Sources.productHunt), true);
    assert.equal(isBroadTier2Source(tier2Sources.smol), false);
    assert.equal(isBroadTier2Source(tier2Sources.palantir), false);
    assert.equal(isBroadTier2Source(tier2Sources.openrouter), false);
    assert.equal(isBroadTier2Source({ ...tier2Sources.juejin, tier: 1 }), false);
  });

  await check('all 7 owner themes pass Tier 2 threshold (76) without false kills', async () => {
    const t2 = DEFAULT_TIER_THRESHOLDS[2];
    assert.equal(t2, 76);

    const validCases: Array<{
      label: string;
      source: Source;
      item: { title: string; url: string; snippet: string; publishedAt: string; canonicalId?: string };
    }> = [
      {
        label: 'T1 Token治理/动态路由/成本 (OpenRouter Models API short snippet)',
        source: tier2Sources.openrouter,
        item: {
          title: 'xAI: Grok 4 Mini',
          url: 'https://openrouter.ai/x-ai/grok-4-mini',
          snippet: '定价 输入 $0.30/M · 输出 $1.20/M · 上下文 128K',
          publishedAt: nowIso,
          canonicalId: 'or-model:x-ai/grok-4-mini',
        },
      },
      {
        label: 'T1 Token治理/动态路由/成本 (engineering post)',
        source: tier2Sources.smol,
        item: {
          title: 'Dynamic LLM Routing and Prompt Caching Cut Token Costs by 65%',
          url: 'https://news.smol.ai/issues/token-routing',
          snippet: 'Production benchmarks comparing semantic cache hit rates, model routing, and context compression.',
          publishedAt: nowIso,
        },
      },
      {
        label: 'T2 Agent Harness / RSI',
        source: tier2Sources.smol,
        item: {
          title: 'Loop Engineering and Recursive Self-Improvement in Coding Agent Harnesses',
          url: 'https://news.smol.ai/issues/rsi-harness',
          snippet: 'Evaluating autoresearch loops, Codex MCP tools, and RSI benchmarks across agent tasks.',
          publishedAt: nowIso,
        },
      },
      {
        label: 'T3 珠宝 2D→3D / AIGC',
        source: tier2Sources.juejin,
        item: {
          title: '珠宝 2D→3D 工厂起版实战：Hunyuan3D 与 FLUX 生成高精度产品图与材质',
          url: 'https://juejin.cn/post/jewelry-3d',
          snippet: '针对黄金与古法金 SKU，对比 TRELLIS、Hunyuan3D 与 PBR 网格生成效果，降低打版成本。',
          publishedAt: nowIso,
        },
      },
      {
        label: 'T4 企业 Ontology / Obsidian PKM',
        source: tier2Sources.palantir,
        item: {
          title: 'Operationalizing Enterprise Ontology with Foundry OSDK',
          url: 'https://blog.palantir.com/ontology-osdk',
          snippet: 'How semantic layers and operational ontologies connect enterprise data workflows to production AI.',
          publishedAt: nowIso,
        },
      },
      {
        label: 'T4b Obsidian PKM / RAG',
        source: tier2Sources.juejin,
        item: {
          title: '用 Obsidian + 本地 RAG 搭建个人知识库 PKM 情报系统',
          url: 'https://juejin.cn/post/obsidian-pkm',
          snippet: '结合知识图谱、向量检索与三键去重，实现个人知识自动沉淀与高信噪比复盘。',
          publishedAt: nowIso,
        },
      },
      {
        label: 'T5 智能客服 / Voice AI 评测',
        source: tier2Sources.juejin,
        item: {
          title: '400 呼叫中心智能客服转人工率治理：Voice AI 语音质检与对话评测体系',
          url: 'https://juejin.cn/post/voice-ai-eval',
          snippet: '基于 Udesk 工单与 ASR/TTS 延迟实测，设计实时 barge-in 打断与客服质检基准。',
          publishedAt: nowIso,
        },
      },
      {
        label: 'T6 A 股量化',
        source: tier2Sources.juejin,
        item: {
          title: 'A股日频多因子策略回测：用 qlib 与 akshare 防前复权与未来函数',
          url: 'https://juejin.cn/post/ashare-quant',
          snippet: '详解横截面因子IC计算、过拟合检验与程序化交易风控细节。',
          publishedAt: nowIso,
        },
      },
      {
        label: 'T7 OPC / AI 出海创业 (Product Hunt)',
        source: tier2Sources.productHunt,
        item: {
          title: 'SoloPilot - AI Agent operating system for solo founders & micro-SaaS',
          url: 'https://www.producthunt.com/posts/solopilot',
          snippet: 'Built by an indie hacker to automate growth loops and reach $25k MRR with a one-person team.',
          publishedAt: nowIso,
        },
      },
    ];

    for (const c of validCases) {
      const scored = await dualScoreItem(c.item, c.source);
      assert.ok(
        passesTierGate(scored, t2),
        `Expected "${c.label}" to PASS Tier 2 (${t2}), got scoreA=${scored.scoreA}, scoreB=${scored.scoreB}, avg=${scored.avgScore}, entities=${scored.entities.join(',')}`
      );
    }
    assert.ok(HIGH_SIGNAL_TERMS.length >= 100, `Expected expanded HIGH_SIGNAL_TERMS covering 7 themes, got ${HIGH_SIGNAL_TERMS.length}`);
  });

  // -------------------------------------------------------------------------
  // 3. Tier 2 noise rejection on new Tier 2 sources
  // -------------------------------------------------------------------------
  await check('Tier 2 gate rejects noise on 掘金 RSS, Product Hunt, smol.ai filler, and Palantir PR', async () => {
    const t2 = DEFAULT_TIER_THRESHOLDS[2];
    const noiseCases: Array<{
      label: string;
      source: Source;
      item: { title: string; url: string; snippet: string; publishedAt: string };
    }> = [
      {
        label: '掘金 generic Vue3 release + open source + API + video/audio',
        source: tier2Sources.juejin,
        item: {
          title: 'Vue3.5 正式发布：开源前端组件库 API 与 HTML5 video/audio 播放器封装实战',
          url: 'https://juejin.cn/post/vue3-noise',
          snippet: '本文带你从零封装一款支持暗黑模式的前端播放器，详细介绍响应式发布订阅模式与接口参数校验。',
          publishedAt: nowIso,
        },
      },
      {
        label: '掘金 JWT Token + Redis cache (false token/cache collision)',
        source: tier2Sources.juejin,
        item: {
          title: 'SpringBoot3 + JWT Token 登录鉴权与 Redis 缓存路由最佳实践',
          url: 'https://juejin.cn/post/jwt-token-noise',
          snippet: '详细讲解后端接口鉴权流程、Refresh Token 续期方案与网关路由限流配置细节。',
          publishedAt: nowIso,
        },
      },
      {
        label: '掘金 single incidental AI mention in frontend interview note',
        source: tier2Sources.juejin,
        item: {
          title: '2026 前端面经总结：顺便聊聊用 AI 写 CSS 居中布局的十个小技巧',
          url: 'https://juejin.cn/post/css-interview',
          snippet: '整理了 Flex、Grid、BFC 与浏览器重排重绘等高频前端八股文面试题，附详细图解。',
          publishedAt: nowIso,
        },
      },
      {
        label: '掘金 CSS zoom factor (false 因子 collision)',
        source: tier2Sources.juejin,
        item: {
          title: '深入理解 CSS zoom 缩放因子与响应式排版适配技巧',
          url: 'https://juejin.cn/post/css-zoom',
          snippet: '通过实例分析不同分辨率屏幕下的缩放因子表现，解决移动端 1px 边框模糊问题。',
          publishedAt: nowIso,
        },
      },
      {
        label: 'Product Hunt lifestyle video editor',
        source: tier2Sources.productHunt,
        item: {
          title: 'CozyClip - Simple video editor for family memories and pet diaries',
          url: 'https://www.producthunt.com/posts/cozyclip',
          snippet: 'Edit weekend vacation videos with warm color presets, ambient audio tracks, and one-click sharing.',
          publishedAt: nowIso,
        },
      },
      {
        label: 'Product Hunt generic non-AI SaaS',
        source: tier2Sources.productHunt,
        item: {
          title: 'SimpleInvoice - Easy invoicing SaaS for local plumbers and electricians',
          url: 'https://www.producthunt.com/posts/simpleinvoice',
          snippet: 'Send clean PDF invoices, track unpaid bills, and remind customers automatically every Friday.',
          publishedAt: nowIso,
        },
      },
      {
        label: 'Product Hunt single weak AI buzzword in lifestyle app',
        source: tier2Sources.productHunt,
        item: {
          title: 'PetSnap - Cute dog photo album with AI filters',
          url: 'https://www.producthunt.com/posts/petsnap',
          snippet: 'Share daily puppy moments with your family and print custom refrigerator magnets every month.',
          publishedAt: nowIso,
        },
      },
      {
        label: 'smol.ai empty-day filler ("not much happened today")',
        source: tier2Sources.smol,
        item: {
          title: 'not much happened today',
          url: 'https://news.smol.ai/issues/quiet-day',
          snippet: 'Not much happened today in AI and LLM communities; taking a short break until tomorrow.',
          publishedAt: nowIso,
        },
      },
      {
        label: 'Palantir generic community PR post',
        source: tier2Sources.palantir,
        item: {
          title: 'Celebrating Our Annual Community Volunteer Day in Denver',
          url: 'https://blog.palantir.com/volunteer-day',
          snippet: 'Employees gathered across local parks and food banks to support neighborhood nonprofits this weekend.',
          publishedAt: nowIso,
        },
      },
    ];

    for (const c of noiseCases) {
      const scored = await dualScoreItem(c.item, c.source);
      assert.ok(
        !passesTierGate(scored, t2),
        `Expected noise "${c.label}" to be REJECTED at Tier 2 (${t2}), got scoreA=${scored.scoreA}, scoreB=${scored.scoreB}, avg=${scored.avgScore}, entities=${scored.entities.join(',')}`
      );
    }
  });

  // -------------------------------------------------------------------------
  // 4. Tier 3 multi-signal pass (draft §0-6)
  // -------------------------------------------------------------------------
  await check('Tier 3 passes high-signal multi-term quant/OPC items (>=80) and rejects low-signal items', async () => {
    const t3 = DEFAULT_TIER_THRESHOLDS[3];
    const tier3Src = makeSource({
      id: 'src-tier3-test',
      name: 'Tier 3 Quant Community',
      url: 'https://xueqiu.com/',
      category: 'T5·A股量化',
      tier: 3,
    });
    const highSignal = await dualScoreItem(
      {
        title: 'A股量化多因子回测实操：qlib + akshare 防前复权未来函数',
        url: 'https://xueqiu.com/post/1',
        snippet: '完整开源横截面因子IC检验脚本与程序化交易实盘过拟合排查流程。',
        publishedAt: nowIso,
      },
      tier3Src
    );
    assert.ok(passesTierGate(highSignal, t3), `Expected strong Tier 3 quant item to pass >= ${t3}, got avg=${highSignal.avgScore}`);

    const lowSignal = await dualScoreItem(
      {
        title: '今天大盘震荡，聊聊周末喝茶看书的心得体会',
        url: 'https://xueqiu.com/post/2',
        snippet: '市场短期波动很正常，保持良好心态，周末陪家人逛公园放松心情。',
        publishedAt: nowIso,
      },
      tier3Src
    );
    assert.ok(!passesTierGate(lowSignal, t3), `Expected low-signal Tier 3 post to be rejected < ${t3}, got avg=${lowSignal.avgScore}`);
  });

  // -------------------------------------------------------------------------
  // 5. Personal lens single-source seed + 7-theme perspective matching
  // -------------------------------------------------------------------------
  await check('ensurePersonalSpace seeds personal lens from presets/personal-ai.json and matches all 7 themes', async () => {
    seedMod.ensurePersonalSpace();
    const presetLens = seedMod.loadPersonalLensFromPreset();
    const seededLens = dbMod.getLensByOrg(seedMod.PERSONAL_ORG_ID);
    assert.ok(seededLens, 'lens-personal-ai must exist');
    assert.deepEqual(seededLens!.keywords, presetLens.keywords, 'seeded personal lens keywords must match preset');
    assert.deepEqual(seededLens!.entities, presetLens.entities, 'seeded personal lens entities must match preset');
    assert.deepEqual(seededLens!.redlineKeywords, presetLens.redlineKeywords, 'seeded personal lens redlines must match preset');

    const db = dbMod.getDb();
    const themeEvents: Array<{ id: string; label: string; category: string; title: string; summary: string; entities: string[] }> = [
      {
        id: 'evt-test-t1',
        label: 'T1 Token治理',
        category: 'T1·Token治理/成本',
        title: 'xAI: Grok 4 Mini',
        summary: '定价 输入 $0.30/M · 输出 $1.20/M · 上下文 128K',
        entities: ['OpenRouter', '模型定价'],
      },
      {
        id: 'evt-test-t2',
        label: 'T2 Harness/RSI',
        category: 'T2·Harness/RSI',
        title: 'Recursive Self-Improvement for Coding Agent Harnesses',
        summary: 'Loop engineering benchmarks with Codex and MCP.',
        entities: ['Harness', 'RSI', 'Codex'],
      },
      {
        id: 'evt-test-t3-jewelry',
        label: 'T3 珠宝 2D→3D',
        category: '多模态与创意生成',
        title: '珠宝 2D→3D 工厂起版工作流：Hunyuan3D 材质网格对比',
        summary: '针对古法金产品图与虚拟试戴场景的 3D 生成评测。',
        entities: ['珠宝', '2D→3D', 'Hunyuan3D'],
      },
      {
        id: 'evt-test-t4-ontology',
        label: 'T4 企业 Ontology / Obsidian PKM',
        category: '中文技术媒体',
        title: 'Palantir Ontology 与 Obsidian PKM 双线知识库实践',
        summary: '企业语义层知识中台与个人 RAG 情报系统架构对比。',
        entities: ['Palantir', 'Ontology', 'Obsidian', 'PKM'],
      },
      {
        id: 'evt-test-t5-voice',
        label: 'T5 智能客服 / Voice AI 评测',
        category: '中文技术媒体',
        title: '呼叫中心智能客服转人工优化与 Voice AI 语音质检评测',
        summary: '对比 ASR/TTS 延迟与 Udesk 对话评测指标。',
        entities: ['智能客服', 'Voice AI', 'Udesk'],
      },
      {
        id: 'evt-test-t6-quant',
        label: 'T6 A股量化',
        category: 'T5·A股量化',
        title: 'A股多因子回测框架：qlib 与 akshare 前复权数据校验',
        summary: '横截面因子IC与程序化交易过拟合控制。',
        entities: ['A股', 'qlib', 'akshare'],
      },
      {
        id: 'evt-test-t7-opc',
        label: 'T7 OPC / AI 出海',
        category: 'T3·OPC/出海',
        title: '一人公司 OPC 实操：独立产品 AI 出海与订阅增长复盘',
        summary: 'Solo founder micro-SaaS reaches $30k MRR on Product Hunt.',
        entities: ['OPC', 'Product Hunt'],
      },
    ];

    for (const te of themeEvents) {
      db.prepare(`
        INSERT INTO events (id, tenant_scope, title, summary, category, entities_json, global_heat, participant_count, sentiment, first_seen_at, last_updated_at)
        VALUES (?, '__global__', ?, ?, ?, ?, 82.0, 1, 'positive', ?, ?)
      `).run(te.id, te.title, te.summary, te.category, JSON.stringify(te.entities), nowIso, nowIso);

      const ev: EventItem = {
        id: te.id,
        tenantScope: '__global__',
        title: te.title,
        summary: te.summary,
        category: te.category,
        entities: te.entities,
        globalHeat: 82.0,
        participantCount: 1,
        sentiment: 'positive',
        firstSeenAt: nowIso,
        lastUpdatedAt: nowIso,
        articles: [],
      };
      const created = await generatePerspectivesForEvent(ev, [seedMod.PERSONAL_ORG_ID]);
      assert.equal(created, 1, `Expected personal lens to generate perspective for ${te.label}`);
    }

    // Off-topic noise event (without 'AI' in category) must be skipped by personal lens
    const noiseEv: EventItem = {
      id: 'evt-test-noise',
      tenantScope: '__global__',
      title: 'Vue3 响应式源码解析与 CSS 居中布局面试题',
      summary: '前端八股文：Flex 与 Grid 常见布局细节整理。',
      category: 'T5·A股量化',
      entities: ['前端'],
      globalHeat: 75.0,
      participantCount: 1,
      sentiment: 'neutral',
      firstSeenAt: nowIso,
      lastUpdatedAt: nowIso,
      articles: [],
    };
    db.prepare(`
      INSERT INTO events (id, tenant_scope, title, summary, category, entities_json, global_heat, participant_count, sentiment, first_seen_at, last_updated_at)
      VALUES (?, '__global__', ?, ?, ?, ?, 75.0, 1, 'neutral', ?, ?)
    `).run(noiseEv.id, noiseEv.title, noiseEv.summary, noiseEv.category, JSON.stringify(noiseEv.entities), nowIso, nowIso);
    const noiseCreated = await generatePerspectivesForEvent(noiseEv, [seedMod.PERSONAL_ORG_ID]);
    assert.equal(noiseCreated, 0, 'Off-topic frontend noise event must be skipped by personal lens');
  });

  // -------------------------------------------------------------------------
  // 6. PostgreSQL RLS schema parity check
  // -------------------------------------------------------------------------
  await check('db/postgres_rls_schema.sql stays in sync with SQLite sources/event_articles columns, indexes & idempotent RLS', () => {
    const pgSql = fs.readFileSync(path.join(process.cwd(), 'db', 'postgres_rls_schema.sql'), 'utf8');

    // New sources columns in CREATE TABLE + idempotent ALTER TABLE
    for (const col of ['url_canon', 'topic', 'tags', 'language', 'review_required', 'preset_managed']) {
      assert.ok(
        new RegExp(`ALTER TABLE sources ADD COLUMN IF NOT EXISTS ${col}\\b`).test(pgSql),
        `PG schema missing idempotent ALTER TABLE sources ADD COLUMN IF NOT EXISTS ${col}`
      );
    }
    // New event_articles columns in CREATE TABLE + idempotent ALTER TABLE
    for (const col of ['url_canon', 'title_hash', 'canonical_id']) {
      assert.ok(
        new RegExp(`ALTER TABLE event_articles ADD COLUMN IF NOT EXISTS ${col}\\b`).test(pgSql),
        `PG schema missing idempotent ALTER TABLE event_articles ADD COLUMN IF NOT EXISTS ${col}`
      );
    }
    // Dedupe & source indexes
    for (const idx of [
      'idx_pg_sources_url_canon',
      'idx_pg_sources_preset_managed',
      'idx_pg_event_articles_url_canon',
      'idx_pg_event_articles_canonical',
      'idx_pg_event_articles_title_hash',
    ]) {
      assert.ok(pgSql.includes(`CREATE INDEX IF NOT EXISTS ${idx}`), `PG schema missing index ${idx}`);
    }
    // RLS tables have ENABLE ROW LEVEL SECURITY + DROP POLICY IF EXISTS + CREATE POLICY
    for (const [table, policy] of [
      ['tenants', 'tenant_isolation_tenants'],
      ['organizations', 'tenant_isolation_orgs'],
      ['lenses', 'tenant_isolation_lenses'],
      ['sources', 'tenant_or_global_sources'],
      ['events', 'tenant_or_global_events'],
      ['event_articles', 'tenant_or_global_event_articles'],
      ['org_perspectives', 'tenant_isolation_perspectives'],
      ['push_channels', 'tenant_isolation_push'],
      ['push_logs', 'tenant_isolation_push_logs'],
    ]) {
      assert.ok(pgSql.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`), `Missing RLS enable for ${table}`);
      assert.ok(pgSql.includes(`DROP POLICY IF EXISTS ${policy} ON ${table};`), `Missing idempotent DROP POLICY for ${policy}`);
      assert.ok(pgSql.includes(`CREATE POLICY ${policy} ON ${table}`), `Missing CREATE POLICY for ${policy}`);
    }
  });

  console.log(`\nALL ${passed} SCORING/LENS/PG-SCHEMA CHECKS PASSED`);
}

run()
  .catch((err) => {
    console.error('SCORING TEST FAILED:', err);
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
