import crypto from 'node:crypto';
import {
  getDb,
  getOrganization,
  listAllLenses,
  listOrganizations,
  getLensByOrg,
  listEventsWithArticles,
  listPerspectivesForOrg,
} from '../db.ts';
import type { Source, Lens, EventItem, EnrichedEvent, OrgRoleType } from '../types.ts';
import { crawlSource, type CrawledItem } from './crawler.ts';
import { callLlmJson } from './llm.ts';
import { canonicalizeUrl, computeTitleHash, extractCanonicalId } from './dedupe.ts';

const WINDOW_HOURS = 48;
const HALF_LIFE_HOURS = 24;
// Three-key dedupe: title_hash matches only collapse within this symmetric window (cross-source reposts).
const TITLE_DEDUPE_WINDOW_MS = 7 * 24 * 3600 * 1000;

// Extract meaningful tokens for Chinese + English lightweight similarity clustering
function tokenize(text: string): Set<string> {
  const lower = text.toLowerCase();
  const enWords = lower.match(/[a-z0-9]{3,}/g) || [];
  const zhChars = lower.replace(/[^\u4e00-\u9fa5]/g, '');
  const zhBigrams: string[] = [];
  for (let i = 0; i < zhChars.length - 1; i++) {
    zhBigrams.push(zhChars.slice(i, i + 2));
  }
  return new Set([...enWords, ...zhBigrams]);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter++;
  }
  return inter / (a.size + b.size - inter);
}

// Compute AIHOT-style event heat: unique participants within 48h window + 24h half-life exponential decay
export function computeEventHeat(articles: Array<{ sourceId: string; sourceTier: number; publishedAt: string; avgScore: number }>): {
  globalHeat: number;
  participantCount: number;
} {
  const now = Date.now();
  // Deduplicate by independent sourceId (keep latest timestamp per participant)
  const byParticipant = new Map<string, { tier: number; hoursAgo: number; avgScore: number }>();

  for (const art of articles) {
    const hrs = Math.max(0, (now - Date.parse(art.publishedAt)) / (3600 * 1000));
    if (hrs > WINDOW_HOURS) continue;
    const prev = byParticipant.get(art.sourceId);
    if (!prev || hrs < prev.hoursAgo) {
      byParticipant.set(art.sourceId, { tier: art.sourceTier, hoursAgo: hrs, avgScore: art.avgScore });
    }
  }

  let heatSum = 0;
  for (const p of byParticipant.values()) {
    const tierWeight = p.tier === 1 ? 1.25 : p.tier === 2 ? 1.0 : 0.8;
    const decay = Math.pow(0.5, p.hoursAgo / HALF_LIFE_HOURS);
    heatSum += (p.avgScore * 0.45 + 18) * tierWeight * decay;
  }

  // Normalize gently into a clean 0-99.9 display scale
  const participantCount = byParticipant.size;
  const normalized = Math.min(99.5, Number((heatSum * (participantCount >= 2 ? 1 : 0.72)).toFixed(1)));
  return { globalHeat: normalized, participantCount };
}

