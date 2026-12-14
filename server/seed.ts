import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getAppSetting, getDb, setAppSetting } from './db.ts';
import type { WorkspaceModeState } from './types.ts';
import { canonicalizeUrl, sha1Hex } from './engine/dedupe.ts';

export const PERSONAL_TENANT_ID = 'tenant-personal';
export const PERSONAL_ORG_ID = 'org-personal-main';
export const DEMO_TENANT_ID = 'tenant-ctf';

const DEMO_ONLY_EVENT_IDS = [
  'evt-gold-surge',
  'evt-redline-livestream',
  'evt-competitor-laopu',
  'evt-gba-tourism',
];

const SOURCE_ID_RE = /^src-[a-z0-9-]{2,60}$/;

function hoursAgo(h: number): string {
  return new Date(Date.now() - h * 3600 * 1000).toISOString();
}

export interface GlobalSourceSeed {
  id: string;
  name: string;
  url: string;
  urlCanon: string;
  connectorType: 'rss' | 'web' | 'api';
  category: string;
  tier: 1 | 2 | 3;
  notes: string;
  enabled: boolean;
  tags: string[];
  topic: string;
  language: string;
  reviewRequired: boolean;
}

export const PERSONAL_PRESET_RELATIVE_PATH = path.join('presets', 'personal-ai.json');

/**
 * Single source of truth for the default global source pack: presets/personal-ai.json sharedSources.
 * seed.ts no longer keeps a second hardcoded copy, so editing the preset can never be undone by
 * re-seeding on "switch to pure personal mode".
 */
export function loadGlobalSourcesFromPersonalPreset(): GlobalSourceSeed[] {
  const presetPath = path.join(process.cwd(), PERSONAL_PRESET_RELATIVE_PATH);
  const raw = JSON.parse(fs.readFileSync(presetPath, 'utf8')) as {
    sharedSources?: Array<Record<string, unknown>>;
  };
  const sources = Array.isArray(raw.sharedSources) ? raw.sharedSources : [];
  return sources
    .filter((s) => s && typeof s.url === 'string' && (s.scope === undefined || s.scope === 'global'))
    .map((s) => {
      const url = String(s.url);
      const urlCanon = canonicalizeUrl(url);
      const connectorType: GlobalSourceSeed['connectorType'] =
        s.connectorType === 'rss' || s.connectorType === 'web' || s.connectorType === 'api' ? s.connectorType : 'rss';
      const tier: GlobalSourceSeed['tier'] = s.tier === 1 || s.tier === 2 || s.tier === 3 ? s.tier : 2;
      return {
        id: typeof s.id === 'string' && SOURCE_ID_RE.test(s.id) ? s.id : `src-global-${sha1Hex(urlCanon).slice(0, 10)}`,
        name: String(s.name || url),
        url,
        urlCanon,
        connectorType,
        category: String(s.category || '未分类'),
        tier,
        notes: typeof s.notes === 'string' ? s.notes : '',
        enabled: s.enabled !== false,
        tags: Array.isArray(s.tags) ? s.tags.map((t) => String(t)) : [],
        topic: typeof s.topic === 'string' ? s.topic : '',
        language: typeof s.language === 'string' ? s.language : '',
        reviewRequired: Boolean(s.reviewRequired),
      };
    });
}

export interface PersonalLensSeed {
  name: string;
  description: string;
  keywords: string[];
  entities: string[];
  redlineKeywords: string[];
  tier1Threshold: number;
  tier2Threshold: number;
  tier3Threshold: number;
  promptStandard: string;
  perspectivePrompt: string;
  alphaGlobalHeat: number;
  betaRelevance: number;
}

/**
 * Reads the default personal lens from presets/personal-ai.json so seed.ts and the built-in
 * personal preset stay in sync (single source of truth for keywords/entities/redlines/thresholds).
 */
