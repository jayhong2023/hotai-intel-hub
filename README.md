# HotAI Intel Hub — 多租户 AI 情报聚合中枢 (MVP)

一套兼顾**个人日常使用**、**团队协作**与**大型集团（如周大福集团多级组织）企业演示/私有化交付**的 AI 热点聚合与情报分发平台。

## 核心能力一览
1. **AIHOT 核心流水线**：L1/L2/L3 信源分级门槛 → 双重独立打分 → 事件聚簇 → 48h 窗口 + 24h 半衰期独立信源热度算法。
2. **多租户与树状组织架构**：预置「我的个人情报空间」与「周大福集团（总部战略部 / 珠宝品牌市场部 / 产品研发供应链 / 酒店多元业务）」，支持策略自上而下继承（红线预警强制穿透）、跨级上报（Escalate）与“一鱼多吃”角色化对比。
3. **对话式信源发现 + 后台固定配置**：通过自然语言对话或粘贴 RSS 链接规划信源，一键固化写入后台信源配置表。
4. **企微 / 飞书推送与每日简报**：内置企业微信 Markdown 与飞书交互卡片报文协议，支持无风险演示预览与真实 Webhook 推送。
5. **Agent-First 与私有化部署就绪**：开放 `/api/v1/agent/events` 与 `/api/v1/agent/briefing` 接口；内置 `Dockerfile`、`docker-compose.yml` 与 PostgreSQL RLS 行级隔离 Schema。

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

## 私有化一键部署
```bash
docker compose up -d --build
```