export const HIGH_SIGNAL_TERMS: readonly string[] = [
  // Core AI & Model Ecosystem (T6)
  'AI', 'GenAI', 'AIGC', 'Agent', 'LLM', 'MCP', 'MoE', 'OpenAI', 'Claude', 'Gemini', 'DeepSeek', 'DeepMind',
  'Qwen', 'Mistral', 'Anthropic', 'Hugging Face', 'GPT', 'Nvidia', 'Chronos', 'Amazon',
  'reasoning', 'multimodal', 'benchmark', '大模型', '多模态', '智能体', '开源权重', '模型发布', '推理',
  // T1: Token governance / dynamic routing / LLM cost economics
  'OpenRouter', 'Artificial Analysis', 'prompt caching', 'semantic cache', 'model routing', 'LLM routing',
  'token cost', 'token routing', 'token economics', 'token governance', 'context compression',
  'API pricing', 'model pricing', 'rate limit',
  'Token治理', 'Token成本', 'Token券', '算力券', '提示词缓存', '语义缓存', '模型路由', '动态路由',
  '上下文压缩', '推理成本', '模型定价', 'API定价', '共享配额',
  // T2: Agent Harness / RSI / Multi-Agent orchestration
  'Harness', 'RSI', 'self-improvement', 'autoresearch', 'loop engineering', 'Codex', 'Hermes', 'DSH',
  'arXiv', 'Smol AI', 'agent eval', 'multi-agent',
  '递归自我改进', '多Agent', 'Agent编排', '负迁移', '自动研究', '工程基准',
  // T4-Jewelry: Jewelry 2D->3D / AIGC & Retail
  'FLUX', 'BFL', 'image-to-3D', '2D-to-3D', '2D→3D', 'text-to-3D', '3D mesh', '3D generation', 'PBR',
  'TRELLIS', 'Hunyuan3D', 'TripoSG', 'AuraStudio',
  '珠宝', '金价', '黄金', '古法金', '硬足金', '周大福', '老铺', '小红书', '水贝',
  '3D生成', '产品图', '虚拟试戴', '珠宝设计', '工厂起版',
  // T4-Enterprise & T7: Enterprise Ontology / Obsidian PKM / Intel systems
  'Ontology', 'Palantir', 'OSDK', 'Foundry', 'WeKnora', 'AIIA', 'Obsidian', 'PKM', 'RAG',
  'knowledge graph', 'MindStack', 'HotAI',
  '本体论', '本体智能', '语义层', '语义工程', '知识图谱', '知识库', '知识中台', '情报系统', '个人知识', '腾讯乐享',
  // T4-Service: Intelligent Customer Service / Voice AI evaluation
  'Voice AI', 'voice agent', 'voice eval', 'CallCenter', 'call center', 'contact center',
  'ASR', 'TTS', 'STT', 'Udesk', 'barge-in', 'realtime voice', 'speech-to-speech',
  '智能客服', '呼叫中心', '转人工', '语音质检', '对话评测', '客服评测', '客服质检', '直播质检', '录播质检', 'AI外呼',
  '语音合成', '语音识别',
  // T5: A-share AI Quant
  'qlib', 'akshare', 'RD-Agent', 'AlphaPilot', 'backtest', 'quant', 'quantitative', 'ICIR',
  '量化', '多因子', '因子IC', '因子挖掘', '回测', '横截面', '过拟合', '前复权', '未来函数',
  '程序化交易', 'A股', '两融', '龙虎榜', '上交所', '深交所', '中证协', '聚宽',
  // T3: OPC / One-person company / AI overseas indie startups
  'OPC', 'OneBoss', 'indie hacker', 'solo founder', 'micro-SaaS', 'Product Hunt', 'Appfigures', 'Sensor Tower',
  'CalAI', 'GoTall', 'AI SaaS', 'MRR', 'ARR',
  '一人公司', '超级个体', '数字员工', '独立开发', '独立产品', 'AI出海', '应用出海', '订阅增长', '跨境电商', '应用榜单', '个人IP',
  // Enterprise demo compatibility
  '大湾区', '酒店',
];

// Auxiliary generic terms only add half-weight and are capped when no strong domain term matches,
// preventing generic dev/lifestyle RSS posts (e.g. "Vue3 发布", "pet video editor") from leaking past Tier 2.
export const AUXILIARY_SIGNAL_TERMS: readonly string[] = [
  '开源', 'API', 'model', 'release', 'video', 'audio', 'token', 'pricing', 'eval', 'workflow',
  '3D', 'CAD', 'SaaS', '发布', '突破', '财报', '政策', '定价', '配额', '缓存', '路由',
  '评测', '基准', '材质', '试戴', '起版', '本体', '信源', '去重', '检索',
  '外呼', '客服', '质检', '因子', '出海', '订阅', '增长', '冷启动',
];

const LOW_SIGNAL_FILLER_PATTERNS: readonly RegExp[] = [
  /\bnot much happened today\b/i,
  /\bno (?:major )?updates? today\b/i,
];

const CJK_RE = /[\u4e00-\u9fa5]/;
const termRegexCache = new Map<string, RegExp>();

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches CJK terms via substring and ASCII terms with alphanumeric boundaries so short acronyms
 * (AI / API / RSI / OPC / ASR / TTS / PKM / RAG) never collide with unrelated words like "daily",
 * "version", "rapid", or "popcorn".
 */