export function loadPersonalLensFromPreset(): PersonalLensSeed {
  const presetPath = path.join(process.cwd(), PERSONAL_PRESET_RELATIVE_PATH);
  const raw = JSON.parse(fs.readFileSync(presetPath, 'utf8')) as {
    roles?: Array<{ key?: string; lens?: Partial<PersonalLensSeed> }>;
  };
  const role = raw.roles?.find((r) => r.key === 'personal-researcher') || raw.roles?.[0];
  const lens = role?.lens || {};
  return {
    name: typeof lens.name === 'string' && lens.name.trim() ? lens.name : '个人 AI 实战与 7 大主题雷达滤镜',
    description:
      typeof lens.description === 'string'
        ? lens.description
        : 'Tier 1 官方一手门槛 60 分、Tier 2 聚合社区门槛 76 分；过滤泛资讯噪音',
    keywords: Array.isArray(lens.keywords) ? lens.keywords.map(String) : ['AI', 'Agent', 'LLM', 'MCP'],
    entities: Array.isArray(lens.entities) ? lens.entities.map(String) : ['OpenAI', 'Anthropic', 'OpenRouter'],
    redlineKeywords: Array.isArray(lens.redlineKeywords)
      ? lens.redlineKeywords.map(String)
      : ['重大安全漏洞', 'API停服', '开源协议变更', '供应链投毒'],
    tier1Threshold: typeof lens.tier1Threshold === 'number' ? lens.tier1Threshold : 60,
    tier2Threshold: typeof lens.tier2Threshold === 'number' ? lens.tier2Threshold : 76,
    tier3Threshold: typeof lens.tier3Threshold === 'number' ? lens.tier3Threshold : 80,
    promptStandard:
      typeof lens.promptStandard === 'string'
        ? lens.promptStandard
        : '优先收录一手官方技术博客、可用 API/开源权重发布与真实工程基准；过滤营销水文与二手转述。',
    perspectivePrompt:
      typeof lens.perspectivePrompt === 'string'
        ? lens.perspectivePrompt
        : '用“成熟度标签 + 一句话核心结论 + 对个人构建者的可执行建议”输出解读。',
    alphaGlobalHeat: typeof lens.alphaGlobalHeat === 'number' ? lens.alphaGlobalHeat : 0.45,
    betaRelevance: typeof lens.betaRelevance === 'number' ? lens.betaRelevance : 0.55,
  };
}

export function getWorkspaceModeState(): WorkspaceModeState {
  const db = getDb();
  const saved = getAppSetting<{ personalPureMode?: boolean; updatedAt?: string }>('workspace_mode', {
    personalPureMode: false,
  });
  const demoRow = db.prepare('SELECT id FROM tenants WHERE id = ?').get(DEMO_TENANT_ID);
  const tenantsCount = (db.prepare('SELECT COUNT(*) as cnt FROM tenants').get() as { cnt: number }).cnt;
  const personalOnly =
    Boolean(saved.personalPureMode) ||
    (tenantsCount === 1 && Boolean(db.prepare('SELECT id FROM tenants WHERE id = ?').get(PERSONAL_TENANT_ID)));

  return {
    personalPureMode: personalOnly,
    hasDemoTenant: Boolean(demoRow),
    demoTenantId: DEMO_TENANT_ID,
    personalTenantId: PERSONAL_TENANT_ID,
    updatedAt: saved.updatedAt || new Date().toISOString(),
  };
}

