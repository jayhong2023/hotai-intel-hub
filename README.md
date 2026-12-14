# HotAI Intel Hub — 个人版 MVP 与 B 端多角色 AI 情报中枢

一套兼顾**个人纯净零干扰 AI 热点站**、**团队协作**与**大型集团（如周大福多级组织）B 端 3 步快速配置/私有化交付**的多租户 AI 情报聚合中枢。

## 核心能力一览
1. **20 个实测 AI 信源包与真实多类型采集器 (`server/engine/crawler.ts`)**：
   - 内置 10 个 Tier 1 官方一手源（OpenAI、Claude、Anthropic、DeepMind、Google AI、Gemini API、Qwen、DeepSeek、Mistral、BFL，门槛 60 分）+ 10 个 Tier 2 聚合/社区/中文源（AIHOT API/RSS、Hugging Face Blog/Daily Papers、HN Algolia、GitHub Trending、Simon Willison、OpenRouter、量子位、InfoQ，门槛 76 分）。
   - 彻底去除 `web` 类型 Mock，支持真实 HTML 通用正文/标题/时间/文章列表提取、AIHOT `gzip/br` 压缩头、4 MB 大体积 RSS 读取上限、`text/plain` 宽松 XML 解析，以及失败真实降级日志。
2. **后台定时调度与飞书 5 段式每日推送 (`server/engine/scheduler.ts` + `server/integrations/pusher.ts`)**：
   - 持久化调度配置与执行日志，按北京时间（`Asia/Shanghai`，默认 `08:30`）定时推送且同一自然日自动防重。
   - 飞书自定义机器人 `interactive` 5 段式卡片（Header 蓝/青/红主题色 + `<=3` 条核心结论 + `hr` 分块事件 + 边界核实 `note` + 底部 2 个 Web 跳转按钮），支持官方 `HMAC-SHA256` 签名密钥（保存后脱敏，永不回传明文）与 Dry-Run 校验。
3. **纯净个人模式 + B 端 3 步快速配置器 (`presets/` + `server/engine/presets.ts`)**：
   - 一键切换纯净个人零干扰模式（自动隐藏多租户管理栏，仅保留今日热点 / 每日简报 / 设置），刷新持久化，并支持随时一键载入企业演示数据。
   - 声明式 `presets/schema.json` + 内置 `personal_ai_radar_v1` 与 `enterprise_retail_jewelry_ctf_v1`（3 必选 + 1 可选角色），支持 5 秒核心实体词替换、演示单群/生产分群飞书投递、自定义 JSON 导入，以及免重爬复用共享事实底座。
4. **Agent-First 与私有化部署就绪**：
   - 开放 `/api/v1/agent/events` 与 `/api/v1/agent/briefing` 接口；内置 `Dockerfile`、`docker-compose.yml`、OpenAI 兼容模型路由与 `db/postgres_rls_schema.sql`。

## 本地快速启动
```bash
npm install
npm run build
npm start
# 打开 http://127.0.0.1:3001
```

开发模式（前后端热更新）：
```bash
npm run dev
# 前端 http://127.0.0.1:5173 (自动代理 API 到 3001)
```

端到端自动化验收：
```bash
npx tsx scripts/e2e-verify.ts
```

## 环境变量说明（参考 `.env.example`）
复制 `.env.example` 为 `.env` 后按需填入：
- `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_FAST_MODEL` / `LLM_STRONG_MODEL`：OpenAI 兼容大模型网关（留空时自动使用零 Key 启发式引擎）。
- `PUBLIC_WEB_URL`：飞书卡片底部按钮的跳转地址（默认 `http://127.0.0.1:3001`）。
- `SCHEDULER_ENABLED` / `SCHEDULER_CRAWL_INTERVAL_MINUTES` / `SCHEDULER_DAILY_PUSH_TIME` / `SCHEDULER_TIMEZONE`：后台 Cron 调度默认参数。
- 飞书 Webhook URL 与可选签名密钥 `secret` 直接在 Web 界面「每日简报 / 企微飞书推送」中配置并持久化到 SQLite（密钥脱敏展示）。