export function matchesSignalTerm(text: string, term: string): boolean {
  const cleaned = term.trim();
  if (!cleaned) return false;
  const lowerText = text.toLowerCase();
  const lowerTerm = cleaned.toLowerCase();
  if (CJK_RE.test(lowerTerm)) {
    return lowerText.includes(lowerTerm);
  }
  let re = termRegexCache.get(lowerTerm);
  if (!re) {
    const endsWithLetter = /[a-z]$/.test(lowerTerm);
    let body: string;
    if (endsWithLetter && lowerTerm.length >= 5 && lowerTerm.endsWith('y')) {
      body = `${escapeRegExp(lowerTerm.slice(0, -1))}(?:y|ies)`;
    } else {
      const escaped = escapeRegExp(lowerTerm);
      const suffix =
        !endsWithLetter
          ? ''
          : lowerTerm.length >= 4
            ? '(?:s|es|d|ed|ing)?'
            : lowerTerm.length === 3 && (lowerTerm === 'api' || lowerTerm === 'llm' || lowerTerm === 'mcp')
              ? 's?'
              : '';
      body = `${escaped}${suffix}`;
    }
    re = new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`);
    termRegexCache.set(lowerTerm, re);
  }
  return re.test(lowerText);
}

/**
 * Broad/general Tier 2 feeds (full-site dev RSS like 掘金 or general launch feeds like Product Hunt)
 * carry much higher off-topic noise than AI-dedicated feeds and require stronger signal corroboration.
 */
export function isBroadTier2Source(source: Source): boolean {
  if (source.tier !== 2) return false;
  const tags = (source.tags || []).map((t) => t.toLowerCase());
  if (tags.includes('全站rss') || tags.includes('product hunt')) return true;
  const url = (source.urlCanon || source.url || '').toLowerCase();
  return url.includes('juejin.cn/rss') || url.includes('producthunt.com/feed');
}

function isStructuredOpenRouterModelItem(item: CrawledItem, source: Source): boolean {
  if (item.canonicalId?.startsWith('or-model:')) return true;
  const srcUrl = (source.urlCanon || source.url || '').toLowerCase();
  return srcUrl.includes('openrouter.ai/api/v1/models') && /定价\s*输入\s*\$/i.test(item.snippet);
}

export function passesTierGate(scored: { scoreA: number; avgScore: number }, threshold: number): boolean {
  return scored.scoreA >= threshold - 4 && scored.avgScore >= threshold;
}

// Default AIHOT tiered thresholds: Tier 1 = 60, Tier 2 = 76, Tier 3 = 80
export const DEFAULT_TIER_THRESHOLDS: Record<1 | 2 | 3, number> = {
  1: 60,
  2: 76,
  3: 80,
};

export function resolveSourceThreshold(source: Source, contextOrgId?: string): number {
  let lens: Lens | null = null;
  if (contextOrgId) {
    lens = getLensByOrg(contextOrgId);
  }
  if (!lens && source.orgId) {
    lens = getLensByOrg(source.orgId);
  }
  if (!lens && source.tenantId !== '__global__') {
    const tenantOrgs = listOrganizations(source.tenantId);
    const rootOrg = tenantOrgs.find((o) => !o.parentId) || tenantOrgs[0];
    if (rootOrg) lens = getLensByOrg(rootOrg.id);
  }
  if (lens) {
    return source.tier === 1
      ? lens.tier1Threshold
      : source.tier === 2
        ? lens.tier2Threshold
        : lens.tier3Threshold;
  }
  return DEFAULT_TIER_THRESHOLDS[source.tier] ?? 76;
}

// Dual independent scoring (LLM when configured, deterministic heuristic fallback otherwise)
export async function dualScoreItem(
  item: CrawledItem,
  source: Source
): Promise<{ scoreA: number; scoreB: number; avgScore: number; entities: string[]; summary: string; sentiment: 'positive' | 'neutral' | 'negative' }> {
  const llmRes = await callLlmJson<{
    scoreA: number;
    scoreB: number;
    summary: string;
    entities: string[];
    sentiment: 'positive' | 'neutral' | 'negative';
  }>(
    '你是资深行业情报编辑。请对输入资讯进行两次独立打分（scoreA侧重新闻价值与一手权威性，scoreB侧重商业/技术影响力，均为0-100），提炼一句中文摘要，提取3-6个实体关键词，并判断情感倾向(positive/neutral/negative)。严格输出JSON。',
    `信源：${source.name} (L${source.tier})\n标题：${item.title}\n摘要：${item.snippet}`,
    'fast'
  );

  if (llmRes && typeof llmRes.scoreA === 'number' && typeof llmRes.scoreB === 'number') {
    const avg = Number(((llmRes.scoreA + llmRes.scoreB) / 2).toFixed(1));
    return {
      scoreA: llmRes.scoreA,
      scoreB: llmRes.scoreB,
      avgScore: avg,
      entities: Array.isArray(llmRes.entities) ? llmRes.entities.slice(0, 6) : [source.category],
      summary: llmRes.summary || item.snippet,
      sentiment: llmRes.sentiment || 'neutral',
    };
  }

  // Heuristic deterministic dual-scoring fallback
  const text = `${item.title} ${item.snippet}`;
  const isBroadTier2 = isBroadTier2Source(source);
  const baseByTier = source.tier === 1 ? 76 : source.tier === 2 ? (isBroadTier2 ? 69 : 71) : 66;

  let strongHits = 0;
  let auxHits = 0;
  const foundEntities: string[] = [];

  for (const term of HIGH_SIGNAL_TERMS) {
    if (matchesSignalTerm(text, term)) {
      strongHits++;
      foundEntities.push(term);
    }
  }
  for (const term of AUXILIARY_SIGNAL_TERMS) {
    if (matchesSignalTerm(text, term)) {
      auxHits++;
      if (!foundEntities.includes(term)) foundEntities.push(term);
    }
  }

  // OpenRouter Models API Adapter E2 already filters to recently created models with structured pricing.
  if (isStructuredOpenRouterModelItem(item, source)) {
    if (!foundEntities.includes('OpenRouter')) {
      strongHits++;
      foundEntities.unshift('OpenRouter');
    }
    if (!foundEntities.includes('模型定价')) {
      strongHits++;
      foundEntities.push('模型定价');
    }
  }

  // Without at least one strong domain term, cap auxiliary contribution at 0.5 so generic posts
  // ("Vue3 开源发布", "pet video editor") cannot stack generic words to slip past Tier 2=76.
  const effectiveHits = strongHits > 0 ? strongHits + Math.min(2, auxHits * 0.5) : Math.min(0.5, auxHits * 0.5);

  let scoreA = Math.min(96, baseByTier + effectiveHits * 4 + (item.snippet.length > 60 ? 4 : 0));
  let scoreB = Math.min(95, baseByTier + effectiveHits * 3.5 + (source.tier === 1 ? 3 : 1));

  // Filter low-content filler posts (e.g. smol.ai "not much happened today") on Tier 2/3.
  if (source.tier >= 2 && LOW_SIGNAL_FILLER_PATTERNS.some((re) => re.test(text))) {
    scoreA = Math.min(scoreA, 68);
    scoreB = Math.min(scoreB, 68);
  }
  const negWords = ['争议', '投诉', '避雷', '暴跌', '漏洞', '处罚', '风险', 'breach', 'outage'];
  const posWords = ['新高', '增长', '开源', '突破', '降本', '发布', 'launch', 'record'];
  const sentiment: 'positive' | 'neutral' | 'negative' = negWords.some((w) => text.includes(w))
    ? 'negative'
    : posWords.some((w) => text.toLowerCase().includes(w))
      ? 'positive'
      : 'neutral';

  return {
    scoreA: Number(scoreA.toFixed(1)),
    scoreB: Number(scoreB.toFixed(1)),
    avgScore: Number(((scoreA + scoreB) / 2).toFixed(1)),
    entities: foundEntities.length > 0 ? foundEntities.slice(0, 6) : [source.category, source.name.split(' ')[0]],
    summary: item.snippet.length > 15 ? item.snippet : item.title,
    sentiment,
  };
}

// Compute effective redline & keywords with parent org policy inheritance
export function getEffectiveLensPolicy(orgId: string): {
  lens: Lens;
  inheritedRedlines: string[];
  parentOrgName: string | null;
} | null {
  const lens = getLensByOrg(orgId);
  if (!lens) return null;
  const allOrgs = listOrganizations();
  const org = allOrgs.find((o) => o.id === orgId);
  let inheritedRedlines: string[] = [];
  let parentOrgName: string | null = null;

  if (org && org.inheritParentPolicies && org.parentId) {
    const parentOrg = allOrgs.find((o) => o.id === org.parentId);
    const parentLens = getLensByOrg(org.parentId);
    if (parentOrg && parentLens) {
      inheritedRedlines = parentLens.redlineKeywords;
      parentOrgName = parentOrg.name;
    }
  }
  return { lens, inheritedRedlines, parentOrgName };
}

export async function generatePerspectivesForEvent(
  event: EventItem,
  targetOrgIds?: string[]
): Promise<number> {
  const db = getDb();
  const allOrgs = listOrganizations();
  const targetSet = targetOrgIds ? new Set(targetOrgIds) : null;
  const orgs = targetSet ? allOrgs.filter((o) => targetSet.has(o.id)) : allOrgs;
  const lenses = listAllLenses();
  let createdCount = 0;

  // Match keywords/entities against event content + extracted entities (not source category labels
  // like "T5·A股量化" or "T3·OPC/出海", which would otherwise match off-topic posts from broad feeds).
  const eventText = `${event.title} ${event.summary} ${event.entities.join(' ')}`.toLowerCase();

  for (const org of orgs) {
    // Respect tenant scope isolation: private tenant events only go to that tenant's orgs!
    if (event.tenantScope !== '__global__' && event.tenantScope !== org.tenantId) {
      continue;
    }
    const lens = lenses.find((l) => l.orgId === org.id);
    if (!lens) continue;

    const effective = getEffectiveLensPolicy(org.id);
    const allRedlines = Array.from(new Set([...lens.redlineKeywords, ...(effective?.inheritedRedlines || [])]));

    // Check keyword/entity overlap (boundary-safe for ASCII acronyms, substring for CJK)
    const kwHits = lens.keywords.filter((k) => matchesSignalTerm(eventText, k));
    const entHits = lens.entities.filter((e) => matchesSignalTerm(eventText, e));
    const redlineHits = allRedlines.filter((r) => matchesSignalTerm(eventText, r));

    const relevanceRaw = Math.min(99, kwHits.length * 16 + entHits.length * 22 + redlineHits.length * 30 + (event.category.includes('AI') && org.roleType === 'personal' ? 28 : 0));

    // Skip irrelevant events so sub-orgs stay cleanly isolated (e.g., Hotel org skips gold craft news)
    if (relevanceRaw < 24 && redlineHits.length === 0) continue;

    const isRedline = redlineHits.length > 0;
    const urgencyBoost = isRedline ? 18 : 0;
    const finalScore = Math.min(
      99.9,
      Number((lens.alphaGlobalHeat * event.globalHeat + lens.betaRelevance * relevanceRaw + urgencyBoost).toFixed(1))
    );

    // Optional LLM role-specific interpretation
    const llmView = await callLlmJson<{ impactSummary: string; actionAdvice: string }>(
      `你是服务于【${org.name}】的情报分析师。评审要求：${lens.perspectivePrompt}。请严格返回JSON: {"impactSummary":"...", "actionAdvice":"..."}`,
      `事件标题：${event.title}\n事实摘要：${event.summary}\n命中关键词：${[...kwHits, ...entHits].join(', ')}\n红线命中：${redlineHits.join(', ') || '无'}`,
      'strong'
    );

    const matchedDesc = [...entHits, ...kwHits].slice(0, 4).join('、') || event.category;
    const impactSummary =
      llmView?.impactSummary ||
      (isRedline
        ? `【${org.name} · 红线预警】命中红线规则（${redlineHits.join('、')}）。事件已进入多源发酵期，需立即核查对本组织业务与声誉的直接波及。`
        : `【${org.name}视角】该事件高度关联本组织关注主题（${matchedDesc}），综合全网热度 ${event.globalHeat} 与业务相关性 ${relevanceRaw}，具备明确跟进价值。`);

    const actionAdvice =
      llmView?.actionAdvice ||
      (isRedline
        ? `建议立即通知 ${org.name} 负责人复核风险口径，并在必要时点击“上报上级组织”联动处置。`
        : `建议结合「${lens.name}」标准持续追踪该事件后续进展，纳入本周例会/日报重点议题。`);

    const existing = db
      .prepare('SELECT id FROM org_perspectives WHERE event_id = ? AND org_id = ?')
      .get(event.id, org.id) as { id: string } | undefined;

    if (existing) {
      db.prepare(`
        UPDATE org_perspectives
        SET relevance_score = ?, final_score = ?, is_redline_alert = ?, impact_summary = ?, action_advice = ?
        WHERE id = ?
      `).run(relevanceRaw, finalScore, isRedline ? 1 : 0, impactSummary, actionAdvice, existing.id);
    } else {
      db.prepare(`
        INSERT INTO org_perspectives (
          id, event_id, org_id, lens_id, relevance_score, final_score, is_redline_alert, impact_summary, action_advice
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        `persp-${crypto.randomUUID().slice(0, 8)}`,
        event.id,
        org.id,
        lens.id,
        relevanceRaw,
        finalScore,
        isRedline ? 1 : 0,
        impactSummary,
        actionAdvice
      );
      createdCount++;
    }
  }

  return createdCount;
}