export function ensurePersonalSpace(): void {
  const db = getDb();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT OR IGNORE INTO tenants (id, name, type, description, deploy_mode, created_at)
    VALUES (?, ?, 'personal', ?, 'saas', ?)
  `).run(
    PERSONAL_TENANT_ID,
    '我的个人 AI 情报空间',
    '纯净零干扰个人 AI 热点与前沿趋势聚合台，内置 36 个实测一手与社区信源',
    now
  );

  db.prepare(`
    INSERT OR IGNORE INTO organizations (id, tenant_id, parent_id, name, code, role_type, description, inherit_parent_policies)
    VALUES (?, ?, NULL, ?, 'PERSONAL-MAIN', 'personal', ?, 0)
  `).run(
    PERSONAL_ORG_ID,
    PERSONAL_TENANT_ID,
    '个人主工作台 · AI 热点雷达',
    '聚合全球 AI 模型发布、开源项目、Agent 架构与工程实践'
  );

  const personalLens = loadPersonalLensFromPreset();
  db.prepare(`
    INSERT OR IGNORE INTO lenses (
      id, org_id, name, description, keywords_json, entities_json, redline_keywords_json,
      tier1_threshold, tier2_threshold, tier3_threshold, prompt_standard, perspective_prompt,
      alpha_global_heat, beta_relevance
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'lens-personal-ai',
    PERSONAL_ORG_ID,
    personalLens.name,
    personalLens.description,
    JSON.stringify(personalLens.keywords),
    JSON.stringify(personalLens.entities),
    JSON.stringify(personalLens.redlineKeywords),
    personalLens.tier1Threshold,
    personalLens.tier2Threshold,
    personalLens.tier3Threshold,
    personalLens.promptStandard,
    personalLens.perspectivePrompt,
    personalLens.alphaGlobalHeat,
    personalLens.betaRelevance
  );

  // Seed/reconcile global sources from presets/personal-ai.json (single source of truth).
  // Idempotent by url_canon; metadata follows the preset, `enabled` of existing rows is preserved.
  // Preset-managed rows that were removed from the preset are cleaned up so switching to pure
  // personal mode can never resurrect retired sources.
  const presetSources = loadGlobalSourcesFromPersonalPreset();
  const existingGlobal = db
    .prepare("SELECT id, url, url_canon, preset_managed FROM sources WHERE tenant_id = '__global__'")
    .all() as Array<{ id: string; url: string; url_canon: string | null; preset_managed: number }>;
  const byCanon = new Map<string, { id: string }>();
  for (const row of existingGlobal) {
    byCanon.set(row.url_canon || canonicalizeUrl(row.url), { id: row.id });
  }

  const updateGlobal = db.prepare(`
    UPDATE sources SET
      name = ?, url = ?, url_canon = ?, connector_type = ?, category = ?, tier = ?, notes = ?,
      tags_json = ?, topic = ?, language = ?, review_required = ?, preset_managed = 1
    WHERE id = ?
  `);
  const insertGlobal = db.prepare(`
    INSERT OR IGNORE INTO sources (
      id, tenant_id, org_id, name, url, url_canon, connector_type, category, topic, tags_json, language,
      review_required, preset_managed, tier, enabled, last_fetched_at, last_status, item_count, notes
    ) VALUES (?, '__global__', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, 'ready', 0, ?)
  `);

  const keepIds = new Set<string>();
  for (const s of presetSources) {
    const existing = byCanon.get(s.urlCanon);
    if (existing) {
      keepIds.add(existing.id);
      updateGlobal.run(
        s.name,
        s.url,
        s.urlCanon,
        s.connectorType,
        s.category,
        s.tier,
        s.notes,
        JSON.stringify(s.tags),
        s.topic,
        s.language,
        s.reviewRequired ? 1 : 0,
        existing.id
      );
    } else {
      const idTaken = db.prepare('SELECT id FROM sources WHERE id = ?').get(s.id);
      const newId = idTaken ? `src-global-${crypto.randomUUID().slice(0, 8)}` : s.id;
      insertGlobal.run(
        newId,
        s.name,
        s.url,
        s.urlCanon,
        s.connectorType,
        s.category,
        s.topic,
        JSON.stringify(s.tags),
        s.language,
        s.reviewRequired ? 1 : 0,
        s.tier,
        s.enabled ? 1 : 0,
        s.notes
      );
      keepIds.add(newId);
    }
  }
  const keepCanons = new Set(presetSources.map((s) => s.urlCanon));
  const staleManaged = existingGlobal.filter(
    (row) => row.preset_managed && !keepCanons.has(row.url_canon || canonicalizeUrl(row.url))
  );
  for (const row of staleManaged) {
    db.prepare('DELETE FROM sources WHERE id = ?').run(row.id);
  }

  // Seed baseline AI event so first launch has live card structure immediately
  db.prepare(`
    INSERT OR IGNORE INTO events (
      id, tenant_scope, title, summary, category, entities_json, global_heat, participant_count, sentiment, first_seen_at, last_updated_at
    ) VALUES (?, '__global__', ?, ?, ?, ?, 91.8, 3, 'positive', ?, ?)
  `).run(
    'evt-ai-retail-agent',
    '开源推理模型成本再降 60%，MCP 协议成为企业级情报与零售导购 Agent 事实标准',
    '头部开源社区发布新一代 MoE 推理模型，配合 MCP (Model Context Protocol) 标准化工具接入，个人与企业构建私有化知识库与实时情报中枢的边际成本大幅下降。',
    'AI官方一手',
    JSON.stringify(['AI', 'Agent', '开源', 'MCP', '推理成本', 'DeepSeek', 'Qwen', 'OpenAI']),
    hoursAgo(6),
    hoursAgo(1)
  );
  db.prepare(`
    INSERT OR IGNORE INTO event_articles (
      id, event_id, source_id, source_name, source_tier, title, url, snippet, published_at, score_a, score_b, avg_score, passed
    ) VALUES (?, 'evt-ai-retail-agent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    'art-4-1',
    'src-hf-blog',
    'Hugging Face Blog',
    2,
    'Open MoE Reasoning Models Cut Enterprise Inference Cost by 60%',
    'https://huggingface.co/blog',
    '新一代稀疏激活架构在保持代码与分析推理能力的同时，将私有化集群吞吐量提升 2.4 倍。',
    hoursAgo(1),
    93,
    91,
    92
  );
  db.prepare(`
    INSERT OR IGNORE INTO event_articles (
      id, event_id, source_id, source_name, source_tier, title, url, snippet, published_at, score_a, score_b, avg_score, passed
    ) VALUES (?, 'evt-ai-retail-agent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    'art-4-2',
    'src-hn-algolia-api',
    'Hacker News High-Signal API',
    2,
    'Why MCP is Quietly Becoming the USB-C of Enterprise AI Agents',
    'https://news.ycombinator.com/',
    '开发者社区热议 MCP 协议如何让内部情报系统、CRM 与大模型实现标准解耦。',
    hoursAgo(2.5),
    88,
    86,
    87
  );

  db.prepare(`
    INSERT OR IGNORE INTO org_perspectives (
      id, event_id, org_id, lens_id, relevance_score, final_score, is_redline_alert,
      impact_summary, action_advice, feedback, escalated_to_org_id, escalation_note, escalated_at
    ) VALUES (?, 'evt-ai-retail-agent', ?, 'lens-personal-ai', 96, 94.1, 0, ?, ?, 'useful', NULL, NULL, NULL)
  `).run(
    'persp-p-ai',
    PERSONAL_ORG_ID,
    '【个人开发者/架构师视角】MoE 推理降本 + MCP 标准化意味着个人也能以极低成本搭建面向企业的垂直 AI 情报服务。',
    '优先接入标准 MCP Endpoint 与每日飞书卡片，验证高复购情报工作流。'
  );

  db.prepare(`
    INSERT OR IGNORE INTO push_channels (
      id, org_id, platform, name, webhook_url, secret, delivery_mode, title_prefix, enabled, push_daily, push_redline, last_pushed_at, last_push_status
    ) VALUES (?, ?, 'feishu', ?, ?, '', 'prod_multi_group', '', 1, 1, 1, NULL, 'placeholder_ready')
  `).run(
    'push-personal-feishu',
    PERSONAL_ORG_ID,
    '我的个人飞书早报机器人',
    'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-with-your-token'
  );
}

export function seedDemoEnterprise(): void {
  const db = getDb();
  const now = new Date().toISOString();
  ensurePersonalSpace();

  db.prepare(`
    INSERT OR IGNORE INTO tenants (id, name, type, description, deploy_mode, created_at)
    VALUES (?, ?, 'conglomerate', ?, 'private', ?)
  `).run(
    DEMO_TENANT_ID,
    '周大福集团 (企业演示)',
    '大型多元化集团多级组织演示：展示共享事实底座、树状策略继承、跨组织隔离与“一鱼多吃”视角解读',
    now
  );

  const insertOrg = db.prepare(`
    INSERT OR IGNORE INTO organizations (id, tenant_id, parent_id, name, code, role_type, description, inherit_parent_policies)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertOrg.run('org-ctf-hq', DEMO_TENANT_ID, null, '集团总部 · 战略与董办', 'CTF-HQ', 'hq', '集团顶层战略视野：宏观政策、国际金价、资本市场、头部竞品战略与品牌红线舆情总控', 0);
  insertOrg.run('org-ctf-brand', DEMO_TENANT_ID, 'org-ctf-hq', '周大福珠宝 · 品牌与内容营销', 'CTF-BRAND', 'division', '聚焦 GenAI 珠宝创意中心、小红书/抖音爆款趋势、老铺/周生生竞品营销动作及负面口碑预警', 1);
  insertOrg.run('org-ctf-rd', DEMO_TENANT_ID, 'org-ctf-hq', '产品研发与供应链/技术中心', 'CTF-RD', 'department', '聚焦古法金/硬足金轻克重工艺、库存周转预测与贵金属原料供应链', 1);
  insertOrg.run('org-ctf-live', DEMO_TENANT_ID, 'org-ctf-hq', '门店与电商/直播运营', 'CTF-LIVE', 'department', '聚焦门店导购提效、AI 直播录播质检与电商克重合规舆情', 1);

  const insertLens = db.prepare(`
    INSERT OR IGNORE INTO lenses (
      id, org_id, name, description, keywords_json, entities_json, redline_keywords_json,
      tier1_threshold, tier2_threshold, tier3_threshold, prompt_standard, perspective_prompt,
      alpha_global_heat, beta_relevance
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertLens.run(
    'lens-ctf-hq',
    'org-ctf-hq',
    '集团战略与风控全局滤镜',
    '集团总部高管每日必看：宏观经济、金价波动、上市公司业绩、核心竞品战略与品牌红线舆情',
    JSON.stringify(['金价', '黄金', '周大福', '老铺黄金', '周生生', '港股', '消费政策', '大湾区', 'AI', 'Agent', '毛利率']),
    JSON.stringify(['周大福', '老铺黄金', '周生生', '六福珠宝', 'OpenAI', 'DeepMind', '上海黄金交易所']),
    JSON.stringify(['投诉', '热搜', '监管处罚', '克重争议', '假货', '一口价争议', '质检不合格']),
    58, 72, 78,
    '高度关注宏观贵金属定价、竞品财报/单店坪效、政策法规及可能影响上市公司声誉的任何负面舆情。',
    '站在集团董事会/战略部视角，提炼对集团营收、毛利、资本市场估值及风险防控的直接影响与决策建议。',
    0.35, 0.65
  );
  insertLens.run(
    'lens-ctf-brand',
    'org-ctf-brand',
    '珠宝品牌与社媒爆款滤镜',
    '追踪小红书/抖音爆款话题、GenAI 创意短片工具、竞品联名营销与终端口碑',
    JSON.stringify(['小红书', '抖音', '爆款', '古法金', '轻克重', '联名', '非遗', 'FLUX', '视频生成', 'Z世代', '老铺黄金']),
    JSON.stringify(['周大福', '老铺黄金', '周生生', '小红书', '抖音', 'BFL', '故宫联名']),
    JSON.stringify(['避雷', '克重争议', '一口价争议', '直播间翻车', '售后投诉']),
    60, 72, 76,
    '敏锐捕捉社交平台爆款单品、视觉创意新工具与竞品营销打法；继承集团红线词，负面口碑零延迟预警。',
    '站在品牌营销与终端零售部视角，输出爆款成因拆解、小红书/门店联动话术及公关应对动作。',
    0.3, 0.7
  );
  insertLens.run(
    'lens-ctf-rd',
    'org-ctf-rd',
    '珠宝工艺与供应链研发滤镜',
    '关注黄金制造新工艺、轻量化结构、库存周转预测、宝石原料与 AI 架构降本',
    JSON.stringify(['古法金', '硬足金', '5G黄金', '花丝镶嵌', '轻克重', '工艺', '培育钻石', '原料', '供应链', 'Chronos', '开源', 'MCP']),
    JSON.stringify(['古法工艺', '硬足金', '培育钻', '上海黄金交易所', '深圳水贝', 'Hugging Face']),
    JSON.stringify(['环保限产', '原料断供', '专利侵权']),
    58, 72, 78,
    '重点关注材料工艺突破、轻克重高显大结构、库存预测与上游原料价格趋势。',
    '站在产品研发与供应链中心视角，给出工艺升级方向、克重区间建议与供应链备货提示。',
    0.25, 0.75
  );
  insertLens.run(
    'lens-ctf-live',
    'org-ctf-live',
    '门店运营与 AI 直播质检滤镜',
    '关注直营加盟门店导购提效、多模态音视频录播质检与电商克重合规',
    JSON.stringify(['直播', '直播间', '录播质检', '音频', '视频', '门店', '电商', '一口价', '克重', '周大福']),
    JSON.stringify(['周大福', 'OpenAI', '抖音', '小红书', '天猫']),
    JSON.stringify(['直播间翻车', '克重争议', '一口价争议', '虚假宣传', '消协提示']),
    60, 72, 76,
    '优先筛选可用于录播内容质检、门店导购辅助和电商合规排查的可用能力与行业监管动态。',
    '站在门店与电商直播运营视角，给出质检试点流程与一线主播合规话术建议。',
    0.3, 0.7
  );

  // Tenant-scoped sources (real verifiable URLs + clean plugin extension points)
  const insertSource = db.prepare(`
    INSERT OR IGNORE INTO sources (
      id, tenant_id, org_id, name, url, url_canon, connector_type, category, tier, enabled, last_fetched_at, last_status, item_count, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, 'ready', 0, ?)
  `);
  insertSource.run('src-ctf-official-news', DEMO_TENANT_ID, 'org-ctf-hq', '周大福珠宝集团官方新闻中心', 'https://www.ctfjewellerygroup.com/en/Media/news/', canonicalizeUrl('https://www.ctfjewellerygroup.com/en/Media/news/'), 'web', '集团官方动态', 1, '集团总部必看一手源（向下继承至所有下属组织）');
  insertSource.run('src-ctf-hkex', DEMO_TENANT_ID, 'org-ctf-hq', '港交所披露易 · 珠宝与消费同行公告', 'https://www.hkexnews.hk/', canonicalizeUrl('https://www.hkexnews.hk/'), 'web', '资本与竞品', 1, '监控周大福/老铺黄金/周生生/六福财报与重大公告');
  insertSource.run('src-ctf-xhs', DEMO_TENANT_ID, 'org-ctf-brand', '小红书黄金饰品爆款趋势桥接器', 'bridge://social/xiaohongshu?topic=古法金,轻克重,黄金穿搭', canonicalizeUrl('bridge://social/xiaohongshu?topic=古法金,轻克重,黄金穿搭'), 'social_bridge', '社媒舆情', 3, '品牌部专属社媒扩展点（L3 高门槛：需接入外部合规采集插件）');
  insertSource.run('src-ctf-shuibei', DEMO_TENANT_ID, 'org-ctf-rd', '深圳水贝工艺与上游原料指数', 'https://api.internal.ctf-demo/shuibei-craft-index', canonicalizeUrl('https://api.internal.ctf-demo/shuibei-craft-index'), 'internal', '工艺与供应链', 1, '研发中心专属私有信源扩展点：仅研发与授权组织可见');

  // Demo Events & Articles
  const insertEvent = db.prepare(`
    INSERT OR IGNORE INTO events (
      id, tenant_scope, title, summary, category, entities_json, global_heat, participant_count, sentiment, first_seen_at, last_updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertArticle = db.prepare(`
    INSERT OR IGNORE INTO event_articles (
      id, event_id, source_id, source_name, source_tier, title, url, snippet, published_at, score_a, score_b, avg_score, passed
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);

  insertEvent.run(
    'evt-gold-surge',
    '__global__',
    '国际现货金价创历史新高，轻克重“古法硬足金”在小红书引发换购与爆款潮',
    '国际现货金价与上海金同步突破历史高位。终端消费呈现“克重轻量化、设计高端化”分化：2-5克硬足金与古法轻克重挂坠近48小时讨论度环比飙升210%。',
    '贵金属与消费',
    JSON.stringify(['国际金价', '上海黄金交易所', '古法金', '硬足金', '轻克重', '小红书', '周大福']),
    94.6, 4, 'neutral', hoursAgo(5), hoursAgo(0.5)
  );
  insertArticle.run('art-1-1', 'evt-gold-surge', 'src-ctf-official-news', '周大福珠宝集团官方新闻中心', 1, '现货金价高位运行，轻克重高工艺产品需求持续攀升', 'https://www.ctfjewellerygroup.com/en/Media/news/', '原料成本抬升背景下，高工艺溢价轻克重产品展现更强毛利韧性。', hoursAgo(0.5), 92, 90, 91);
  insertArticle.run('art-1-2', 'evt-gold-surge', 'src-qbitai', '量子位 QbitAI', 2, '高金价与 GenAI 创意共振：珠宝轻克重新品快速测款趋势观察', 'https://www.qbitai.com/', '多家头部消费品牌正结合 GenAI 视觉创意加速轻克重古法新品测款。', hoursAgo(2), 86, 84, 85);

  insertEvent.run(
    'evt-redline-livestream',
    DEMO_TENANT_ID,
    '行业直播间“一口价黄金未显著标注克重”再登微博热搜，消协发布专项提示',
    '多家媒体及消协通报部分珠宝品牌线上直播间存在“一口价”金饰克重标注不清争议，行业合规排查风险显著上升。',
    '行业舆情与合规',
    JSON.stringify(['一口价争议', '克重争议', '直播间', '热搜', '投诉', '周大福', '珠宝行业']),
    89.2, 3, 'negative', hoursAgo(3), hoursAgo(0.3)
  );
  insertArticle.run('art-2-1', 'evt-redline-livestream', 'src-ctf-hkex', '港交所披露易 · 珠宝与消费同行公告', 1, '行业合规风向：零售珠宝透明定价与标签规范纳入重点抽检', 'https://www.hkexnews.hk/', '监管趋严背景下，头部上市珠宝企业的门店及线上自播合规话术面临全面自查。', hoursAgo(0.3), 90, 88, 89);

  insertEvent.run(
    'evt-competitor-laopu',
    '__global__',
    '高端古法金赛道加速分化：老铺黄金单店坪效领跑，竞品加码非遗花丝联名',
    '最新渠道调研显示，高端古法黄金在头部重奢商场保持高客单与排队效应，港资同行加速推进非遗花丝镶嵌与博物馆级 IP 联名。',
    '竞品战略与设计',
    JSON.stringify(['老铺黄金', '古法金', '花丝镶嵌', '非遗', '联名', '周生生', '港股']),
    82.4, 3, 'neutral', hoursAgo(9), hoursAgo(2)
  );
  insertArticle.run('art-3-1', 'evt-competitor-laopu', 'src-ctf-hkex', '港交所披露易 · 珠宝与消费同行公告', 1, '券商重奢消费跟踪：高端古法黄金门店坪效同比领跑大盘', 'https://www.hkexnews.hk/', '高净值客群对东方美学与收藏级工艺的支付意愿持续走强。', hoursAgo(2), 88, 89, 88.5);

  // Multi-role perspectives
  const insertPersp = db.prepare(`
    INSERT OR IGNORE INTO org_perspectives (
      id, event_id, org_id, lens_id, relevance_score, final_score, is_redline_alert,
      impact_summary, action_advice, feedback, escalated_to_org_id, escalation_note, escalated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)
  `);
  insertPersp.run('persp-hq-gold', 'evt-gold-surge', 'org-ctf-hq', 'lens-ctf-hq', 95, 94.9, 0, '【战略与董办】金价高位压制大克重素金周转，轻克重高工艺产品毛利率更高，有效对冲原料波动。', '复核黄金借贷套保比例，并在业绩沟通中突出高毛利工艺品类占比提升。');
  insertPersp.run('persp-brand-gold', 'evt-gold-surge', 'org-ctf-brand', 'lens-ctf-brand', 98, 97.0, 0, '【品牌与内容营销】小红书 2000-4000 元轻克重古法吊坠叠戴热度暴涨 210%，年轻客群审美支付意愿强。', '48小时内联动 KOC 推轻克重传承/MONOLOGUE 叠戴内容，下发门店显大款导购话术。');
  insertPersp.run('persp-rd-gold', 'evt-gold-surge', 'org-ctf-rd', 'lens-ctf-rd', 94, 94.2, 0, '【产品研发与供应链】上游硬足金空心电铸排期拉长至 3 周，“硬足金+古法磨砂”成轻克重关键工艺。', '锁定 2.5g-4.5g 甜点克重段开模排期，提前评估电铸良率与防变形结构。');
  insertPersp.run('persp-hq-redline', 'evt-redline-livestream', 'org-ctf-hq', 'lens-ctf-hq', 96, 99.5, 1, '【集团风控红线预警】命中全局红线词“一口价争议 / 克重争议 / 热搜”，行业消协点名易波及头部声誉。', '立即启动公关与电商联合排查：确认旗舰店与达人直播间克重与工费展示完全合规。');
  insertPersp.run('persp-brand-redline', 'evt-redline-livestream', 'org-ctf-brand', 'lens-ctf-brand', 99, 99.8, 1, '【品牌危机预警 · 继承集团红线】小红书“一口价避雷”话题破千万，一线随时面临集中质询。', '2小时内向全渠道主播与店长同步透明问答口径，准备官方正面科普内容。');
  insertPersp.run('persp-live-redline', 'evt-redline-livestream', 'org-ctf-live', 'lens-ctf-live', 99, 99.7, 1, '【门店与电商直播运营】直播间口播与画面克重标注错位风险飙升，需立刻升级录播质检。', '启动模拟/录播抽检脚本，核查克重展示与口播一致性，杜绝模糊话术。');
  insertPersp.run('persp-hq-laopu', 'evt-competitor-laopu', 'org-ctf-hq', 'lens-ctf-hq', 91, 88.0, 0, '【集团战略】高端重奢商场古法金呈现高溢价与高坪效特征，资本市场给予更高估值倍数。', '评估核心一线重奢商场“传承高端形象店/私享空间”的升级节奏。');
  insertPersp.run('persp-brand-laopu', 'evt-competitor-laopu', 'org-ctf-brand', 'lens-ctf-brand', 89, 87.0, 0, '【品牌与内容营销】竞品凭“非遗故事+重奢体验”抢占高净值心智。', '强化周大福传承系列非遗大师联名叙事，策划 VIC 高净值会员线下鉴赏沙龙。');
  insertPersp.run('persp-rd-laopu', 'evt-competitor-laopu', 'org-ctf-rd', 'lens-ctf-rd', 92, 89.6, 0, '【研发供应链】精细花丝与高温珐琅资深匠人产能紧缺，高端工艺壁垒显著。', '提前锁定核心大师工作室产能，探索数控初胚+手工精修降本保质方案。');
  insertPersp.run('persp-hq-ai', 'evt-ai-retail-agent', 'org-ctf-hq', 'lens-ctf-hq', 84, 86.7, 0, '【集团数字化】开源推理降本 60% 且 MCP 成熟，私有化部署跨部门情报雷达 ROI 显著提升。', '推进“私有化模型网关 + 飞书多角色日报”试点，优先在战略部与品牌部上线。');

  // Demo Push Channels
  const insertPush = db.prepare(`
    INSERT OR IGNORE INTO push_channels (
      id, org_id, platform, name, webhook_url, secret, delivery_mode, title_prefix, enabled, push_daily, push_redline, last_pushed_at, last_push_status
    ) VALUES (?, ?, ?, ?, ?, '', ?, ?, 1, 1, 1, NULL, 'placeholder_ready')
  `);
  insertPush.run('push-ctf-hq-feishu', 'org-ctf-hq', 'feishu', '周大福集团战略与董办 · 飞书高管早报群', 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-ctf-hq', 'prod_multi_group', '战略与董办');
  insertPush.run('push-ctf-brand-feishu', 'org-ctf-brand', 'feishu', '周大福品牌与内容营销 · 飞书预警群', 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-ctf-brand', 'prod_multi_group', '品牌与内容营销');
  insertPush.run('push-ctf-rd-feishu', 'org-ctf-rd', 'feishu', '产品研发与供应链 · 飞书情报群', 'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-ctf-rd', 'prod_multi_group', '产品研发与供应链');

  setAppSetting('workspace_mode', { personalPureMode: false, updatedAt: now });
}

export function switchToPersonalPureMode(): WorkspaceModeState {
  const db = getDb();
  const now = new Date().toISOString();

  ensurePersonalSpace();

  // Remove enterprise demo seed tenant (cascades orgs, lenses, org_perspectives, push_channels)
  db.prepare('DELETE FROM tenants WHERE id = ?').run(DEMO_TENANT_ID);
  db.prepare('DELETE FROM sources WHERE tenant_id = ?').run(DEMO_TENANT_ID);
  db.prepare('DELETE FROM events WHERE tenant_scope = ?').run(DEMO_TENANT_ID);

  // Remove demo-only non-AI seed events so personal AI feed stays completely pure
  const delEvt = db.prepare('DELETE FROM events WHERE id = ?');
  for (const id of DEMO_ONLY_EVENT_IDS) {
    delEvt.run(id);
  }

  setAppSetting('workspace_mode', { personalPureMode: true, updatedAt: now });
  return getWorkspaceModeState();
}

export function seedIfEmpty(): void {
  const db = getDb();
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM tenants').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  ensurePersonalSpace();
  if (process.env.INITIAL_WORKSPACE_MODE === 'personal') {
    setAppSetting('workspace_mode', { personalPureMode: true, updatedAt: new Date().toISOString() });
  } else {
    seedDemoEnterprise();
  }
}
