# 彼得·林奇智能投资系统（Peter Lynch Invest）

基于彼得·林奇投资理论的 A 股与港股投资辅助 Mini App：对单只股票做分类、评分、信号与可解释诊断，并在 A 股、港股主板中做 L0–L5 漏斗式市场筛选。应用运行在 MiniMax Code 桌面端的本地会话中，由页面与本机 Node 服务组成，实时调用数据源，不在本仓库保存任何用户数据。

> **免责声明**：本项目是投资决策辅助工具，**不构成投资建议**，也**不构成对未来收益的保证**。分类、评分、信号均为彼得·林奇投资理论的量化近似，**阈值未经回测校准**；数据来自第三方接口与数据插件，可能存在延迟、错误或口径差异。投资决策请独立判断并自担风险。

## 功能页签

应用包含三个页签：

### 1. 个股诊断

- 输入 A 股 6 位代码（如 `600519`、`600519.SH`）、港股 4–5 位代码（如 `00700`、`0700.HK`）或证券简称（如 `贵州茅台`、`腾讯控股`）。
- 输出：林奇分类及命中依据（六类：快速增长、稳定增长、缓慢增长、周期、困境反转、隐蔽资产；另含 R0 否决）、总分 / 100 与结论档位、可解释的评分拆解（估值/成长/健康等分项）、买入/卖出信号检查、健康分项、风险提示、数据来源与数据时间戳。
- 缺失字段显式显示“数据源不提供”，不使用 0 静默填充；评分时对 N/A 项按可得分项重归一化。
- 单票诊断缓存 7 天；勾选“忽略缓存，重新取数”可强制刷新。
- 页面固定展示“阈值未经回测校准”与“不构成投资建议”。

### 2. 市场筛选

- 支持 **A 股** 与 **港股（主板）**，按 L0–L5 漏斗执行：
  - L0 股票池 → L1 硬过滤 → L2 财务补齐 → L3 粗评排序 → L4 深度诊断 → L5 输出 Top；
  - 可调参数：市值下限（亿）、L3 粗评 Top、L4 深度诊断数量、输出 Top；
  - L3 粗筛分数仅用于排序（不含 3 年 CAGR），结论以 L4 完整诊断及人工核实为准。
- 批量策略：
  - A 股 L0/L2 以同花顺官方金融数据 REST 批量取数为主；东方财富仅补总市值/行业与 ROE/BPS；
  - 港股仍由通达信与东方财富、腾讯、新浪、Frankfurter 等公开源补齐，不使用同花顺官方 REST；
  - 插件并发上限 2，批量接口自动分批；同花顺不可用时 A 股 L0/L2 回退原公开源路径。
- 任务能力：L0–L3 结果缓存 24 小时、L4 单票诊断缓存 7 天；提供进度条（各层耗时与数量）、取消任务、断点续跑；任务状态持续落盘，页面隐藏或服务重启后可继续。
- 结果表格支持按分类、名称/代码筛选与表头排序，点击代码或名称可跳转到个股诊断。

### 3. 数据源状态

- 列出全部数据源及其角色、配置状态、最近探测结果、最近调用耗时与成功/失败次数；支持单个探测与“探测核心源”。
- 展示缓存数量、筛选任务统计、最近任务与调用日志，以及插件通道状态。
- 支持导出/导入状态快照（用于排查与迁移，不含 API Key）。
- 同花顺 Key 仅在 Node 服务端读取，页面只显示“已配置/未配置”，不回显密钥。

## 快速开始

### 环境要求

- **MiniMax Code 桌面端**（macOS / Windows），版本需满足 `engines.mcode >= 3.1.20`（见 `miniapp/miniapp.json`）；请在**本地会话**中打开，云端、SSH 与 Remote Control 会话不会启动本机 Mini App。
- 在 MiniMax Code 中连接并授权 **通达信 `tdx-finance`** 插件：港股三大报表、A 股独有科目与名称检索依赖该插件。
- 可选连接 Wind Alice（`wind-mcp`），仅作备选增强，不阻塞主流程；Tushare 未启用。
- 配置同花顺 API Key（见下节）后可获得完整的 A 股主源能力；未配置时 A 股自动回退到通达信 + 公开源，仍可使用。
- 项目没有第三方 npm 依赖，无需 `npm install`，也没有构建步骤。

### 安装并打开

1. 克隆仓库（或下载 ZIP 解压）：

   ```bash
   git clone https://github.com/huxiaoxueye/peter-lynch-invest.git
   cd peter-lynch-invest
   ```