export function getEnrichedEventsForOrg(orgId: string): EnrichedEvent[] {
  const org = getOrganization(orgId);
  if (!org) return [];

  const allOrgs = listOrganizations(org.tenantId);
  const allEvents = listEventsWithArticles(org.tenantId);
  const myPerspectives = listPerspectivesForOrg(orgId);
  const db = getDb();

  const siblingStmt = db.prepare(`
    SELECT p.org_id, o.name as org_name, o.role_type, p.relevance_score, p.is_redline_alert, p.impact_summary, p.action_advice
    FROM org_perspectives p
    JOIN organizations o ON o.id = p.org_id
    WHERE p.event_id = ? AND o.tenant_id = ?
    ORDER BY o.parent_id IS NOT NULL ASC, p.relevance_score DESC
  `);

  const byEventId = new Map(allEvents.map((e) => [e.id, e]));
  const seenEvents = new Set<string>();
  const enriched: EnrichedEvent[] = [];

  for (const p of myPerspectives) {
    const ev = byEventId.get(p.eventId);
    if (!ev || seenEvents.has(ev.id)) continue;
    seenEvents.add(ev.id);

    const siblings =
      allOrgs.length > 1
        ? (siblingStmt.all(ev.id, org.tenantId) as Record<string, unknown>[]).map((s) => ({
            orgId: String(s.org_id),
            orgName: String(s.org_name),
            roleType: s.role_type as OrgRoleType,
            relevanceScore: Number(s.relevance_score),
            isRedlineAlert: Boolean(s.is_redline_alert),
            impactSummary: String(s.impact_summary),
            actionAdvice: String(s.action_advice),
          }))
        : undefined;

    enriched.push({
      ...ev,
      perspective: p,
      siblingPerspectives: siblings,
    });
  }

  return enriched.sort((a, b) => {
    if (a.perspective.isRedlineAlert !== b.perspective.isRedlineAlert) {
      return a.perspective.isRedlineAlert ? -1 : 1;
    }
    return b.perspective.finalScore - a.perspective.finalScore;
  });
}

