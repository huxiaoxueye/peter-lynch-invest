// 彼得·林奇智能投资系统 · 中央配置（所有阈值、权重、TTL 集中于此）
// 阈值均为林奇理论先验值，未经回测校准。

export const APP = {
  name: '彼得·林奇智能投资系统',
  version: '1.0.0',
  disclaimer: '本系统及其产出的一切结论、评分、信号，均不构成投资建议。所有评分规则是彼得·林奇投资理论的量化近似，阈值未经回测校准。数据来自第三方公开接口与数据插件，可能存在延迟、错误或口径差异。投资决策应基于独立的尽职调查与专业咨询。股市有风险，入市需谨慎。',
  thresholdNote: '阈值未经回测校准',
  cacheNote: '缓存 TTL：单票诊断 7 天；市场筛选 L0–L3 为 24 小时。'
};

export const TIMEOUTS = {
  httpMs: 18000,
  httpRetries: 2,
  cliMs: 45000,
  cliRetries: 2,
  cliBackoffMs: [2000, 6000, 18000],
  directMs: 6000,          // 运行时 context.connector 直连等待上限，超时后回退 CLI
  diagnoseBudgetMs: 120000,
  probeMs: 40000
};

export const CONCURRENCY = {
  connector: 2,            // 插件/CLI 并发上限（方案 P3）
  publicSource: 4,         // 公开源并发上限（批量行情/列表）
  screenJobs: 1
};

export const TTL = {
  diagnoseMs: 7 * 24 * 3600 * 1000,
  screenL0L3Ms: 24 * 3600 * 1000,
  statusLogMax: 120,
  diagnoseCacheMax: 200,
  screenL4Ms: 7 * 24 * 3600 * 1000
};

export const PERCENTILE = {
  years: 5,
  minSample: 250,          // 有效交易日样本下限；不足记 N/A
  excludeNonPositive: true,
  minDailyPriceRows: 250
};

export const FINANCIAL_RE = /银行|保险|证券|多元金融/;

// 周期行业白名单（§3.3）。匹配 A 股行业字段（东方财富 BOARD_NAME / PUBLISHNAME），按子串匹配。
export const CYCLICAL_INDUSTRIES = [
  '钢铁','煤炭开采','焦炭','有色金属','工业金属','贵金属','小金属',
  '化学原料','化学制品','化纤','橡胶','塑料','建材','水泥','玻璃',
  '石油石化','油服工程','航运港口','造纸印刷','工程机械',
  '乘用车','商用车','汽车零部件','房地产','房屋建设',
  '半导体','面板','光伏设备','电池','农林牧渔','船舶制造','电力','热力','燃气'
];

export const ST_RE = /(^|\*|\s)ST|PT|退/;

export const RULES = {
  veto: {
    V1: { label: '证券简称含 ST / *ST / PT / 退', note: '证券简称命中风险警示或退市字样' },
    V2: { label: '每股净资产 BPS ≤ 0', threshold: 0 },
    V3: { label: '最新报告期距今 > 180 天', maxDays: 180 },
    V4: { label: '资产负债率 ≥ 85%（非金融业）', threshold: 85 },
    V5: { label: '流动比率 < 0.8（非金融业）', threshold: 0.8 },
    V6: { label: '经营现金流连续 2 期 < 0', lookback: 2 },
    V7: { label: '存货同比 − 营收同比 > 50pp（非金融业）', threshold: 50 },
    V8: { label: '应收同比 − 营收同比 > 50pp（非金融业）', threshold: 50 },
    V9: { label: '扣非归母净利润连续 2 年为负', lookback: 2 },
    V10: { label: '市值低于下限（A 股 < 5 亿人民币 / 港股 < 3 亿港元）', minA: 5e8, minHK: 3e8 },
    V11: { label: '现金流质量红旗：ocf_np < 0.3 连续 3 期且 ar_gap > 20pp', ocfNp: 0.3, periods: 3, arGap: 20 }
  },
  classify: {
    R1: { lookbackPeriods: 6, minNegativePeriods: 2, debtMax: 75 },
    R2: { growthLookback: 5, minNegativeGrowth: 1, rangeA: 40, rangeHK: 60 },
    R3: { pbMax: 0.6, cashRatio: 0.3, fixedRatio: 0.5, lteRatio: 0.3, ireRatio: 0.3 }, // 比率制（比例值，非百分数）
    R4: { cagrMin: 20, gNpMin: 15, mcapMaxA: 500e8, mcapMaxHK: 300e8, roeMin: 10 },
    R5: { cagrLo: 10, cagrHi: 20, profitYears: 5, mcapMinA: 300e8, mcapMinHK: 150e8 },
    R6: { cagrMax: 10, divYieldMin: 3 },
    R7: {}
  },
  conclusion: { key: 75, watch: 60, wait: 45 }
};

