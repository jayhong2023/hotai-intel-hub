# HotAI Intel Hub — 个人版 MVP 与 B 端多角色 AI 情报中枢

一套兼顾**个人纯净零干扰 AI 热点站**、**团队协作**与**大型集团（如周大福多级组织）B 端 3 步快速配置/私有化交付**的多租户 AI 情报聚合中枢。

## 核心能力一览
1. **36 个实测 AI 信源包与真实多类型采集器 (`server/engine/crawler.ts`)**：
   - 原 20 个实测源（10 个 Tier 1 官方一手：OpenAI、Claude、Anthropic、DeepMind、Google AI、Gemini API、Qwen、DeepSeek、Mistral、BFL，门槛 60 分；10 个 Tier 2 聚合/社区/中文源：AIHOT API/RSS、Hugging Face Blog/Daily Papers、HN Algolia、GitHub Trending、Simon Willison、OpenRouter、量子位、InfoQ，门槛 76 分）。
   - 新增 16 个补盲源（全部本机实测 200）：arXiv cs.LG / cs.CL / cs.AI / cs.SE 四类 RSS、AINews (smol.ai)、Palantir Blog、Product Hunt、掘金 RSS、GitHub Releases ×7（openai/codex、modelcontextprotocol/servers、NousResearch/hermes-agent、Tencent/WeKnora、microsoft/qlib、microsoft/RD-Agent、akfamily/akshare）、OpenRouter Models API。合计 **36 源（Tier 1 = 21 / Tier 2 = 15）**。
   - 新增 JSON 适配器：GitHub Releases（`tag_name/html_url/published_at`）与 OpenRouter Models（仅取 `created` 在最近 30 天内、带 `prompt/completion` 定价的新模型）；GitHub API 匿名配额通过 ETag/If-None-Match 条件请求（304 不记配额）+ 45 分钟内存缓存 + 40 次/小时预算节流。
   - 信源元信息新增 `id / topic(T1-T7) / tags / language / reviewRequired / urlCanon` 字段（schema + 校验器 + DB 迁移齐备）。
   - 彻底去除 `web` 类型 Mock，支持真实 HTML 通用正文/标题/时间/文章列表提取、AIHOT `gzip/br` 压缩头、4 MB 大体积 RSS 读取上限、`text/plain` 宽松 XML 解析，以及失败真实降级日志。
2. **三键去重 (`server/engine/dedupe.ts` + `server/engine/pipeline.ts`)**：
   - `canonical_id`（`arxiv:` / `doi:` / `gh:owner/repo@tag` / `aihot:` / `or-model:`，兜底 `url:<url_canon>`）、`url_canon`（统一 http/https、小写主机、去 `www.` / 默认端口 / fragment / 尾斜杠 / `index.html` / utm 等追踪参数，query 按 key 排序，arXiv 版本号归一）、`title_hash`（NFKC + 小写 + 去标点 + `zh:`/`en:` 语言前缀 + sha1 前 16 位）。
   - 窗口分层：`canonical_id` / `url_canon` 命中即判重（无窗口）；`title_hash` 仅在 ±7 天对称窗口内判重；保留原有 48h Jaccard>0.28 事件聚类与 24h 半衰期热度。
   - `event_articles` 新增并回填三列 + 索引；旧库通过 `PRAGMA table_info` 幂等迁移。
   - 新增只读跨管线指纹接口 `GET /api/v1/agent/fingerprints?since=YYYY-MM-DD`（输出三键 + eventId + topics），供 Hermes / Codex 消费。
3. **单一事实源信源包 (`presets/personal-ai.json` → `server/seed.ts`)**：
   - `seed.ts` 删除硬编码的 20 条源清单，改为直接读取 `presets/personal-ai.json` 的 `sharedSources`；按 `url_canon` 幂等 upsert，并为 preset 托管源打 `preset_managed=1` 标记。切换纯净个人模式时不再按 url 补回旧源，被 preset 移除的托管源会被清理，用户自建源保留。
4. **后台定时调度与飞书 5 段式每日推送 (`server/engine/scheduler.ts` + `server/integrations/pusher.ts`)**：
   - 持久化调度配置与执行日志，按北京时间（`Asia/Shanghai`，默认 `08:30`）定时推送且同一自然日自动防重。
   - 飞书自定义机器人 `interactive` 5 段式卡片（Header 蓝/青/红主题色 + `<=3` 条核心结论 + `hr` 分块事件 + 边界核实 `note` + 底部 2 个 Web 跳转按钮），支持官方 `HMAC-SHA256` 签名密钥（保存后脱敏，永不回传明文）与 Dry-Run 校验。