2. 在 MiniMax Code 桌面端中打开该目录，对 Agent 说：**“帮我安装并打开这个 Mini App”**。仓库根目录就是 Mini App 包根，包含 `.minimax-plugin/plugin.json`、`package.json` 与 `miniapp/miniapp.json`；Agent 会以 `pluginId: peter-lynch-invest` 发布、启动并打开页面（也可由 Agent 用 `miniapp publish` 将 `sourcePath` 指向仓库根目录）。
3. 页面出现在当前会话的侧栏后，先切到「数据源状态」点击 **探测核心源**，确认同花顺与通达信状态，再回到「个股诊断」或「市场筛选」使用。

> 提示：发布后页面通过宿主提供的本地 Node 服务访问数据；Mini App 的运行数据目录由 MiniMax Code 分配，位于仓库之外。

## 环境变量配置

| 变量名 | 用途 | 是否必需 |
|---|---|---|
| `HITHINK_FINANCE_API_KEY` | 同花顺官方金融数据 REST API Key（A 股单票与筛选批量主源） | 建议配置；不配置时 A 股自动回退通达信 + 公开源 |

- **获取 / 管理 Key**：同花顺官方管理页 [https://fuyao.aicubes.cn/admin/](https://fuyao.aicubes.cn/admin/)
- **接口文档 / 官方仓库**：[https://github.com/Hithink-Tech-Org/Financial-API](https://github.com/Hithink-Tech-Org/Financial-API)
- **读取方式**：Node 服务端按“进程环境变量 → Windows 用户级环境变量（`HKCU\Environment`，只读）”的顺序读取；不会写入日志、响应、缓存、快照或前端，也不会提交到本仓库。

**Windows（推荐用户级环境变量）**：在“系统属性 → 环境变量”中新建用户变量 `HITHINK_FINANCE_API_KEY`，或使用：

```powershell
setx HITHINK_FINANCE_API_KEY "<你的 API Key>"
```

设置后重启 Mini App 运行时（必要时重启 MiniMax Code 让宿主继承新环境）。

**macOS / Linux**：在启动 MiniMax Code 的进程环境中导出变量，例如：

```bash
export HITHINK_FINANCE_API_KEY="<你的 API Key>"
```

> 请勿把真实 Key 写入代码、README、Issue、提交记录或截图。不要把含 Key 的文件提交到仓库。

**未配置 Key 时会怎样**：不会报错或阻塞。A 股单票与筛选自动回退到通达信 + 东方财富/腾讯/新浪公开源；「数据源状态」页会显示“未配置 `HITHINK_FINANCE_API_KEY`”。配置后同花顺自动成为 A 股主源；单个同花顺接口失败时按接口回退并记录 warning，其他接口继续可用。

## 数据源口径

| 范围 | 主源 / 补充 | 口径说明 |
|---|---|---|
| A 股单票（行情、估值、财报、ROE） | **同花顺官方金融数据 REST**（`https://fuyao.aicubes.cn`，请求头 `X-api-key`） | 估值/行情取 `valuations/snapshot`、`prices/snapshot`；三大报表取合并报表；ROE 取 `financials/indicators` 的 `index_weighted_avg_roe`。利润表仅提供“营业收入”；季度报表为年初至今累计口径；交易日取快照 `timestamp`。 |
| A 股独有字段 | **通达信** | 营业总收入、存货、固定资产、长期股权投资、投资性房地产、流动负债、归母权益、应收票据及应收账款、股本、分红、名称检索。应收采用通达信“应收票据及应收账款”。 |
| A 股 5 年估值分位 | **东方财富日频序列自算** | `RPT_VALUEANALYSIS_DET` 近 5 年日频数据，分别计算 PE_TTM / PB_MRQ / PS_TTM / PCF_OCF_TTM 分位；亏损或负值日剔除，当前值 ≤0 或有效样本不足 250 日按 N/A。**不是 Wind 直接分位**。 |
| A 股筛选 L0 | 同花顺为主，东方财富补总市值与行业 | 同花顺 `tickers/list`、`prices/snapshot`、`valuations/snapshot`（≤100 代码/批）；同花顺公开 REST 不提供总股本、总市值、行业，故总市值/行业取东方财富快照用于 L1 过滤。 |
| A 股筛选 L2 | 同花顺批量利润表 + 东方财富 ROE/BPS | 同花顺 `income-statements-batch`（每批 ≤10 代码，季度累计口径，最近 8 期）派生营收同比、归母净利同比、毛利率；ROE/BPS 由东方财富业绩报表 `RPT_LICO_FN_CPD` 补充（同花顺指标接口仅支持单票）。部分批次失败时按票回退；全部不可用或无 Key 时回退东财原路径。 |
| 港股 | **通达信 + 公开源**（不使用同花顺官方 REST） | 通达信港股三大报表；东方财富港股 F10（EPS_TTM/BPS/ROE/分红）；腾讯行情与港股历史日线（5 年估值分位价格序列）；新浪港股列表与外汇备用；Frankfurter HKD/CNY 汇率。 |
| 公告日 / 交易日 | 东方财富 + 同花顺快照 | 公告日取东方财富 `NOTICE_DATE`（同花顺 `report_date_ms` 历史行异常，不作为公告日）；交易日优先取同花顺快照日期。 |
| 备选 | Wind Alice、同花顺 iFinD | 仅作备选单票增强；任何一个失败都不阻塞主流程。Tushare 未启用。 |

单位统一换算为元/人民币展示并在页面标注来源；所有缺失字段显式显示“数据源不提供”，不静默填 0。

## 缓存与持久化

- 单票诊断缓存 7 天；市场筛选 L0–L3 缓存 24 小时；L4 走单票诊断/7 天缓存。
- 状态、任务、诊断缓存与临时文件保存在 MiniMax Code 为 Mini App 分配的运行数据目录（`status/`、`cache/diagnose/`、`screen/`、`tmp/`），**不在本仓库内**，也不会随仓库发布。
- 可在「数据源状态」页导出/导入状态快照；快照不包含 API Key。

## 评分与分类说明

- 特征分类遵循彼得·林奇六类框架并设置 R0 否决条件；各分类使用不同的估值、成长/资产、健康分项权重。
- 所有阈值、权重、周期行业白名单、金融业正则与批量参数集中在 `miniapp/node/lib/config.mjs`；阈值均为林奇理论先验值，**未经回测校准**。
- 隐蔽资产、困境反转与周期股识别是量化代理，可能重叠，建议人工核实原始财报。
- 评分缺项按可得分项重归一化，并在解释文本中说明。

## 项目结构

```text
.
├── .minimax-plugin/
│   └── plugin.json                 # MiniMax 插件清单（名称、图标、示例查询）
├── package.json                    # Mini App 入口声明（指向 miniapp/miniapp.json）
├── miniapp/
│   ├── miniapp.json                # Mini App 清单（运行入口、权限、版本要求）
│   ├── client/                     # 页面：原生 HTML/CSS/JS（无构建步骤）
│   │   ├── index.html
│   │   ├── app.js
│   │   ├── charts.js
│   │   └── styles.css
│   └── node/
│       ├── server.mjs              # 本机 Node 服务：API、静态页面、状态与任务接口
│       ├── selftest.mjs            # 单元测试
│       └── lib/
│           ├── config.mjs          # 阈值、权重、TTL、同花顺批量参数
│           ├── classify.mjs        # 分类与 R0 否决
│           ├── score.mjs           # 健康分、分类评分、N/A 重归一化
│           ├── signals.mjs         # 买入/卖出信号
│           ├── explain.mjs         # 可解释文本
│           ├── diagnose.mjs        # 单票诊断编排
│           ├── screener.mjs        # A 股/港股筛选漏斗与任务
│           ├── indicators-a.mjs    # A 股指标口径
│           ├── indicators-hk.mjs   # 港股指标口径
│           ├── ths-merge.mjs       # 同花顺与通达信字段合并
│           ├── calc.mjs / normalize.mjs / util.mjs / http.mjs / channel.mjs / store.mjs
│           └── sources/            # hithink / tdx / eastmoney / tencent / sina / fx / probes
├── docs/
│   └── 彼得林奇智能投资系统-方案设计.md
├── icon.png
├── README.md
└── LICENSE
```

更完整的规则、字段映射、筛选流程与数据源说明见 [方案设计文档 v2.2](docs/彼得林奇智能投资系统-方案设计.md)。

## 运行单元测试

需要 Node.js ≥ 18（仅用内置模块，无需安装依赖）。在仓库根目录执行：

```bash
node miniapp/node/selftest.mjs
```

预期最后一行输出：

```text
SELFTEST OK: 25 tests passed
```

测试只验证纯本地逻辑（分类、评分、信号、解释、代码归一、分位/TTM/CAGR、单位换算、同花顺合并与批量分批等），不访问网络，也不需要 API Key。

## 说明与限制

- 本项目是决策辅助工具，**不构成投资建议**；界面固定显示“阈值未经回测校准”与“不构成投资建议”。
- 数据来自第三方公开接口与数据插件，接口可能限流、变更或出现口径差异；结果会标注来源与取数时间。
- 同花顺官方公开 REST 不提供历史估值序列，5 年估值分位由东方财富日频序列自算；同花顺公开 REST 也不提供总股本、总市值、行业，A 股筛选的市值/行业由东方财富补充。
- 港股不接入同花顺官方 REST；港股财报依赖通达信插件，若未连接则相关字段会显式显示“数据源不提供”。
- 请遵守各数据源的条款与使用限制；请勿在 Issue、日志或截图中暴露 API Key。

## 开源协议

本项目采用 [MIT License](LICENSE)。Copyright (c) 2026 huxiaoxueye。