// 通用分档：按顺序首个命中生效。支持 min/max（含）、minExcl/maxExcl（不含）。
// 未命中且存在 fallback 时返回 fallback；否则返回 null（应由调用方按 N/A 处理）。
export const BANDS = {
  health: {
    h1: { label: 'H1 负债率', unit: '%', bands: [
      { maxExcl: 30, pts: 20, label: '<30%' }, { maxExcl: 45, pts: 15, label: '30–45%' },
      { maxExcl: 60, pts: 10, label: '45–60%' }, { maxExcl: 75, pts: 5, label: '60–75%' },
      { pts: 0, label: '≥75%' }
    ]},
    h2: { label: 'H2 现金流质量', unit: '倍', bands: [
      { min: 1.2, pts: 20, label: '≥1.2' }, { min: 1.0, pts: 15, label: '1.0–1.2' },
      { min: 0.7, pts: 10, label: '0.7–1.0' }, { min: 0.4, pts: 5, label: '0.4–0.7' },
      { pts: 0, label: '<0.4 或净利≤0' }
    ]},
    h3: { label: 'H3 流动比率', unit: '倍', bands: [
      { min: 2.5, pts: 20, label: '≥2.5' }, { min: 1.8, pts: 15, label: '1.8–2.5' },
      { min: 1.2, pts: 10, label: '1.2–1.8' }, { min: 1.0, pts: 5, label: '1.0–1.2' },
      { pts: 0, label: '<1.0' }
    ]},
    h4: { label: 'H4 存货健康', unit: 'pp', bands: [
      { max: -10, pts: 20, label: '≤−10pp' }, { max: 0, pts: 15, label: '−10~0pp' },
      { max: 10, pts: 10, label: '0~10pp' }, { max: 25, pts: 5, label: '10~25pp' },
      { pts: 0, label: '>25pp' }
    ]},
    h5: { label: 'H5 应收健康', unit: 'pp', bands: [
      { max: -10, pts: 20, label: '≤−10pp' }, { max: 0, pts: 15, label: '−10~0pp' },
      { max: 10, pts: 10, label: '0~10pp' }, { max: 25, pts: 5, label: '10~25pp' },
      { pts: 0, label: '>25pp' }
    ]}
  },
  fast: {
    g1: { label: 'G1 净利 CAGR', bands: [{ min: 30, pts: 40, label: '≥30%' }, { min: 20, pts: 32, label: '20–30%' }, { min: 15, pts: 24, label: '15–20%' }, { min: 10, pts: 12, label: '10–15%' }, { pts: 0, label: '<10%' }] },
    g2: { label: 'G2 营收 CAGR', bands: [{ min: 25, pts: 25, label: '≥25%' }, { min: 15, pts: 20, label: '15–25%' }, { min: 10, pts: 12, label: '10–15%' }, { min: 5, pts: 6, label: '5–10%' }, { pts: 0, label: '<5%' }] },
    g3: { label: 'G3 最新净利增速', bands: [{ min: 20, pts: 20, label: '≥20%' }, { min: 10, pts: 15, label: '10–20%' }, { min: 0, pts: 8, label: '0–10%' }, { pts: 0, label: '<0%' }] },
    g4: { label: 'G4 ROE', bands: [{ min: 20, pts: 15, label: '≥20%' }, { min: 15, pts: 12, label: '15–20%' }, { min: 10, pts: 8, label: '10–15%' }, { min: 5, pts: 4, label: '5–10%' }, { pts: 0, label: '<5%' }] },
    v1: { label: 'V1 PEG', bands: [{ max: 0.5, pts: 50, label: '≤0.5' }, { max: 0.8, pts: 42, label: '0.5–0.8' }, { max: 1.0, pts: 34, label: '0.8–1.0' }, { max: 1.3, pts: 22, label: '1.0–1.3' }, { max: 1.8, pts: 10, label: '1.3–1.8' }, { pts: 0, label: '>1.8' }] },
    v2: { label: 'V2 PE 分位', bands: [{ max: 20, pts: 25, label: '≤20%' }, { max: 40, pts: 20, label: '20–40%' }, { max: 60, pts: 14, label: '40–60%' }, { max: 80, pts: 7, label: '60–80%' }, { pts: 0, label: '>80%' }] },
    v3: { label: 'V3 PS 分位', bands: [{ max: 30, pts: 15, label: '≤30%' }, { max: 60, pts: 10, label: '30–60%' }, { max: 85, pts: 5, label: '60–85%' }, { pts: 0, label: '>85%' }] },
    v4: { label: 'V4 PCF 分位', bands: [{ max: 30, pts: 10, label: '≤30%' }, { max: 60, pts: 7, label: '30–60%' }, { max: 85, pts: 3, label: '60–85%' }, { pts: 0, label: '>85%' }] }
  },
  stable: {
    g1: { label: 'G1 净利 CAGR', bands: [{ min: 12, max: 20, pts: 40, label: '12–20%' }, { min: 10, maxExcl: 12, pts: 32, label: '10–12%' }, { min: 8, maxExcl: 10, pts: 24, label: '8–10%' }, { min: 5, maxExcl: 8, pts: 12, label: '5–8%' }, { pts: 0, label: '<5% 或 >20%' }] },
    g2: { label: 'G2 近5年净利增速标准差', bands: [{ max: 5, pts: 30, label: '≤5pp' }, { max: 10, pts: 22, label: '5–10pp' }, { max: 20, pts: 12, label: '10–20pp' }, { pts: 0, label: '>20pp' }] },
    g3: { label: 'G3 ROE', bands: [{ min: 18, pts: 30, label: '≥18%' }, { min: 14, pts: 24, label: '14–18%' }, { min: 10, pts: 15, label: '10–14%' }, { pts: 0, label: '<10%' }] },
    v1: { label: 'V1 PE', bands: [{ max: 10, pts: 35, label: '≤10' }, { max: 15, pts: 28, label: '10–15' }, { max: 20, pts: 20, label: '15–20' }, { max: 28, pts: 10, label: '20–28' }, { pts: 0, label: '>28' }] },
    v2: { label: 'V2 PE 分位', bands: [{ max: 25, pts: 35, label: '≤25%' }, { max: 45, pts: 28, label: '25–45%' }, { max: 65, pts: 18, label: '45–65%' }, { max: 85, pts: 8, label: '65–85%' }, { pts: 0, label: '>85%' }] },
    v3: { label: 'V3 股息率', bands: [{ min: 4, pts: 20, label: '≥4%' }, { min: 3, pts: 16, label: '3–4%' }, { min: 2, pts: 11, label: '2–3%' }, { min: 1, pts: 5, label: '1–2%' }, { pts: 0, label: '<1%' }] },
    v4: { label: 'V4 PCF 分位', bands: [{ max: 40, pts: 10, label: '≤40%' }, { max: 70, pts: 6, label: '40–70%' }, { pts: 0, label: '>70%' }] }
  },
  slow: {
    d1: { label: 'D1 股息率', bands: [{ min: 6, pts: 40, label: '≥6%' }, { min: 5, pts: 34, label: '5–6%' }, { min: 4, pts: 28, label: '4–5%' }, { min: 3, pts: 20, label: '3–4%' }, { min: 2, pts: 10, label: '2–3%' }, { pts: 0, label: '<2%' }] },
    d2: { label: 'D2 分红率', bands: [{ min: 40, max: 70, pts: 25, label: '40–70%' }, { min: 30, maxExcl: 40, pts: 18, label: '30–40%' }, { minExcl: 70, max: 85, pts: 18, label: '70–85%' }, { minExcl: 85, max: 100, pts: 8, label: '85–100%' }, { maxExcl: 30, pts: 10, label: '<30%' }, { pts: 0, label: '>100%' }] },
    d3: { label: 'D3 近5年连续派息年数', bands: [{ min: 5, pts: 20, label: '5年' }, { min: 4, pts: 15, label: '4年' }, { min: 3, pts: 10, label: '3年' }, { pts: 0, label: '<3年' }] },
    d4: { label: 'D4 净利 CAGR', bands: [{ min: 3, pts: 15, label: '≥3%' }, { min: 0, pts: 10, label: '0–3%' }, { pts: 0, label: '<0%' }] },
    v1: { label: 'V1 PE', bands: [{ max: 8, pts: 40, label: '≤8' }, { max: 12, pts: 32, label: '8–12' }, { max: 16, pts: 22, label: '12–16' }, { max: 22, pts: 10, label: '16–22' }, { pts: 0, label: '>22' }] },
    v2: { label: 'V2 PE 分位', bands: [{ max: 30, pts: 30, label: '≤30%' }, { max: 50, pts: 22, label: '30–50%' }, { max: 70, pts: 12, label: '50–70%' }, { pts: 0, label: '>70%' }] },
    v3: { label: 'V3 PB 分位', bands: [{ max: 30, pts: 30, label: '≤30%' }, { max: 60, pts: 20, label: '30–60%' }, { max: 85, pts: 10, label: '60–85%' }, { pts: 0, label: '>85%' }] }
  },
  cyclical: {
    c1: { label: 'C1 PE 分位（反向）', bands: [{ min: 70, pts: 40, label: '≥70%' }, { min: 50, pts: 30, label: '50–70%' }, { min: 35, pts: 20, label: '35–50%' }, { min: 20, pts: 10, label: '20–35%' }, { pts: 0, label: '<20%' }] },
    c2: { label: 'C2 PB 分位', bands: [{ max: 30, pts: 30, label: '≤30%' }, { max: 50, pts: 22, label: '30–50%' }, { max: 70, pts: 12, label: '50–70%' }, { pts: 0, label: '>70%' }] },
    c3: { label: 'C3 ROE 相对3年均值', bands: [{ max: 0.8, pts: 30, label: '≤均值×0.8' }, { max: 1.0, pts: 20, label: '≤均值' }, { max: 1.2, pts: 10, label: '≤均值×1.2' }, { pts: 0, label: '>均值×1.2' }] },
    v1: { label: 'V1 PB', bands: [{ max: 0.8, pts: 40, label: '≤0.8' }, { max: 1.2, pts: 32, label: '0.8–1.2' }, { max: 1.8, pts: 22, label: '1.2–1.8' }, { max: 2.5, pts: 10, label: '1.8–2.5' }, { pts: 0, label: '>2.5' }] },
    v2: { label: 'V2 PS 分位', bands: [{ max: 30, pts: 30, label: '≤30%' }, { max: 60, pts: 20, label: '30–60%' }, { max: 85, pts: 10, label: '60–85%' }, { pts: 0, label: '>85%' }] },
    v3: { label: 'V3 现金/市值', bands: [{ min: 30, pts: 30, label: '≥30%' }, { min: 15, pts: 22, label: '15–30%' }, { min: 0, pts: 12, label: '0–15%' }, { pts: 0, label: '<0%' }] }
  },
  turnaround: {
    t2: { label: 'T2 经营现金流', bands: [{ pts: 25, label: 'OCF≥净利且>0（特殊判断）' }, { minExcl: 0, pts: 18, label: 'OCF>0' }, { pts: 0, label: 'OCF≤0' }] },
    t3: { label: 'T3 毛利率变化', bands: [{ min: 5, pts: 20, label: '提升≥5pp' }, { min: 0, pts: 14, label: '提升0–5pp' }, { pts: 0, label: '下降' }] },
    t4: { label: 'T4 营收增速', bands: [{ min: 10, pts: 20, label: '≥10%' }, { min: 0, pts: 14, label: '0–10%' }, { min: -10, pts: 6, label: '−10~0%' }, { pts: 0, label: '<−10%' }] },
    s1: { label: 'S1 负债率', bands: [{ maxExcl: 40, pts: 35, label: '<40%' }, { min: 40, max: 55, pts: 28, label: '40–55%' }, { minExcl: 55, max: 65, pts: 18, label: '55–65%' }, { minExcl: 65, max: 75, pts: 8, label: '65–75%' }, { pts: 0, label: '≥75%' }] },
    s2: { label: 'S2 流动比率', bands: [{ min: 2.0, pts: 25, label: '≥2.0' }, { min: 1.5, pts: 20, label: '1.5–2.0' }, { min: 1.2, pts: 12, label: '1.2–1.5' }, { min: 1.0, pts: 5, label: '1.0–1.2' }, { pts: 0, label: '<1.0' }] },
    s3: { label: 'S3 现金/负债', bands: [{ min: 1.5, pts: 25, label: '≥1.5' }, { min: 1.0, pts: 18, label: '1.0–1.5' }, { min: 0.6, pts: 10, label: '0.6–1.0' }, { pts: 0, label: '<0.6' }] },
    v1: { label: 'V1 PB', bands: [{ max: 0.6, pts: 50, label: '≤0.6' }, { max: 0.9, pts: 40, label: '0.6–0.9' }, { max: 1.3, pts: 28, label: '0.9–1.3' }, { max: 2.0, pts: 12, label: '1.3–2.0' }, { pts: 0, label: '>2.0' }] },
    v2: { label: 'V2 PS 分位', bands: [{ max: 30, pts: 30, label: '≤30%' }, { max: 60, pts: 20, label: '30–60%' }, { max: 85, pts: 10, label: '60–85%' }, { pts: 0, label: '>85%' }] },
    v3: { label: 'V3 市值', bands: [{ max: 50, pts: 20, label: 'A股<50亿' }, { max: 150, pts: 15, label: '50–150亿' }, { max: 400, pts: 8, label: '150–400亿' }, { pts: 0, label: '>400亿' }] }
  },
  asset: {
    a1: { label: 'A1 PB', bands: [{ max: 0.3, pts: 45, label: '≤0.3' }, { max: 0.45, pts: 38, label: '0.3–0.45' }, { max: 0.6, pts: 30, label: '0.45–0.6' }, { max: 0.8, pts: 15, label: '0.6–0.8' }, { pts: 0, label: '>0.8' }] },
    a2: { label: 'A2 现金/市值', bands: [{ min: 50, pts: 30, label: '≥50%' }, { min: 30, pts: 24, label: '30–50%' }, { min: 15, pts: 15, label: '15–30%' }, { min: 0, pts: 6, label: '0–15%' }, { pts: 0, label: '<0%' }] },
    a3: { label: 'A3 BPS/股价', bands: [{ min: 2.5, pts: 25, label: '≥2.5' }, { min: 1.8, pts: 20, label: '1.8–2.5' }, { min: 1.3, pts: 12, label: '1.3–1.8' }, { pts: 0, label: '<1.3' }] },
    q1: { label: 'Q1 固定资产/市值', bands: [{ min: 80, pts: 35, label: '≥80%' }, { min: 50, pts: 28, label: '50–80%' }, { min: 25, pts: 18, label: '25–50%' }, { pts: 8, label: '<25%' }] },
    q2: { label: 'Q2 长期股权投资/市值', bands: [{ min: 30, pts: 30, label: '≥30%' }, { min: 15, pts: 22, label: '15–30%' }, { min: 5, pts: 12, label: '5–15%' }, { pts: 0, label: '<5%' }] },
    q3: { label: 'Q3 投资性房地产/市值', bands: [{ min: 30, pts: 20, label: '≥30%' }, { min: 15, pts: 14, label: '15–30%' }, { min: 5, pts: 8, label: '5–15%' }, { pts: 0, label: '<5%' }] },
    q4: { label: 'Q4 近3年总股本变化', bands: [{ max: 0, pts: 15, label: '≤0%' }, { max: 10, pts: 10, label: '0–10%' }, { max: 30, pts: 4, label: '10–30%' }, { pts: 0, label: '>30%' }] }
  }
};