export async function runIngestionForSources(
  sources: Source[],
  options?: { orgId?: string }
): Promise<{
  sourcesProcessed: number;
  itemsFetched: number;
  articlesAccepted: number;
  eventsUpdatedOrCreated: number;
  errorCount: number;
  details: Array<{
    sourceId: string;
    name: string;
    connectorType: Source['connectorType'];
    status: string;
    error?: string;
    durationMs: number;
    fetched: number;
    accepted: number;
    sampleTitles: string[];
  }>;
}> {
  const db = getDb();
  let itemsFetched = 0;
  let articlesAccepted = 0;
  let eventsUpdatedOrCreated = 0;
  let errorCount = 0;
  const details: Array<{
    sourceId: string;
    name: string;
    connectorType: Source['connectorType'];
    status: string;
    error?: string;
    durationMs: number;
    fetched: number;
    accepted: number;
    sampleTitles: string[];
  }> = [];

  for (const src of sources) {
    if (!src.enabled) continue;
    const { items, status, error, durationMs } = await crawlSource(src);
    if (error || status.startsWith('error_') || status.startsWith('degraded_')) {
      errorCount++;
    }
    itemsFetched += items.length;
    let accepted = 0;

    // Tiered threshold rule (default 60 / 76 / 80, preferring associated organization's Lens thresholds)
    const threshold = resolveSourceThreshold(src, options?.orgId);

    const existingEvents = listEventsWithArticles(src.tenantId === '__global__' ? undefined : src.tenantId);

    for (const item of items) {
      // L0 three-key dedupe:
      //   1) url_canon            — same URL after canonicalization (tracking params / www / trailing slash / arXiv vN)
      //   2) canonical_id         — strong ids: arxiv:<id>, doi:<doi>, gh:<owner>/<repo>@<tag>, aihot:<id>, or-model:<id>
      //   3) title_hash (±7 days) — same normalized title from another source inside a symmetric 7d window
      const urlCanon = item.urlCanon || canonicalizeUrl(item.url);
      const titleHash = item.titleHash || computeTitleHash(item.title);
      const canonicalId = item.canonicalId || extractCanonicalId({ url: item.url, guid: item.guid }) || `url:${urlCanon}`;
      const itemPublishedMs = Date.parse(item.publishedAt);
      const publishedMs = Number.isNaN(itemPublishedMs) ? Date.now() : itemPublishedMs;
      const titleWindowStart = new Date(publishedMs - TITLE_DEDUPE_WINDOW_MS).toISOString();
      const titleWindowEnd = new Date(publishedMs + TITLE_DEDUPE_WINDOW_MS).toISOString();
      const dup = db
        .prepare(
          `SELECT id FROM event_articles
           WHERE url_canon = ?
              OR canonical_id = ?
              OR (title_hash = ? AND published_at >= ? AND published_at <= ?)
           LIMIT 1`
        )
        .get(urlCanon, canonicalId, titleHash, titleWindowStart, titleWindowEnd);
      if (dup) continue;

      const scored = await dualScoreItem(item, src);
      const passed = passesTierGate(scored, threshold);
      if (!passed) continue;

      accepted++;
      articlesAccepted++;

      // Clustering: strong canonical id short-circuits before the 48h Jaccard similarity check
      let matchedEvent: EventItem | null = null;
      let bestSim = 0;

      if (!canonicalId.startsWith('url:')) {
        const strongRow = db
          .prepare(
            `SELECT ea.event_id as eventId
             FROM event_articles ea
             JOIN events e ON e.id = ea.event_id
             WHERE ea.canonical_id = ? AND e.tenant_scope = ?
             ORDER BY ea.published_at DESC
             LIMIT 1`
          )
          .get(canonicalId, src.tenantId) as { eventId: string } | undefined;
        if (strongRow) {
          const strongEvent = existingEvents.find((ev) => ev.id === strongRow.eventId);
          if (strongEvent) matchedEvent = strongEvent;
        }
      }

      if (!matchedEvent) {
        const itemTokens = tokenize(`${item.title} ${scored.entities.join(' ')}`);

        for (const ev of existingEvents) {
          if (ev.tenantScope !== src.tenantId && !(src.tenantId === '__global__' && ev.tenantScope === '__global__')) {
            continue;
          }
          const evTokens = tokenize(`${ev.title} ${ev.entities.join(' ')}`);
          const sim = jaccardSimilarity(itemTokens, evTokens);
          if (sim > 0.28 && sim > bestSim) {
            bestSim = sim;
            matchedEvent = ev;
          }
        }
      }

      const nowIso = new Date().toISOString();
      const articleId = `art-${crypto.randomUUID().slice(0, 8)}`;

      if (matchedEvent) {
        db.prepare(`
          INSERT INTO event_articles (
            id, event_id, source_id, source_name, source_tier, title, url, url_canon, title_hash, canonical_id,
            snippet, published_at, score_a, score_b, avg_score, passed
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(
          articleId,
          matchedEvent.id,
          src.id,
          src.name,
          src.tier,
          item.title,
          item.url,
          urlCanon,
          titleHash,
          canonicalId,
          item.snippet,
          item.publishedAt,
          scored.scoreA,
          scored.scoreB,
          scored.avgScore
        );

        const mergedEntities = Array.from(new Set([...matchedEvent.entities, ...scored.entities])).slice(0, 8);
        const allArts = [
          ...matchedEvent.articles,
          { sourceId: src.id, sourceTier: src.tier, publishedAt: item.publishedAt, avgScore: scored.avgScore },
        ];
        const { globalHeat, participantCount } = computeEventHeat(allArts);

        db.prepare(`
          UPDATE events SET entities_json = ?, global_heat = ?, participant_count = ?, last_updated_at = ?
          WHERE id = ?
        `).run(JSON.stringify(mergedEntities), globalHeat, participantCount, nowIso, matchedEvent.id);

        matchedEvent.entities = mergedEntities;
        matchedEvent.globalHeat = globalHeat;
        matchedEvent.participantCount = participantCount;
        await generatePerspectivesForEvent(matchedEvent);
        eventsUpdatedOrCreated++;
      } else {
        const eventId = `evt-${crypto.randomUUID().slice(0, 8)}`;
        const { globalHeat, participantCount } = computeEventHeat([
          { sourceId: src.id, sourceTier: src.tier, publishedAt: item.publishedAt, avgScore: scored.avgScore },
        ]);

        db.prepare(`
          INSERT INTO events (
            id, tenant_scope, title, summary, category, entities_json, global_heat, participant_count, sentiment, first_seen_at, last_updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          eventId,
          src.tenantId,
          item.title,
          scored.summary,
          src.category,
          JSON.stringify(scored.entities),
          globalHeat,
          participantCount,
          scored.sentiment,
          item.publishedAt,
          nowIso
        );

        db.prepare(`
          INSERT INTO event_articles (
            id, event_id, source_id, source_name, source_tier, title, url, url_canon, title_hash, canonical_id,
            snippet, published_at, score_a, score_b, avg_score, passed
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(
          articleId,
          eventId,
          src.id,
          src.name,
          src.tier,
          item.title,
          item.url,
          urlCanon,
          titleHash,
          canonicalId,
          item.snippet,
          item.publishedAt,
          scored.scoreA,
          scored.scoreB,
          scored.avgScore
        );

        const newEvent: EventItem = {
          id: eventId,
          tenantScope: src.tenantId,
          title: item.title,
          summary: scored.summary,
          category: src.category,
          entities: scored.entities,
          globalHeat,
          participantCount,
          sentiment: scored.sentiment,
          firstSeenAt: item.publishedAt,
          lastUpdatedAt: nowIso,
          articles: [],
        };
        existingEvents.push(newEvent);
        await generatePerspectivesForEvent(newEvent);
        eventsUpdatedOrCreated++;
      }
    }

    const statusToStore = error ? `${status}: ${error.slice(0, 140)}` : status;
    db.prepare('UPDATE sources SET last_fetched_at = ?, last_status = ?, item_count = item_count + ? WHERE id = ?').run(
      new Date().toISOString(),
      statusToStore,
      accepted,
      src.id
    );

    details.push({
      sourceId: src.id,
      name: src.name,
      connectorType: src.connectorType,
      status,
      error,
      durationMs,
      fetched: items.length,
      accepted,
      sampleTitles: items.slice(0, 3).map((i) => i.title),
    });
  }

  return {
    sourcesProcessed: details.length,
    itemsFetched,
    articlesAccepted,
    eventsUpdatedOrCreated,
    errorCount,
    details,
  };
}