5. **纯净个人模式 + B 端 3 步快速配置器 (`presets/` + `server/engine/presets.ts`)**：
   - 一键切换纯净个人零干扰模式（自动隐藏多租户管理栏，仅保留今日热点 / 每日简报 / 设置），刷新持久化，并支持随时一键载入企业演示数据。
   - 声明式 `presets/schema.json` + 内置 `personal_ai_radar_v1` 与 `enterprise_retail_jewelry_ctf_v1`（3 必选 + 1 可选角色），支持 5 秒核心实体词替换、演示单群/生产分群飞书投递、自定义 JSON 导入，以及免重爬复用共享事实底座。
6. **Agent-First 与私有化部署就绪**：
   - 开放 `/api/v1/agent/events`、`/api/v1/agent/briefing` 与 `/api/v1/agent/fingerprints` 接口；内置 `Dockerfile`、`docker-compose.yml`、OpenAI 兼容模型路由与 `db/postgres_rls_schema.sql`。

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

端到端自动化验收（含真实联网抓取）：
```bash
npm run test:e2e        # = npx tsx scripts/e2e-verify.ts
```

离线单元测试（三键去重 / 适配器 / 单一事实源 seed，无需外网）：
```bash
npm test                # = npx tsx scripts/test-dedupe.ts
npm run typecheck       # = tsc --noEmit
```

## PostgreSQL 隔离验证

当前服务端只使用 SQLite，设置 `DATABASE_URL` 不会切换数据库。下面的 Bash 命令在独立容器中初始化 PostgreSQL 16，再重放 schema 并运行 SQL 测试。数据只写入内存，不发布端口。

```bash
(
  set -eu
  cid=$(docker run -d --rm --network none --tmpfs /var/lib/postgresql/data:rw,size=512m \
    -e POSTGRES_USER=hotai -e POSTGRES_DB=hotai_intel -e POSTGRES_PASSWORD=local_test_only \
    -v "$PWD/db/postgres_rls_schema.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro" \
    pgvector/pgvector:pg16)
  trap 'docker rm -fv "$cid" >/dev/null' EXIT
  for i in {1..90}; do
    docker exec "$cid" pg_isready -q -h 127.0.0.1 -U hotai -d hotai_intel && break
    if [ "$i" = 90 ]; then docker logs "$cid"; exit 1; fi
    sleep 1
  done
  docker exec -i "$cid" psql -X -v ON_ERROR_STOP=1 -U hotai -d hotai_intel \
    -f /docker-entrypoint-initdb.d/01-schema.sql -f - < scripts/test-postgres.sql
)
```

测试以初始化账号建表和造数，再切换到非表所有者、无 `BYPASSRLS` 的角色，最后回滚。应用接入时应由可信服务验证身份，在每个事务内通过 `SET LOCAL` 设置 `app.current_tenant_id` 和 `app.current_org_id`。这些参数可以由数据库客户端自行设置，不应向终端用户开放该连接，也不要使用 Compose 的初始化超级用户作为应用账号。

租户内共享组织目录、租户级信源和事件。组织私有数据按组织隔离，允许读取已启用继承的直属上级策略和信源，以及明确上报给本组织的视角。公共池对普通角色只读。已有数据卷不会自动重跑初始化脚本。

## 环境变量说明（参考 `.env.example`）
复制 `.env.example` 为 `.env` 后按需填入：
- `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_FAST_MODEL` / `LLM_STRONG_MODEL`：OpenAI 兼容大模型网关（留空时自动使用零 Key 启发式引擎）。
- `PUBLIC_WEB_URL`：飞书卡片底部按钮的跳转地址（默认 `http://127.0.0.1:3001`）。
- `SCHEDULER_ENABLED` / `SCHEDULER_CRAWL_INTERVAL_MINUTES` / `SCHEDULER_DAILY_PUSH_TIME` / `SCHEDULER_TIMEZONE`：后台 Cron 调度默认参数。
- 飞书 Webhook URL 与可选签名密钥 `secret` 直接在 Web 界面「每日简报 / 企微飞书推送」中配置并持久化到 SQLite（密钥脱敏展示）。
- `GITHUB_TOKEN` / `GITHUB_CACHE_TTL_MINUTES` / `GITHUB_HOURLY_BUDGET`：GitHub Releases API 限流与缓存（匿名配额 60 次/小时/IP；留空 token 时走 ETag 条件请求 + 45 分钟缓存 + 40 次/小时预算）。
- `OPENROUTER_NEW_MODEL_WINDOW_DAYS`：OpenRouter Models 适配器只收录最近 N 天内 `created` 的新模型（默认 30）。
