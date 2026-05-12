# GrowBot AI 投顾 — 数据/分析层架构与路线图

> 本文档随 MVP 增量演进。结合 `/Users/dxm/Downloads/家猫养鸡场-估值视角的过热与埋伏分析-share版.xlsx` 中的判定框架。

---

## 当前 MVP 已具备能力（本次更新后）

| 模块 | 文件 | 说明 |
|---|---|---|
| 行情指数（A/H/美/亚太/欧洲） | `lib/providers/marketProvider.ts` | 腾讯实时报价 + 东财 K 线 |
| 板块当日行情（含 PE/PB） | `lib/providers/marketProvider.ts` `fetchEastmoneySectors` | 同名父板块合并、有 PE-TTM/PB |
| **行业冷热全图（新）** | `lib/providers/industryProvider.ts` | 申万行业 + 6 类警惕/埋伏分类 |
| **顶部 8 维信号（新）** | `lib/analysis/topSignals.ts` + `lib/providers/sentimentProvider.ts` | 估值+资金+情绪综合判定 |
| 大V/资讯抓取 | `lib/scrapers/jin10.ts` `eastmoney.ts` `cls.ts` `xueqiu.ts` | 金十+研报+财联社+雪球 |
| LLM 适配层（新） | `lib/llm/adapter.ts` | Claude + DeepSeek 多源 fallback |
| LLM 决策（旧） | `lib/claude.ts` | 仍在使用，后续迁移到 adapter |
| API 路由 | `app/api/{market,industry,signals/top,kol/*,brief,diagnosis,positions,profile,funds/*,ocr}` | |

---

## 开源项目复用清单（已落地 / 可继续接入）

### ✅ 已直接抄/对接的接口

- **东方财富 push2 / datacenter-web 系列** — 行情、板块 PE/PB、两融、行业资金流（无 token，无依赖）
- **腾讯股票 qt.gtimg.cn** — A/H/美股实时报价（GBK 编码，已处理）
- **金十数据 flash-api** — 财经快讯
- **财联社 cls.cn/nodeapi** — 电报（与 AKShare `stock_telegraph_cls` 数据源一致）
- **雪球 v4/statuses 公开接口** — 热门时间线（pysnowball 同源；需 cookie 预热）
- **乐咕乐股 legulegu.com** — 申万行业 PE/PB/股息率 + 历史分位（接口名非公开，已做多路径 fallback）

### 🔜 推荐继续接入（按优先级）

