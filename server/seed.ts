import { getDb } from './db.ts';

function hoursAgo(h: number): string {
  return new Date(Date.now() - h * 3600 * 1000).toISOString();
}

export function seedIfEmpty(): void {
  const db = getDb();
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM tenants').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const now = new Date().toISOString();

  // 1. Tenants
  const insertTenant = db.prepare(
    'INSERT INTO tenants (id, name, type, description, deploy_mode, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insertTenant.run(
    'tenant-personal',
    '我的个人情报空间',
    'personal',
    '个人专属 AI 热点与商业趋势聚合台，支持自由增删信源与自定义筛选标准',
    'saas',
    now
  );
  insertTenant.run(
    'tenant-ctf',
    '周大福集团 (企业演示)',
    'conglomerate',
    '大型多元化集团多级组织演示：展示共享事实底座、树状策略继承、跨组织隔离与“一鱼多吃”视角解读',
    'private',
    now
  );

  // 2. Organizations
  const insertOrg = db.prepare(
    'INSERT INTO organizations (id, tenant_id, parent_id, name, code, role_type, description, inherit_parent_policies) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  insertOrg.run(
    'org-personal-main',
    'tenant-personal',
    null,
    '个人主工作台 · AI 与前沿商业',
    'PERSONAL-MAIN',
    'personal',
    '聚合全球 AI 模型发布、开源项目、独立开发与新消费商业趋势',
    0
  );
  insertOrg.run(
    'org-ctf-hq',
    'tenant-ctf',
    null,
    '集团总部 · 战略与董办',
    'CTF-HQ',
    'hq',
    '集团顶层战略视野：宏观政策、国际金价、资本市场、头部竞品战略与品牌红线舆情总控',
    0
  );
  insertOrg.run(
    'org-ctf-brand',
    'tenant-ctf',
    'org-ctf-hq',
    '周大福珠宝 · 品牌与市场部',
    'CTF-BRAND',
    'division',
    '聚焦小红书/抖音爆款趋势、老铺/周生生竞品营销动作、年轻客群审美及负面口碑秒级预警',
    1
  );
  insertOrg.run(
    'org-ctf-rd',
    'tenant-ctf',
    'org-ctf-hq',
    '产品研发与供应链中心',
    'CTF-RD',
    'department',
    '聚焦古法金/硬足金/5G黄金工艺创新、轻克重结构、培育钻与贵金属原料供应链行情',
    1
  );
  insertOrg.run(
    'org-ctf-hotel',
    'tenant-ctf',
    'org-ctf-hq',
    '集团多元板块 · 酒店与综合业务',
    'CTF-HOTEL',
    'division',
    '独立隔离工作区：聚焦大湾区文旅入境政策、高端酒店入住率与免税商业综合体动态，自动过滤纯金饰工艺噪音',
    1
  );

  // 3. Lenses (情报滤镜与评审标准)
  const insertLens = db.prepare(`
    INSERT INTO lenses (
      id, org_id, name, description, keywords_json, entities_json, redline_keywords_json,
      tier1_threshold, tier2_threshold, tier3_threshold, prompt_standard, perspective_prompt,
      alpha_global_heat, beta_relevance
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertLens.run(
    'lens-personal-ai',
    'org-personal-main',
    'AI 实战与前沿趋势滤镜',
    '过滤营销水文与标题党，只保留模型发布、开源架构、Agent落地、商业变现等高信噪比情报',
    JSON.stringify(['AI', 'Agent', '大模型', '开源', 'MCP', '多模态', '推理成本', 'Claude', 'Gemini', 'DeepSeek', '商业化']),
    JSON.stringify(['OpenAI', 'Anthropic', 'Google', 'DeepSeek', 'Qwen', 'GitHub', 'HuggingFace']),
    JSON.stringify(['开源协议变更', '重大安全漏洞', 'API停服']),
    60,
    70,
    78,
    '优先收录一手技术博客、开源项目发布与真实落地案例；过滤纯情绪宣泄和无实证预测。',
    '用“一句话核心结论 + 对个人开发者/产品构建者的启发”输出解读。',
    0.45,
    0.55
  );

  insertLens.run(
    'lens-ctf-hq',
    'org-ctf-hq',
    '集团战略与风控全局滤镜',
    '集团总部高管每日必看：宏观经济、金价波动、上市公司业绩、核心竞品战略与品牌红线舆情',
    JSON.stringify(['金价', '黄金', '周大福', '老铺黄金', '周生生', '港股', '消费政策', '大湾区', '零售AI', '毛利率']),
    JSON.stringify(['周大福', '老铺黄金', '周生生', '六福珠宝', '卡地亚', '上海黄金交易所', '伦敦金']),
    JSON.stringify(['投诉', '热搜', '监管处罚', '克重争议', '假货', '一口价争议', '质检不合格']),
    58,
    68,
    76,
    '高度关注宏观贵金属定价、竞品财报/单店坪效、政策法规及可能影响上市公司声誉的任何负面舆情。',
    '站在集团董事会/战略部视角，提炼对集团营收、毛利、资本市场估值及风险防控的直接影响与决策建议。',
    0.35,
    0.65
  );

  insertLens.run(
    'lens-ctf-brand',
    'org-ctf-brand',
    '珠宝品牌与社媒爆款滤镜',
    '追踪小红书/抖音爆款话题、竞品联名营销、Z世代黄金消费心理与终端口碑',
    JSON.stringify(['小红书', '抖音', '爆款', '古法金', '轻克重', '联名', '非遗', '直播间', 'Z世代', '婚嫁', '老铺黄金']),
    JSON.stringify(['周大福', '老铺黄金', '周生生', '小红书', '抖音', '故宫联名', 'T MARK']),
    JSON.stringify(['避雷', '克重争议', '一口价争议', '直播间翻车', '售后投诉']),
    60,
    68,
    72,
    '敏锐捕捉社交平台爆款单品、审美趋势转变与竞品营销打法；继承集团红线词，负面口碑零延迟预警。',
    '站在品牌营销与终端零售部视角，输出爆款成因拆解、小红书/门店联动话术及公关应对动作。',
    0.3,
    0.7
  );

  insertLens.run(
    'lens-ctf-rd',
    'org-ctf-rd',
    '珠宝工艺与供应链研发滤镜',
    '关注黄金制造新工艺、轻量化结构、克重成本优化、宝石原料与AI辅助设计',
    JSON.stringify(['古法金', '硬足金', '5G黄金', '花丝镶嵌', '轻克重', '工艺', '培育钻石', '原料', '供应链', '克重', '防伪']),
    JSON.stringify(['古法工艺', '硬足金', '培育钻', '上海黄金交易所', '深圳水贝']),
    JSON.stringify(['环保限产', '原料断供', '专利侵权']),
    58,
    68,
    76,
    '重点关注材料工艺突破、轻克重高显大结构、非遗工艺工业化量产与上游原料价格趋势。',
    '站在产品研发与供应链中心视角，给出工艺升级方向、克重区间建议与供应链备货提示。',
    0.25,
    0.75
  );

  insertLens.run(
    'lens-ctf-hotel',
    'org-ctf-hotel',
    '酒店文旅与大湾区综合业务滤镜',
    '独立关注大湾区商旅入境政策、高端酒店ADR/入住率、免税综合体与高端会员生态',
    JSON.stringify(['大湾区', '免签', '入境游', '高端酒店', '文旅', '免税', '商业综合体', '消费复苏', '会展']),
    JSON.stringify(['大湾区', '香港旅发局', '瑰丽酒店', '新世界', '免税零售']),
    JSON.stringify(['安全事故', '酒店卫生投诉', '政策收紧']),
    60,
    70,
    76,
    '仅关注文旅酒店、商旅出行、大湾区免税与高端物业动态；主动屏蔽纯黄金首饰加工与细分金饰促销噪音。',
    '站在酒店与多元业务负责人视角，分析对入住率(OCC)、客单价(ADR)及跨板块会员导流的落地机会。',
    0.3,
    0.7
  );

  // 4. Sources (公共池 + 集团统一源 + 部门专属源)
  const insertSource = db.prepare(`
    INSERT INTO sources (
      id, tenant_id, org_id, name, url, connector_type, category, tier, enabled, last_fetched_at, last_status, item_count, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Global / Personal live RSS sources
  insertSource.run(
    'src-hn-ai',
    '__global__',
    null,
    'Hacker News Top (RSS)',
    'https://hnrss.org/frontpage?count=12',
    'rss',
    'AI与科技',
    2,
    1,
    hoursAgo(1),
    'ok',
    12,
    '全球极客与AI开源一线风向标，支持实时真实RSS抓取'
  );
  insertSource.run(
    'src-hf-blog',
    '__global__',
    null,
    'Hugging Face Blog (RSS)',
    'https://huggingface.co/blog/feed.xml',
    'rss',
    'AI与科技',
    1,
    1,
    hoursAgo(2),
    'ok',
    8,
    '开源模型与AI工程一手官方信源（L1 低门槛直通）'
  );
  insertSource.run(
    'src-tc-ai',
    '__global__',
    null,
    'TechCrunch AI (RSS)',
    'https://techcrunch.com/category/artificial-intelligence/feed/',
    'rss',
    'AI与科技',
    2,
    1,
    hoursAgo(1.5),
    'ok',
    10,
    '全球AI投融资与产品发布权威科技媒体'
  );
  insertSource.run(
    'src-36kr',
    '__global__',
    null,
    '36氪商业与消费快讯 (RSS)',
    'https://36kr.com/feed',
    'rss',
    '商业消费',
    2,
    1,
    hoursAgo(1),
    'ok',
    15,
    '国内科技、新消费与零售品牌动态聚合'
  );

  // Chow Tai Fook Group & Sub-Org sources
  insertSource.run(
    'src-ctf-sge',
    'tenant-ctf',
    'org-ctf-hq',
    '上海黄金交易所 · 行情与公告',
    'https://www.sge.com.cn/sjzx/mrhqsj',
    'web',
    '贵金属与宏观',
    1,
    1,
    hoursAgo(0.5),
    'ok',
    6,
    '集团总部必看一手源（向下继承至所有下属组织）'
  );
  insertSource.run(
    'src-ctf-hkex',
    'tenant-ctf',
    'org-ctf-hq',
    '港交所披露易 · 珠宝与消费同行公告',
    'https://www.hkexnews.hk/',
    'api',
    '资本与竞品',
    1,
    1,
    hoursAgo(2),
    'ok',
    5,
    '监控周大福/老铺黄金/周生生/六福财报与重大公告'
  );
  insertSource.run(
    'src-ctf-xhs',
    'tenant-ctf',
    'org-ctf-brand',
    '小红书黄金饰品爆款趋势桥接器',
    'bridge://social/xiaohongshu?topic=古法金,轻克重,黄金穿搭',
    'social_bridge',
    '社媒舆情',
    3,
    1,
    hoursAgo(0.4),
    'ok',
    28,
    '品牌部专属社媒采集器（L3 高门槛：需多账号交叉验证防刷屏）'
  );
  insertSource.run(
    'src-ctf-shuibei',
    'tenant-ctf',
    'org-ctf-rd',
    '深圳水贝工艺与上游原料指数',
    'https://api.internal.ctf-demo/shuibei-craft-index',
    'internal',
    '工艺与供应链',
    1,
    1,
    hoursAgo(3),
    'ok',
    9,
    '研发中心专属私有信源：仅研发与授权组织可见'
  );
  insertSource.run(
    'src-ctf-gba-tourism',
    'tenant-ctf',
    'org-ctf-hotel',
    '大湾区文旅与香港旅发局政策源',
    'https://www.discoverhongkong.com/tc/index.html',
    'web',
    '文旅与酒店',
    1,
    1,
    hoursAgo(2.5),
    'ok',
    7,
    '多元板块酒店业务专属信源，与珠宝部门隔离'
  );

  // 5. Seed Shared Events & Articles (展示事件聚簇 + 双重独立打分 + 48h/24h半衰期热度)
  const insertEvent = db.prepare(`
    INSERT INTO events (
      id, tenant_scope, title, summary, category, entities_json, global_heat, participant_count, sentiment, first_seen_at, last_updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertArticle = db.prepare(`
    INSERT INTO event_articles (
      id, event_id, source_id, source_name, source_tier, title, url, snippet, published_at, score_a, score_b, avg_score, passed
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Event 1: Gold Price + Light-weight GuFa Gold trend (The signature Multi-Perspective demo event!)
  insertEvent.run(
    'evt-gold-surge',
    '__global__',
    '国际现货金价创历史新高，轻克重“古法硬足金”在小红书引发换购与爆款潮',
    '受全球央行持续增持及降息预期影响，国际现货金价与上海金同步突破历史高位。终端消费呈现明显“克重轻量化、设计高端化”分化：2-5克硬足金与古法轻克重挂坠在小红书近48小时讨论度环比飙升210%，年轻客群转向“显大、低总价、可日常叠戴”款式。',
    '贵金属与消费',
    JSON.stringify(['国际金价', '上海黄金交易所', '古法金', '硬足金', '轻克重', '小红书', '周大福']),
    94.6,
    4,
    'neutral',
    hoursAgo(5),
    hoursAgo(0.5)
  );
  insertArticle.run('art-1-1', 'evt-gold-surge', 'src-ctf-sge', '上海黄金交易所 · 行情与公告', 1, 'Au99.99 日内收盘价再刷历史峰值，现货交割活跃度提升', 'https://www.sge.com.cn/sjzx/mrhqsj', '上海黄金交易所最新行情显示现货金价突破关键阻力位，黄金零售端原料成本持续抬升。', hoursAgo(0.5), 92, 90, 91, 1);
  insertArticle.run('art-1-2', 'evt-gold-surge', 'src-36kr', '36氪商业与消费快讯 (RSS)', 2, '金价高位下的零售变局：为什么“3克显大古法金”卖爆了？', 'https://36kr.com/', '多家头部金店反馈大克重素金观望情绪增加，但具备工艺溢价的轻克重一口价产品复购率逆势上升。', hoursAgo(2), 86, 84, 85, 1);
  insertArticle.run('art-1-3', 'evt-gold-surge', 'src-ctf-xhs', '小红书黄金饰品爆款趋势桥接器', 3, '近48h小红书“轻克重古法吊坠”笔记暴增，叠戴攻略成核心流量词', 'https://www.xiaohongshu.com/', '多达37位独立时尚博主集中测评2000-4000元价位段轻克重古法新品，强调显大与职场通勤适配。', hoursAgo(1.2), 82, 80, 81, 1);
  insertArticle.run('art-1-4', 'evt-gold-surge', 'src-ctf-shuibei', '深圳水贝工艺与上游原料指数', 1, '深圳水贝硬足金空心电铸工艺订单排期延长至3周', 'https://api.internal.ctf-demo/shuibei-craft-index', '上游加工厂反馈3D/5G硬足金结合古法磨砂工艺的轻克重模具需求激增。', hoursAgo(3), 89, 87, 88, 1);

  // Event 2: Redline Alert! Livestream Weight / Fixed-Price Controversy
  insertEvent.run(
    'evt-redline-livestream',
    'tenant-ctf',
    '行业直播间“一口价黄金未显著标注克重”再登微博热搜，消协发布专项提示',
    '多家媒体及消费者权益保护组织通报部分珠宝品牌线上直播间与达人带货中存在“一口价”金饰克重标注不清、换购折旧规则引发争议的情况。事件已在3小时内被3家权威财经及消费媒体跟进，行业合规排查风险显著上升。',
    '行业舆情与合规',
    JSON.stringify(['一口价争议', '克重争议', '直播间', '热搜', '投诉', '周大福', '珠宝行业']),
    89.2,
    3,
    'negative',
    hoursAgo(3),
    hoursAgo(0.3)
  );
  insertArticle.run('art-2-1', 'evt-redline-livestream', 'src-36kr', '36氪商业与消费快讯 (RSS)', 2, '“一口价黄金”克重争议再上热搜，多地消协呼吁明示单克折算价', 'https://36kr.com/', '消费者投诉集中于达人直播话术模糊工艺费与金重比例，引发社交平台集中讨论。', hoursAgo(0.3), 90, 88, 89, 1);
  insertArticle.run('art-2-2', 'evt-redline-livestream', 'src-ctf-xhs', '小红书黄金饰品爆款趋势桥接器', 3, '避雷贴发酵：“买一口价金饰一定要先问克重”话题阅读破千万', 'https://www.xiaohongshu.com/', '用户自发整理各大品牌一口价换购政策对比表，头部品牌均被点名对比。', hoursAgo(1.1), 84, 83, 83.5, 1);
  insertArticle.run('art-2-3', 'evt-redline-livestream', 'src-ctf-hkex', '港交所披露易 · 珠宝与消费同行公告', 1, '行业合规风向：零售珠宝透明定价与标签规范纳入重点抽检', 'https://www.hkexnews.hk/', '监管趋严背景下，头部上市珠宝企业的门店及线上自播合规话术面临全面自查。', hoursAgo(2.2), 87, 85, 86, 1);

  // Event 3: Competitor Laopu Gold & Heritage IP
  insertEvent.run(
    'evt-competitor-laopu',
    '__global__',
    '高端古法金赛道加速分化：老铺黄金高端商场单店坪效再创新高，竞品加码非遗花丝联名',
    '最新渠道调研与港股研报显示，高端古法黄金在头部重奢商场继续保持高客单与排队效应，老铺黄金及部分港资同行加速推进非遗花丝镶嵌、高温珐琅与博物馆级IP联名，争夺高净值客群心智。',
    '竞品战略与设计',
    JSON.stringify(['老铺黄金', '古法金', '花丝镶嵌', '非遗', '联名', '周生生', '港股']),
    82.4,
    3,
    'neutral',
    hoursAgo(9),
    hoursAgo(2)
  );
  insertArticle.run('art-3-1', 'evt-competitor-laopu', 'src-ctf-hkex', '港交所披露易 · 珠宝与消费同行公告', 1, '券商重奢消费跟踪：高端古法黄金门店坪效同比领跑大盘', 'https://www.hkexnews.hk/', '高净值客群对东方美学与收藏级工艺的支付意愿持续走强，传统按克计价门店承压。', hoursAgo(2), 88, 89, 88.5, 1);
  insertArticle.run('art-3-2', 'evt-competitor-laopu', 'src-36kr', '36氪商业与消费快讯 (RSS)', 2, '从卖克重到卖审美：非遗花丝镶嵌如何重构黄金品牌溢价？', 'https://36kr.com/', '深度拆解老铺黄金与周大福传承系列在客群结构与私域服务上的差异化竞争。', hoursAgo(5), 84, 82, 83, 1);
  insertArticle.run('art-3-3', 'evt-competitor-laopu', 'src-ctf-shuibei', '深圳水贝工艺与上游原料指数', 1, '高温烧蓝珐琅与精细花丝工艺产能紧缺，资深匠人成本上涨18%', 'https://api.internal.ctf-demo/shuibei-craft-index', '高端工艺壁垒成为品牌护城河，小厂仿品在细节耐久度上差距明显。', hoursAgo(7), 85, 84, 84.5, 1);

  // Event 4: AI Open-Source & Enterprise Retail Agent (Bridges Personal AI + CTF HQ)
  insertEvent.run(
    'evt-ai-retail-agent',
    '__global__',
    '开源推理模型成本再降 60%，MCP 协议成为企业级情报与零售导购 Agent 事实标准',
    '本周多个头部开源社区发布新一代 MoE 推理模型，配合 MCP (Model Context Protocol) 标准化工具接入，企业构建私有化知识库、实时情报中枢与门店 AI 试戴导购的边际推理成本大幅下降，推动大型集团从“单点对话”走向“多 Agent 协同工作流”。',
    'AI与科技',
    JSON.stringify(['AI', 'Agent', '开源', 'MCP', '推理成本', 'DeepSeek', '零售AI', '私有化']),
    91.8,
    3,
    'positive',
    hoursAgo(6),
    hoursAgo(1)
  );
  insertArticle.run('art-4-1', 'evt-ai-retail-agent', 'src-hf-blog', 'Hugging Face Blog (RSS)', 1, 'Open MoE Reasoning Models Cut Enterprise Inference Cost by 60%', 'https://huggingface.co/blog', '新一代稀疏激活架构在保持代码与分析推理能力的同时，将私有化集群吞吐量提升 2.4 倍。', hoursAgo(1), 93, 91, 92, 1);
  insertArticle.run('art-4-2', 'evt-ai-retail-agent', 'src-hn-ai', 'Hacker News Top (RSS)', 2, 'Why MCP is Quietly Becoming the USB-C of Enterprise AI Agents', 'https://news.ycombinator.com/', '开发者社区热议 MCP 协议如何让内部情报系统、CRM 与大模型实现标准解耦。', hoursAgo(2.5), 88, 86, 87, 1);
  insertArticle.run('art-4-3', 'evt-ai-retail-agent', 'src-tc-ai', 'TechCrunch AI (RSS)', 2, 'Luxury & Retail Giants Deploy Private AI Concierges and Trend Radars', 'https://techcrunch.com/category/artificial-intelligence/', '欧美与亚洲头部奢侈品及零售集团开始部署内网 AI 情报雷达，打通企微/Slack 每日简报。', hoursAgo(4), 85, 84, 84.5, 1);

  // Event 5: GBA Tourism & Luxury Hotel Policy (Shows Divison Isolation!)
  insertEvent.run(
    'evt-gba-tourism',
    '__global__',
    '大湾区入境游免签及“一签多行”便利政策扩容，港澳及大湾区高端酒店预订量环比大涨 34%',
    '粤港澳大湾区最新跨境商旅便利措施正式落地，叠加年底大型国际会展密集排期，香港及深圳核心商圈高端酒店 ADR（平均房价）与高端免税商业综合体客流均录得显著回升。',
    '文旅与宏观',
    JSON.stringify(['大湾区', '免签', '入境游', '高端酒店', '免税', '消费复苏', '香港旅发局']),
    78.5,
    2,
    'positive',
    hoursAgo(8),
    hoursAgo(1.8)
  );
  insertArticle.run('art-5-1', 'evt-gba-tourism', 'src-ctf-gba-tourism', '大湾区文旅与香港旅发局政策源', 1, '最新跨境商旅便利措施生效，预计 Q4 高端过夜旅客增长超三成', 'https://www.discoverhongkong.com/tc/index.html', '高端商务客与国际中转旅客停留天数延长，直接拉动奢华酒店与免税零售消费。', hoursAgo(1.8), 89, 87, 88, 1);
  insertArticle.run('art-5-2', 'evt-gba-tourism', 'src-36kr', '36氪商业与消费快讯 (RSS)', 2, '大湾区商旅回暖：高端酒店如何与奢侈品零售打通跨界会员权益？', 'https://36kr.com/', '多元化集团正加速尝试“住店享VIP珠宝私享会/免税礼遇”的跨板块高净值会员导流。', hoursAgo(4.5), 82, 80, 81, 1);

  // 6. Seed Multi-Tenant Org Perspectives ("一鱼多吃" 核心差异化呈现)
  const insertPersp = db.prepare(`
    INSERT INTO org_perspectives (
      id, event_id, org_id, lens_id, relevance_score, final_score, is_redline_alert,
      impact_summary, action_advice, feedback, escalated_to_org_id, escalation_note, escalated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // --- Personal AI Workspace Perspectives ---
  insertPersp.run(
    'persp-p-ai', 'evt-ai-retail-agent', 'org-personal-main', 'lens-personal-ai',
    96, 94.1, 0,
    '【个人开发者/架构师视角】MoE 推理降本 + MCP 标准化意味着个人也能以极低成本搭建面向企业的垂直 AI Agent 服务，情报聚合 + MCP 输出正成为高复购 SaaS 切入点。',
    '建议将本项目开放标准 MCP Endpoint，优先接入 Claude Desktop / Cursor / 企业内网 Agent，形成产品差异化护城河。',
    'useful', null, null, null
  );
  insertPersp.run(
    'persp-p-gold', 'evt-gold-surge', 'org-personal-main', 'lens-personal-ai',
    72, 82.2, 0,
    '【商业观察视角】高金价倒逼传统珠宝向“低克重+高审美工艺”转型，小红书内容种草已直接主导线下货盘结构，说明垂直行业极需“社媒+行情”跨源 AI 情报。',
    '可作为向大消费/珠宝企业演示本平台“跨源事件聚簇 + 多部门视角解读”的绝佳标杆案例。',
    null, null, null, null
  );

  // --- Event 1 (Gold Surge + Light GuFa) across 4 Chow Tai Fook Orgs ---
  insertPersp.run(
    'persp-hq-gold', 'evt-gold-surge', 'org-ctf-hq', 'lens-ctf-hq',
    95, 94.9, 0,
    '【集团战略与董办视角】金价持续高位短期压制大克重素金周转，但轻克重古法/硬足金一口价产品毛利率显著高于按克计价产品，对冲了原料波动对集团整体毛利的冲击。',
    '建议财务与供应链复核黄金借贷套保比例，并在下一季度业绩沟通中重点突出高毛利工艺品类的占比提升。',
    null, null, null, null
  );
  insertPersp.run(
    'persp-brand-gold', 'evt-gold-surge', 'org-ctf-brand', 'lens-ctf-brand',
    98, 97.0, 0,
    '【品牌与市场部视角】小红书近48小时“2000-4000元轻克重古法吊坠叠戴”流量暴涨210%，年轻消费者对高金价产生预算敏感，但审美支付意愿极强。',
    '建议48小时内联动小红书KOC推出周大福轻克重传承/MONOLOGUE叠戴主题内容，并向全国门店下发“低门槛显大款”导购话术包。',
    'useful', null, null, null
  );
  insertPersp.run(
    'persp-rd-gold', 'evt-gold-surge', 'org-ctf-rd', 'lens-ctf-rd',
    94, 94.2, 0,
    '【产品研发与供应链视角】上游深圳水贝空心电铸硬足金模具排期已拉长至3周，“硬足金+古法磨砂”结合工艺成为兼顾低克重与质感的关键技术路径。',
    '建议研发中心优先锁定2.5g-4.5g黄金甜点克重段的新品开模排期，提前评估电铸工艺良率与防变形结构。',
    null, null, null, null
  );
  // Note: Hotel org gets low relevance (< 35), automatically filtered out of main feed unless user inspects all!

  // --- Event 2 (Redline Alert!) across HQ & Brand ---
  insertPersp.run(
    'persp-hq-redline', 'evt-redline-livestream', 'org-ctf-hq', 'lens-ctf-hq',
    96, 99.5, 1,
    '【集团风控红线预警】命中集团全局红线词“一口价争议 / 克重争议 / 热搜”。虽非单一品牌定向危机，但行业级消协点名极易波及头部上市公司声誉与合规审查。',
    '立即启动公关部与电商部联合排查：确认官方旗舰店及授权达人直播间克重与工费展示完全符合最新明码标价规范。',
    null, null, null, null
  );
  insertPersp.run(
    'persp-brand-redline', 'evt-redline-livestream', 'org-ctf-brand', 'lens-ctf-brand',
    99, 99.8, 1,
    '【品牌危机预警 · 继承集团红线】小红书“一口价避雷”话题阅读破千万，网友已制作各大品牌换购规则对比图，直播间与门店一线随时面临消费者集中质询。',
    '1）2小时内向全渠道主播与店长同步标准透明问答口径；2）核查近期达人合作脚本，严禁回避克重提问；3）准备官方正面科普内容。',
    null, null, null, null
  );

  // --- Event 3 (Competitor Laopu Gold) across HQ, Brand, R&D ---
  insertPersp.run(
    'persp-hq-laopu', 'evt-competitor-laopu', 'org-ctf-hq', 'lens-ctf-hq',
    91, 88.0, 0,
    '【集团战略视角】高端重奢商场古法金细分赛道呈现高溢价与高坪效特征，资本市场正给予“东方奢侈品”叙事更高估值倍数。',
    '建议战略部评估核心一线重奢商场“传承高端形象店/私享空间”的升级节奏与独立考核机制。',
    null, null, null, null
  );
  insertPersp.run(
    'persp-brand-laopu', 'evt-competitor-laopu', 'org-ctf-brand', 'lens-ctf-brand',
    89, 87.0, 0,
    '【品牌市场视角】竞品凭借“非遗故事+重奢门店体验”抢占高净值人群心智，传统促销型话术对该客群失效。',
    '建议围绕周大福传承系列强化博物馆/非遗大师联名叙事，针对VIC高净值会员策划线下私享鉴赏沙龙。',
    null, null, null, null
  );
  insertPersp.run(
    'persp-rd-laopu', 'evt-competitor-laopu', 'org-ctf-rd', 'lens-ctf-rd',
    92, 89.6, 0,
    '【研发供应链视角】精细花丝镶嵌与高温烧蓝珐琅资深匠人成本上涨18%，高端手工工艺正成为最难被快速复制的实物壁垒。',
    '建议提前锁定核心大师工作室产能，同时探索“精密数控初胚 + 手工花丝精修”的半自动化降本保质工艺。',
    null, null, null, null
  );

  // --- Event 4 (AI Retail Agent) for CTF HQ ---
  insertPersp.run(
    'persp-hq-ai', 'evt-ai-retail-agent', 'org-ctf-hq', 'lens-ctf-hq',
    84, 86.7, 0,
    '【集团数字化视角】开源推理模型成本骤降60%且 MCP 协议成熟，使集团在私有化环境下部署跨部门情报雷达与门店 AI 导购具备极高 ROI。',
    '建议集团数字化团队评估“私有化模型网关 + 企微/飞书情报中枢”试点，优先在战略部与品牌部上线。',
    null, null, null, null
  );

  // --- Event 5 (GBA Tourism & Hotel) for Hotel Division & HQ ---
  insertPersp.run(
    'persp-hotel-gba', 'evt-gba-tourism', 'org-ctf-hotel', 'lens-ctf-hotel',
    97, 91.5, 0,
    '【酒店与多元业务专属视角】大湾区免签及“一签多行”扩容叠加Q4国际会展，香港与深圳核心区高端酒店预订量环比涨34%，ADR 具备上调窗口。',
    '建议收益管理团队动态调整Q4会展期房价策略，并联合集团珠宝板块推出“高端住客专属VIP鉴赏礼遇”实现跨板块高净值会员互导。',
    null, null, null, null
  );
  insertPersp.run(
    'persp-hq-gba', 'evt-gba-tourism', 'org-ctf-hq', 'lens-ctf-hq',
    86, 83.4, 0,
    '【集团协同视角】大湾区入境高端客流显著回暖，为集团旗下“酒店文旅 + 港澳珠宝零售”双板块会员打通提供了绝佳增量窗口。',
    '建议集团会员中台牵头，推动酒店高星会员与港澳旗舰门店的联合权益核销试点。',
    null, null, null, null
  );

  // 7. Seed Push Channels (WeCom / Feishu ready to configure & preview)
  const insertPush = db.prepare(`
    INSERT INTO push_channels (
      id, org_id, platform, name, webhook_url, enabled, push_daily, push_redline, last_pushed_at, last_push_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertPush.run(
    'push-personal-feishu',
    'org-personal-main',
    'feishu',
    '我的个人飞书早报机器人',
    'https://open.feishu.cn/open-apis/bot/v2/hook/demo-replace-with-your-token',
    1,
    1,
    1,
    hoursAgo(6),
    'preview_ok'
  );
  insertPush.run(
    'push-ctf-hq-wecom',
    'org-ctf-hq',
    'wecom',
    '周大福集团战略与风控企微群',
    'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo-replace-with-key',
    1,
    1,
    1,
    hoursAgo(4),
    'preview_ok'
  );
  insertPush.run(
    'push-ctf-brand-feishu',
    'org-ctf-brand',
    'feishu',
    '珠宝品牌市场部 · 爆款与舆情预警群',
    'https://open.feishu.cn/open-apis/bot/v2/hook/demo-brand-token',
    1,
    1,
    1,
    hoursAgo(1),
    'preview_ok'
  );
}
