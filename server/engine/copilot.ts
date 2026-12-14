import type { CopilotSuggestion } from '../types.ts';
import { callLlmJson } from './llm.ts';

interface CopilotResponse {
  reply: string;
  suggestions: CopilotSuggestion[];
  recommendedKeywords: string[];
}

const DOMAIN_CATALOG: Array<{
  triggers: string[];
  topicName: string;
  keywords: string[];
  sources: CopilotSuggestion[];
}> = [
  {
    triggers: ['黄金', '珠宝', '周大福', '老铺', '古法', '金价', '水贝', '奢侈品', '小红书', '抖音', '首饰'],
    topicName: '黄金珠宝与新消费社媒舆情',
    keywords: ['古法金', '硬足金', '轻克重', '老铺黄金', '周生生', '一口价', '金价'],
    sources: [
      {
        name: '世界黄金协会 (WGC) 行业研报',
        url: 'https://www.gold.org/goldhub/research',
        connectorType: 'web',
        category: '贵金属与宏观',
        tier: 1,
        reason: '全球黄金供需、央行购金与消费趋势最权威一手数据源（L1 低门槛直通）',
        notes: '适合集团战略部与董办配置为全局必看源',
      },
      {
        name: '小红书“黄金饰品/古法金”爆款与避雷监控桥接',
        url: 'bridge://social/xiaohongshu?topic=古法金,周大福,老铺黄金,避雷',
        connectorType: 'social_bridge',
        category: '社媒舆情',
        tier: 3,
        reason: '实时捕捉年轻消费群体爆款趋势与一口价负面口碑（L3 需独立多账号交叉验证）',
        notes: '生产环境对接第三方社媒采集 API 或企业合规舆情通道',
      },
      {
        name: '抖音珠宝直播间热度与竞品话术雷达',
        url: 'bridge://social/douyin?topic=足金直播,轻克重金饰',
        connectorType: 'social_bridge',
        category: '社媒舆情',
        tier: 3,
        reason: '跟踪竞品线上直播间新品定价、克重标注合规度及爆款转化趋势',
        notes: '可定向推送给品牌市场部与电商合规小组',
      },
      {
        name: '中宝协 (GAC) 行业标准与政策动态',
        url: 'https://www.jewellery.org.cn/',
        connectorType: 'web',
        category: '工艺与供应链',
        tier: 1,
        reason: '覆盖足金国标、质检规范与珠宝行业监管动态，防患合规红线',
        notes: '建议设为集团级继承信源',
      },
    ],
  },
  {
    triggers: ['ai', '大模型', '开源', 'agent', 'mcp', '科技', 'github', '论文', '模型', 'claude', 'openai', 'deepseek'],
    topicName: 'AI 大模型与开发者前沿动态',
    keywords: ['AI', 'Agent', 'MCP', '开源模型', '多模态', '推理降本'],
    sources: [
      {
        name: 'OpenAI News (RSS)',
        url: 'https://openai.com/news/rss.xml',
        connectorType: 'rss',
        category: 'AI与科技',
        tier: 1,
        reason: '一手模型发布与 API 定价变更公告（L1 权威信源）',
        notes: '支持直接实时 RSS 抓取',
      },
      {
        name: 'GitHub Trending AI Repositories (RSS)',
        url: 'https://mshibanami.github.io/GitHubTrendingRSS/daily/all.xml',
        connectorType: 'rss',
        category: 'AI与科技',
        tier: 2,
        reason: '每日捕获爆火的开源 AI 工具、Agent 框架与 MCP 插件',
        notes: '建议配合高阈值过滤水库项目',
      },
      {
        name: 'arXiv cs.AI 精选论文源 (RSS)',
        url: 'https://rss.arxiv.org/rss/cs.AI',
        connectorType: 'rss',
        category: 'AI学术',
        tier: 1,
        reason: '全球人工智能前沿论文第一现场',
        notes: '配合大模型双盲打分筛选高影响力突破论文',
      },
      {
        name: 'MIT Technology Review AI (RSS)',
        url: 'https://www.technologyreview.com/topic/artificial-intelligence/feed',
        connectorType: 'rss',
        category: 'AI与科技',
        tier: 2,
        reason: '深度商业与产业落地视角的权威科技媒体',
        notes: '适合生成高管易懂的商业解读',
      },
    ],
  },
  {
    triggers: ['酒店', '文旅', '免税', '大湾区', '地产', '商旅', '旅游', '零售', '消费'],
    topicName: '文旅酒店与大湾区商业地产情报',
    keywords: ['大湾区', '入境游', '高端酒店', 'ADR', '免税零售', '商业综合体'],
    sources: [
      {
        name: '环球旅讯 TravelDaily (RSS)',
        url: 'https://www.traveldaily.cn/rss',
        connectorType: 'rss',
        category: '文旅与酒店',
        tier: 2,
        reason: '国内高端酒店、航旅与跨境旅游行业核心垂直媒体',
        notes: '适合酒店与多元业务板块独立订阅',
      },
      {
        name: '香港旅游发展局 · 访港旅客与会展数据',
        url: 'https://partnernet.hktb.com/',
        connectorType: 'web',
        category: '文旅与酒店',
        tier: 1,
        reason: '一手官方入境客流、过夜旅客消费额与大型会展排期',
        notes: '直接支撑酒店收益管理与港澳门店排班预测',
      },
      {
        name: '赢商网 · 商业地产与奢侈品开店动态',
        url: 'https://news.winshang.com/',
        connectorType: 'web',
        category: '商业地产',
        tier: 2,
        reason: '追踪高端购物中心调改、重奢品牌选址与客流趋势',
        notes: '可同时赋能珠宝选址与集团地产板块',
      },
    ],
  },
  {
    triggers: ['财经', '港股', '宏观', '研报', '金融', '政策', '财报', '投资'],
    topicName: '宏观金融与港股财报追踪',
    keywords: ['降息', '汇率', '港股', '消费刺激', '财报', '毛利率'],
    sources: [
      {
        name: '财联社 · 宏观与消费电报',
        url: 'https://www.cls.cn/telegraph',
        connectorType: 'web',
        category: '宏观金融',
        tier: 2,
        reason: '7x24小时高频捕获宏观政策、贵金属期货与港股异动',
        notes: '适合配置为战略部与个人投研快讯源',
      },
      {
        name: 'Reuters Business & Markets (RSS)',
        url: 'https://feeds.reuters.com/reuters/businessNews',
        connectorType: 'rss',
        category: '宏观金融',
        tier: 1,
        reason: '全球一手财经通讯社，覆盖美联储利率与大宗商品定价',
        notes: 'L1 官方通讯社级别信源',
      },
    ],
  },
];