| 优先级 | 项目 / 数据源 | 用途 | 集成方式 |
|---|---|---|---|
| P0 | [akfamily/akshare](https://github.com/akfamily/akshare) | 真实历史 PE 分位、北向 20 日累计、新增开户 | **建议起 Python sidecar**（FastAPI），TS 前端通过 HTTP 调用；或选择性把关键接口在 TS 端复刻爬虫 |
| P0 | [waditu/tushare](https://github.com/waditu/tushare) | 申万二级日行情 + 财务 ROE/净利润同比（计算 D 强者错杀 / E 价值陷阱 必需） | 同上，Python sidecar；要 token |
| P1 | [hugo2046/QuantsPlaybook](https://github.com/hugo2046/QuantsPlaybook) | 行业拥挤度、动量、景气度因子的成熟实现 | 抄因子定义到 `lib/analysis/`，纯计算可在 TS 复刻 |
| P1 | [1nchaos/adata](https://github.com/1nchaos/adata) | 多源融合 + 代理切换 | Python sidecar 兜底 |
| P1 | [sansan0/TrendRadar](https://github.com/sansan0/TrendRadar) | 华尔街见闻 + 多平台新闻聚合 | 直接 docker 起一个，HTTP 取 RSS/JSON |
| P1 | [hsliuping/TradingAgents-CN](https://github.com/hsliuping/TradingAgents-CN) | 多智能体（市场分析师/基本面/情绪）prompt 模板 | 抄 prompt 到 `lib/llm/prompts.ts` |
| P2 | [uname-yang/pysnowball](https://github.com/uname-yang/pysnowball) | 雪球大V timeline 稳定版 | Python sidecar；当前 TS 实现作降级 |
| P2 | [decaywood/XueQiuSuperSpider](https://github.com/decaywood/XueQiuSuperSpider) | Java 雪球爬虫（反爬强） | 仅作为兜底参考 |
| P2 | [ZhuLinsen/daily_stock_analysis](https://github.com/ZhuLinsen/daily_stock_analysis) | 飞书/企微/Telegram 推送 | 抄推送层到 `lib/notify/` |
| P3 | [ArvinLovegood/go-stock](https://github.com/ArvinLovegood/go-stock) | 情绪词典 + prompt 集合 | 借鉴 [Discussion #19](https://github.com/ArvinLovegood/go-stock/discussions/19) 的 prompts |
| P3 | [thuquant/awesome-quant](https://github.com/thuquant/awesome-quant) | 中国 Quant 资源索引 | 找因子原型 |

---

## 架构图（增量后）

```
┌────────────── ① 数据接入 ──────────────┐
│ marketProvider     (行情/板块/PE/PB)    │
│ industryProvider   (申万行业+分位+分类) │← lib/scrapers/legulegu
│ sentimentProvider  (两融/成交额/北向)   │
│ scrapers/{jin10,cls,xueqiu,eastmoney}   │
└────────────────────┬───────────────────┘
                     ↓
┌────────────── ② 分析引擎 (纯规则) ──────────┐
│ analysis/industryClassifier (3警惕+3埋伏)   │
│ analysis/topSignals         (8 维顶部信号)  │
│ agent/diagnosis             (持仓诊断 旧)   │
└────────────────────┬───────────────────────┘
                     ↓
┌────────────── ③ LLM 适配 ──────────────┐
│ llm/adapter (Claude + DeepSeek 多源)   │
│ claude.ts   (旧版，待迁移)              │
└────────────────────┬───────────────────┘
                     ↓
┌────────────── ④ API ─────────────────────┐
│ /api/market    /api/industry            │
│ /api/signals/top                        │
│ /api/kol/*    /api/brief  /api/diagnosis│
└──────────────────────────────────────────┘
```

---

## 待完善的逻辑和工作

### 数据质量（P0）

1. **行业 PE 分位的真实历史口径**
   - 当前 `legulegu` 主源若失败会降级到"东财同日截面 ranking 近似分位"，**不是真实 9 年分位**
   - 解决方案：起 Python sidecar，调 AKShare `stock_index_pe_lg` 或 Tushare `index_dailybasic` 拉 10 年数据，本地 DuckDB 存储
2. **PE-TTM 失真处理**
   - 当某行业含大量亏损股时 PE 飙到几百倍（例：建筑产品 2396 倍），分位失真
   - 解决方案：剔除 PE-TTM > 200 的样本，或用市值加权 PE，或并行用 PB 分位
3. **行业分类口径统一**
   - Excel 用 Wind 四级（146 个），开源能拿到的是申万一/二/三级
   - 当前选定**申万一级（31 个）**作为 MVP，下一步升级到**申万二级（124 个）**
4. **数据源故障切换**
   - 已实现：legulegu → eastmoney 单层 fallback
   - 待加：sentinel 监控 + 告警（数据缺失 30% 以上时通知用户）

### 分析逻辑（P1）

1. **强者突破"产业逻辑成立否"判定**
   - 当前规则只看 ROE+净利润；真正的"AI 算力主线 vs 炒概念"需要 LLM 看新闻/研报判断
   - 实现：`lib/analysis/sectorTheme.ts` + LLM call（喂入近 30 天 CLS 关于该行业的电报）
2. **价值陷阱的"长期需求衰退"判别**
   - 如白酒、啤酒，单看财报看不出
   - 实现：维护一份"长期衰退行业"白名单（人工 + LLM 周更），或喂行业宏观研报给 LLM
3. **回测验证**
   - "PE 分位 < 20% 的行业 1 年后超额收益"未回测，可能存在数据挖掘
   - 实现：Python sidecar 起一个 `backtest.py`，用 Tushare 历史数据
4. **行业轮动模型**
   - 当前是截面温度图，没有"过热行业 → 哪个低估行业接力"的轮动概率矩阵
   - 实现：参考 QuantsPlaybook，引入"动量 + 估值 + 拥挤度"三因子打分
5. **持仓 → 行业映射**
   - 基金重仓股是季报数据（最长滞后 4 个月）
   - 当前代码无映射；下一步：`lib/analysis/holdingMap.ts`，调 `fund_portfolio_hold_em`
6. **大V 共识度聚合**
   - 已采集大V 内容，但未做"行业级共识度统计"
   - 实现：在 `industryProvider` 输出中加一列 `kolMentions: { bullish, bearish }`，与 PE 分位交叉判断
7. **PE 分位变化速度（30 日 Δ）**
   - 加速过热（Δ > +20pct 且当前 > 80%）= 最危险
   - 加速探底（Δ < -15pct 且当前 < 30%）= 接近反转
   - 实现：本地存储行业历史分位序列

### 工程（P2）

1. **大V 抓取合规**
   - 雪球反爬严格，长期高频会被封 IP
   - 待做：IP 池 + 频控（当前 cookie 缓存 30 分钟是基础保护）
2. **新闻去重**
   - 财联社+华尔街见闻 50%+ 重复
   - 待做：用 embedding 相似度去重（可调 Anthropic / OpenAI embedding，或本地 minilm）
3. **prompt 版本管理**
   - 当前 prompt 散落 `claude.ts` 和 `llm/adapter.ts`
   - 待做：统一到 `lib/llm/prompts/`，版本化
4. **持久化**
   - 当前用 `data/store.json`，单机适用
   - 待做：上 SQLite 或 DuckDB 存历史分位、KOL 时间线、日报历史
5. **GitHub Actions 定时**
   - 待加 `.github/workflows/daily.yml`，工作日 17:30 自动跑 brief
6. **多渠道推送**
   - 待加 `lib/notify/{feishu,wecom,email}.ts`（抄 daily_stock_analysis）

### 商业 / 合规

- 雪球大V 内容版权 → 仅自用 OK，对外分享需谨慎
- 投资建议合规 → 输出文案要有"非投资建议"声明
- LLM 幻觉 → 关键数字（如"减仓 25%"）必须来自规则引擎，禁止 LLM 自由生成

---

## 4 周落地路径

| 周 | 目标 | 涉及文件 |
|---|---|---|
| W1 | 接入 AKShare/Tushare（Python sidecar），拿真实 9 年分位 | 新增 `services/python/` |
| W2 | 行业拥挤度 + 动量 + 持仓映射 | `lib/analysis/`, `lib/providers/holdingMap.ts` |
| W3 | LLM 全面迁移到 adapter，加 prompt cache + 大V 共识度 | `lib/llm/`, `lib/claude.ts` 拆分 |
| W4 | 飞书/企微推送 + GitHub Actions 调度 + Dashboard 增加"行业冷热"和"顶部信号"两个面板 | `lib/notify/`, `.github/workflows/`, `app/dashboard/` |

---

## 配置项（环境变量）

新增建议（在 `.env.local` 添加）：

```bash
# 已有
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_BASE_URL=             # 可选，反代

# 新增（可选）
DEEPSEEK_API_KEY=               # 用 DeepSeek 做批量任务降本
DEEPSEEK_BASE_URL=              # 默认 https://api.deepseek.com
TUSHARE_TOKEN=                  # Python sidecar 用
```