export const CATEGORY = {
  FAST:     { key: 'FAST', name: '快速增长', weights: { V: 0.35, G: 0.40, H: 0.25 }, sections: { V: ['v1','v2','v3','v4'], G: ['g1','g2','g3','g4'], H: ['h1','h2','h3','h4','h5'] }, table: 'fast' },
  STABLE:   { key: 'STABLE', name: '稳定增长', weights: { V: 0.45, G: 0.25, H: 0.30 }, sections: { V: ['v1','v2','v3','v4'], G: ['g1','g2','g3'], H: ['h1','h2','h3','h4','h5'] }, table: 'stable' },
  SLOW:     { key: 'SLOW', name: '缓慢增长', weights: { V: 0.40, D: 0.35, H: 0.25 }, sections: { V: ['v1','v2','v3'], D: ['d1','d2','d3','d4'], H: ['h1','h2','h3','h4','h5'] }, table: 'slow' },
  CYCLICAL: { key: 'CYCLICAL', name: '周期', weights: { V: 0.45, C: 0.35, H: 0.20 }, sections: { V: ['v1','v2','v3'], C: ['c1','c2','c3'], H: ['h1','h2','h3','h4','h5'] }, table: 'cyclical' },
  TURNAROUND:{ key: 'TURNAROUND', name: '困境反转', weights: { T: 0.45, S: 0.35, V: 0.20 }, sections: { T: ['t1','t2','t3','t4'], S: ['s1','s2','s3','s4'], V: ['v1','v2','v3'], H: [] }, table: 'turnaround' },
  ASSET:    { key: 'ASSET', name: '隐蔽资产', weights: { A: 0.50, Q: 0.30, H: 0.20 }, sections: { A: ['a1','a2','a3'], Q: ['q1','q2','q3','q4'], H: ['h1','h2','h3','h4','h5'] }, table: 'asset' },
  UNCLASSIFIED: { key: 'UNCLASSIFIED', name: '未分类', weights: {}, sections: { H: ['h1','h2','h3','h4','h5'] }, table: null }
};