export async function runSourceDiscoveryCopilot(
  prompt: string,
  orgName: string
): Promise<CopilotResponse> {
  // Check if user pasted a direct URL
  const urlMatch = prompt.match(/https?:\/\/[^\s]+/i);
  if (urlMatch) {
    const pastedUrl = urlMatch[0];
    const isRss = /rss|feed|xml|atom/i.test(pastedUrl);
    const domain = (() => {
      try {
        return new URL(pastedUrl).hostname.replace(/^www\./, '');
      } catch {
        return '自定义信源';
      }
    })();
    return {
      reply: `已识别到你提供的直连地址 \`${pastedUrl}\`。我已将其解析为可直接入库的标准化信源配置（识别为 ${isRss ? 'RSS 订阅源' : 'Web/API 采集源'}）。点击下方“写入后台固定配置”即可永久保存并纳入定时调度。`,
      suggestions: [
        {
          name: `${domain} 自定义信源`,
          url: pastedUrl,
          connectorType: isRss ? 'rss' : 'web',
          category: '自定义关注',
          tier: isRss ? 2 : 1,
          reason: `根据你提供的链接自动生成，归属【${orgName}】`,
          notes: '通过信源对话助手直连入库',
        },
      ],
      recommendedKeywords: [],
    };
  }

  // Try real LLM first if configured
  const llmResult = await callLlmJson<CopilotResponse>(
    `你是 HotAI Intel Hub 的信源架构师。用户正在为【${orgName}】规划和确定信息源。
请根据用户描述推荐 3-4 个高质量、可落地的信源配置（区分 tier: 1=官方一手/60分门槛, 2=权威媒体/70分门槛, 3=社媒社区/76分门槛；connectorType 只能是 rss/web/api/social_bridge/internal）。
严格返回JSON: {"reply":"简明中文解释为什么推荐这些信源及分层策略","suggestions":[{"name":"","url":"","connectorType":"rss","category":"","tier":1,"reason":"","notes":""}],"recommendedKeywords":["词1","词2"]}`,
    prompt,
    'fast'
  );
  if (llmResult && Array.isArray(llmResult.suggestions) && llmResult.suggestions.length > 0) {
    return llmResult;
  }

  // Smart built-in domain matching
  const lower = prompt.toLowerCase();
  const matchedBuckets = DOMAIN_CATALOG.filter((b) => b.triggers.some((t) => lower.includes(t)));

  if (matchedBuckets.length > 0) {
    const suggestions: CopilotSuggestion[] = [];
    const kwSet = new Set<string>();
    const names: string[] = [];
    for (const bucket of matchedBuckets.slice(0, 2)) {
      names.push(bucket.topicName);
      bucket.keywords.forEach((k) => kwSet.add(k));
      bucket.sources.forEach((s) => suggestions.push(s));
    }
    return {
      reply: `针对【${orgName}】的诉求，我为你规划了「${names.join(' + ')}」的**分级信源组合**（L1 官方一手源保底权威性，L2 行业媒体补充解读，L3 社媒桥接捕捉一线爆款与负面口碑）。确认无误后，你可以逐条或一键**固化到后台信源配置表**，系统将自动按计划调度抓取。`,
      suggestions: suggestions.slice(0, 5),
      recommendedKeywords: Array.from(kwSet).slice(0, 8),
    };
  }

  // Generic tailored fallback
  return {
    reply: `已理解你希望为【${orgName}】追踪“${prompt.slice(0, 40)}”相关动态。为你生成了一组包含「权威资讯 RSS + 社媒趋势桥接 + 企业内部源占位」的标准信源模板。你可以直接点击入库，或者继续告诉我具体的竞品名、行业网站或 RSS 链接来精调。`,
    suggestions: [
      {
        name: `AIHOT 精选与中文前沿追踪 (${prompt.slice(0, 12)})`,
        url: 'https://www.qbitai.com/feed',
        connectorType: 'rss',
        category: '行业动态',
        tier: 2,
        reason: '覆盖中文 AI 产业与科技垂直一手动态（2026 实测 200 OK RSS）',
        notes: `由对话需求「${prompt.slice(0, 24)}」生成`,
      },
      {
        name: `社媒口碑与趋势桥接 (${prompt.slice(0, 10)})`,
        url: `bridge://social/xiaohongshu?topic=${encodeURIComponent(prompt.slice(0, 16))}`,
        connectorType: 'social_bridge',
        category: '社媒舆情',
        tier: 3,
        reason: '监测终端消费者与社交平台讨论热度，采用 L3 高门槛防刷屏',
        notes: '支持后续绑定第三方采集 Webhook',
      },
      {
        name: `${orgName} · 内部研报/数据接口`,
        url: 'https://api.internal.enterprise/feed',
        connectorType: 'internal',
        category: '私有信源',
        tier: 1,
        reason: '私有化数据隔离通道，仅本租户/本组织可见，不进入公共事实池',
        notes: '私有化部署后指向内网 BI/OA 接口',
      },
    ],
    recommendedKeywords: [prompt.slice(0, 8), '行业趋势', '竞品动态'],
  };
}