export const TURNAROUND_T1 = { turnProfit: 35, shrinkBands: [{ min: 50, pts: 28 }, { min: 20, pts: 18 }], other: 0 };

export const SIGNALS = {
  buy: {
    totalMin: 60, healthMin: 50,
    fast: { pegMax: 1.0, pePctMax: 60 },
    stable: { peMax: 20, pePctMax: 60 },
    slow: { peMax: 15, divYieldMin: 4 },
    cyclical: { pePctMin: 50, pbPctMax: 50, pbMax: 1.5 },
    turnaround: { pbMax: 1.0, t1Min: 20 },
    asset: { pbMax: 0.6, cashRatioMin: 15 }
  },
  sell: {
    fast: { pegMax: 2.0, pePctMax: 85 },
    stable: { peMax: 30, pePctMax: 85 },
    slow: { divYieldMin: 2 },
    cyclical: { pePctMax: 25, pbPctMin: 70 },
    asset: { pbMax: 1.0 },
    deterioration: { gNpMin: -30, debtRiseMax: 15, gapMax: 30, marginDropMax: 10 },
    totalMin: 45
  }
};

export const SCREEN = {
  l1MarketCapMinA: 5e8,
  l1MarketCapMinHK: 3e8,
  l3TopN: 50,
  l5TopN: 30,
  pageSizeA: 1000,
  hkListPageSize: 60,
  quoteBatchSize: 60,
  // 同花顺批量取数（官方 REST 约束：估值快照 ≤100 代码/批，批量财报 ≤10 代码/批；行情快照分页实测单页 6000 可用，1 次覆盖全市场）
  thsPricePageSize: 6000,
  thsValChunk: 100,
  thsStatementChunk: 10,
  thsBatchConcurrency: 2
};

export const SOURCE_NOTES = {
  'hithink': '同花顺官方金融数据 REST（fuyao.aicubes.cn，A 股主源，需 HITHINK_FINANCE_API_KEY）',
  'eastmoney_value': '东方财富 RPT_VALUEANALYSIS_DET（A 股日频估值）',
  'eastmoney_history': '东方财富 RPT_VALUEANALYSIS_DET（5 年日频历史，自算分位）',
  'eastmoney_perf': '东方财富 RPT_LICO_FN_CPD（A 股业绩报表）',
  'eastmoney_hk_f10': '东方财富港股 F10 RPT_HKF10_FN_MAININDICATOR',
  'tencent_quote': '腾讯行情 qt.gtimg.cn',
  'tencent_kline': '腾讯历史日线（未复权）',
  'sina_hk_list': '新浪港股列表 Market_Center.getHKStockData',
  'tdx': '通达信 tdx_api_data',
  'fx': 'Frankfurter（ECB 参考汇率 HKD/CNY）',
  'fx_sina': '新浪外汇 fx_shkdcny',
  'wind': 'Wind Alice（备选/增强）',
  'tushare': 'Tushare（候选，实测调用被拒）'
};
