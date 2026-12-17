import assert from 'node:assert/strict';
import { classifyCompany } from './lib/classify.mjs';
import { buildHealth, scoreCompany, bandPick } from './lib/score.mjs';
import { evaluateSignals } from './lib/signals.mjs';
import { buildExplanation } from './lib/explain.mjs';
import { parseCodeInput } from './lib/normalize.mjs';
import { percentileFromSeries, computeTtmMap, cagr, priorYear, convertUnits } from './lib/calc.mjs';
import { BANDS } from './lib/config.mjs';

let passed = 0;
function test(name, fn) { try { fn(); passed += 1; console.log('  PASS ' + name); } catch (e) { console.error('  FAIL ' + name + ' :: ' + e.message); throw e; } }
function baseMetrics(over = {}) {
  return {
    market: 'A', code: '000001', displayCode: '000001.SZ', name: '样本公司', industry: '食品加工', isFinancial: false,
    currency: 'CNY', quoteCurrency: 'CNY', price: 20, marketCap: 400e8, marketCapRep: 400e8, shares: 20e8, asOf: '2026-12-16',
    pe: 18, pb: 2.5, ps: 3, pcf: 12, div_yield: 2.5, pe_pct: 40, pb_pct: 40, ps_pct: 40, pcf_pct: 40, div_pct: null,
    peg: 1.2, g_rev: 10, g_np: 12, g_rev_3y: 12, g_np_3y: 12, roe: 14, roe_3y_mean: 13,
    debt: 40, debt_prev: 38, current: 1.8, gross_margin: 30, gross_margin_prev: 29, gross_margin_change: 1,
    inv: 10e8, ar: 5e8, inv_g: 5, ar_g: 5, inv_gap: -5, ar_gap: -5,
    ocf: 1e8, capex: 0.3e8, fcf: 0.7e8, ocf_np: 1.0, ocf_latest: 1e8, ocf_history: [1e8, 1e8, 1e8], ocf_np_history: [1.0, 1.0, 1.0],
    ocf_consecutive_neg: 0, ocf_np_3_all_available: true, np_latest: 1e8, np_prev_same: 0.9e8,
    cash: 50e8, fixed: 20e8, lte: 3e8, ire: 0, parentEquity: 200e8,
    cash_ratio: 12.5, cash_to_liab: 0.5, fixed_ratio: 5, lte_ratio: 0.75, ire_ratio: 0, bps: 10, bps_price: 0.5,
    np_history_annual: [1e8, 0.9e8, 0.8e8, 0.7e8, 0.6e8], np_growth_series: [14, 12, 11, 10, 9], np_annual_all_positive: true,
    g_np_latest2: [12, 10], negative_periods_6: 0, periods_available_6: 6, deduct_annual: [1e8, 0.9e8], deduct_available: [1e8, 0.9e8],
    dividend_years: 5, dividend_interrupted: false, payout_ratio: 50, shares_growth_3y: 0,
    latest_report_date: '2026-09-30', latest_announce_date: '2026-10-31', days_since_report: 46,
    na: {}, ...over
  };
}
function run(m) {
  const c = classifyCompany(m, m.market);
  const s = scoreCompany(m, c);
  const sig = evaluateSignals(m, c, s);
  const ex = buildExplanation({ m, classification: c, score: s, signals: sig, durationMs: 1234 });
  return { c, s, sig, ex };
}

console.log('== 基础函数 ==');
test('代码归一：600519 / 600519.SH / 00700 / 0700.HK / SH600519', () => {
  assert.equal(parseCodeInput('600519').displayCode, '600519.SH');
  assert.equal(parseCodeInput('600519.SH').displayCode, '600519.SH');
  assert.equal(parseCodeInput('000001').displayCode, '000001.SZ');
  assert.equal(parseCodeInput('920001').displayCode, '920001.BJ');
  assert.equal(parseCodeInput('00700').displayCode, '00700.HK');
  assert.equal(parseCodeInput('0700.HK').code, '00700');
  assert.equal(parseCodeInput('SH600519').market, 'A');
  assert.equal(parseCodeInput('贵州茅台').fromName, true);
});
test('bandPick 边界', () => {
  assert.equal(bandPick(29.9, BANDS.health.h1.bands).pts, 20);
  assert.equal(bandPick(30, BANDS.health.h1.bands).pts, 15);
  assert.equal(bandPick(0.5, BANDS.fast.v1.bands).pts, 50);
  assert.equal(bandPick(0.51, BANDS.fast.v1.bands).pts, 42);
  assert.equal(bandPick(-10, BANDS.health.h4.bands).pts, 20);
  assert.equal(bandPick(0, BANDS.health.h4.bands).pts, 15);
  assert.equal(bandPick(30, BANDS.slow.d2.bands).pts, 18);
  assert.equal(bandPick(18.44, BANDS.slow.d2.bands).pts, 10);
});
test('percentile 剔除负值且样本不足为 N/A', () => {
  const r = percentileFromSeries([1, 2, 3, -5, 0, 4], 2.5, { minSample: 4 });
  assert.equal(r.pct, 50);
  assert.equal(r.sample, 4);
  assert.equal(percentileFromSeries([1, 2, 3], 2, { minSample: 4 }).pct, null);
  assert.equal(percentileFromSeries([1, 2, 3, 4], -2, { minSample: 4 }).pct, null);
});
test('CAGR 与 TTM', () => {
  const c = cagr([121, 100], 3);
  assert.equal(c.years, 1); assert.ok(Math.abs(c.value - 21) < 1e-9);
  const c2 = cagr([121, 110, 100], 3);
  assert.equal(c2.years, 2); assert.ok(Math.abs(c2.value - 10) < 1e-9);
  assert.equal(cagr([100, 50, -5], 3).value, null);
  assert.equal(priorYear('2024-02-29'), '2023-02-28');
  const rows = [
    { REPORT_DATE: '2025-12-31 00:00:00', REV: 100 },
    { REPORT_DATE: '2026-03-31 00:00:00', REV: 30 },
    { REPORT_DATE: '2026-06-30 00:00:00', REV: 60 },
    { REPORT_DATE: '2025-06-30 00:00:00', REV: 50 }
  ];
  const ttm = computeTtmMap(rows, 'REV');
  assert.equal(ttm.get('2026-06-30'), 110);
  assert.equal(convertUnits([{ a: 1, eps: 2 }], 1e4, new Set(['eps']))[0].a, 10000);
});

console.log('== 健康分 / N/A 重归一化 ==');
test('STABLE 基准分类 + 买入信号触发 + 可解释文本', () => {
  const { c, s, sig, ex } = run(baseMetrics());
  assert.equal(c.category.key, 'STABLE');
  assert.equal(s.total, 77.1);
  assert.equal(s.conclusion, '值得重点研究');
  assert.equal(sig.buy.triggered, true);
  assert.equal(sig.sell.triggered, false);
  assert.ok(ex.fullText.includes('【分类】稳定增长'));
  assert.ok(ex.fullText.includes('R5'));
  assert.ok(ex.fullText.includes('B1'));
  assert.ok(ex.fullText.includes('不构成投资建议'));
  assert.ok(ex.fullText.includes('0.45×估值分'));
});
test('健康分缺一项按剩余 4 项重归一化', () => {
  const m = baseMetrics({ ar_gap: null, na: { ar_gap: '数据源不提供' } });
  const h = buildHealth(m);
  assert.equal(h.score, 75);
  assert.equal(h.rawSum, 60); assert.equal(h.rawMax, 80);
  assert.equal(h.items.find((x) => x.key === 'h5').available, false);
});
test('金融业 H1/H3/H5 固定 N/A', () => {
  const m = baseMetrics({ isFinancial: true, industry: '银行Ⅱ', name: '样本银行', ar_gap: null, inv_gap: -5, na: {} });
  const h = buildHealth(m);
  assert.equal(h.items.filter((x) => !x.available).length, 3);
  assert.equal(h.score, 75);
});
test('健康分全部可用时五项合计 80/100', () => {
  const m = baseMetrics({ debt: 40, ocf_np: 1.0, current: 1.8, inv_gap: -5, ar_gap: -5 });
  assert.equal(buildHealth(m).score, 75); // 15*5=75
});

console.log('== 六类分类与 R0/R7 ==');
test('R4 快速增长', () => {
  const m = baseMetrics({ name: '成长科技', industry: '软件服务', g_np_3y: 28, g_rev_3y: 25, g_np: 25, marketCap: 200e8, roe: 18, peg: 0.8, pe: 22, cash_ratio: 5 });
  const { c, s, sig } = run(m);
  assert.equal(c.category.key, 'FAST');
  assert.equal(c.category.rule, 'R4');
  assert.equal(s.categoryName, '快速增长');
  assert.ok(sig.buy.conditions.some((x) => x.code === 'B4-1' && x.met === true));
});
test('R6 缓慢增长', () => {
  const m = baseMetrics({ name: '稳定公用', industry: '电力', g_np_3y: 4, g_rev_3y: 3, g_np: 3, div_yield: 4.5, payout_ratio: 55, dividend_years: 5, np_growth_series: [4, 3, 2, 1, 0.5] });
  const { c } = run(m);
  assert.equal(c.category.key, 'SLOW');
  assert.equal(c.category.rule, 'R6');
});
test('R2 周期（A 股白名单 + 极差>40pp）', () => {
  const m = baseMetrics({ name: '周期钢铁', industry: '钢铁', g_np_3y: 8, g_rev_3y: 7, g_np: 5, np_growth_series: [50, -20, 30, 10, 5], pe_pct: 20, pb_pct: 80, pb: 1.2 });
  const { c, s, sig } = run(m);
  assert.equal(c.category.key, 'CYCLICAL');
  assert.equal(c.category.rule, 'R2');
  assert.equal(sig.sell.triggered, true);
  assert.ok(sig.sell.triggeredReasons.some((x) => x.code === 'S-OVER-1'));
});
test("R2' 港股兜底（无行业，极差>60pp，hits 用 60）", () => {
  const ok = baseMetrics({ market: 'HK', name: '港股周期', industry: null, g_np_3y: 8, g_rev_3y: 7, np_growth_series: [55, -20, 20, 10, 5], marketCap: 200e8 });
  assert.equal(classifyCompany(ok, 'HK').category.key, 'CYCLICAL');
  const no = baseMetrics({ market: 'HK', name: '港股一般', industry: null, g_np_3y: 8, g_rev_3y: 7, np_growth_series: [40, -15, 10, 5, 0], marketCap: 200e8 });
  assert.notEqual(classifyCompany(no, 'HK').category.key, 'CYCLICAL');
});
test('R1 困境反转（含周期双重属性标记）', () => {
  const m = baseMetrics({ name: '困境公司', industry: '钢铁', negative_periods_6: 2, np_latest: 1e8, ocf_latest: 2e8, debt: 50, np_prev_same: -1e8, np_growth_series: [0, 0, 0, 0, 0], pe_pct: 80, pb_pct: 20 });
  const { c } = run(m);
  assert.equal(c.category.key, 'TURNAROUND');
  assert.equal(c.category.rule, 'R1');
  assert.equal(c.category.doubleAttribute, '周期/困境反转双重属性');
});
test('R3 隐蔽资产 + 代理提示', () => {
  const m = baseMetrics({ name: '资产公司', pb: 0.5, bps: 10, cash_ratio: 35, fixed_ratio: 20, lte_ratio: 5, pe_pct: 30, ps_pct: 30 });
  const { c, ex } = run(m);
  assert.equal(c.category.key, 'ASSET');
  assert.equal(c.category.rule, 'R3');
  assert.ok(ex.risks.some((r) => r.includes('代理')));
});
test('R7 未分类：只给健康分，不给投资结论与信号', () => {
  const m = baseMetrics({ name: '未分类样本', g_np_3y: 8, g_rev_3y: 8, g_np: 6, div_yield: 1.0, peg: 3, np_growth_series: [8, 7, 6, 5, 4], payout_ratio: 20 });
  const { c, s, sig, ex } = run(m);
  assert.equal(c.category.key, 'UNCLASSIFIED');
  assert.equal(c.category.rule, 'R7');
  assert.equal(s.total, null);
  assert.equal(s.conclusion, '无法归类');
  assert.ok(s.health.score !== null);
  assert.equal(sig.applicable, false);
  assert.ok(ex.fullText.includes('无法归类'));
  assert.ok(!ex.fullText.includes('【结论】观望'));
});
test('R0 V1 ST 直接否决，不打分', () => {
  const m = baseMetrics({ name: '*ST样本' });
  const { c, s, sig, ex } = run(m);
  assert.equal(c.category.key, 'VETO');
  assert.equal(c.r0Triggered, true);
  assert.ok(c.veto.triggered.some((x) => x.code === 'V1'));
  assert.equal(s.total, null);
  assert.equal(s.conclusion, '直接否决');
  assert.equal(sig.applicable, false);
  assert.ok(ex.fullText.includes('直接否决'));
  assert.ok(!ex.fullText.includes('【总分】\n  总分'));
});
test('R0 V4 高负债否决；V10 小市值否决', () => {
  const m1 = baseMetrics({ debt: 90 });
  const c1 = classifyCompany(m1, 'A');
  assert.ok(c1.veto.triggered.some((x) => x.code === 'V4'));
  const m2 = baseMetrics({ market: 'HK', marketCap: 2e8, name: '小港股' });
  const c2 = classifyCompany(m2, 'HK');
  assert.ok(c2.veto.triggered.some((x) => x.code === 'V10'));
});
test('买入信号未满足条件时不触发', () => {
  const m = baseMetrics({ pe_pct: 70, pe: 25 });
  const { s, sig } = run(m);
  assert.equal(s.total < 75, true);
  assert.equal(sig.buy.triggered, false);
  assert.ok(sig.buy.failed.some((x) => x.includes('B4')));
  const m2 = baseMetrics({ debt: 60, current: 1.0, ocf_np: 0.5, inv_gap: 15, ar_gap: 15, pe: 25, pe_pct: 80 });
  const r2 = run(m2);
  assert.equal(r2.sig.buy.triggered, false);
  assert.ok(r2.s.total < 60);
});
test('数据缺失不填 0：N/A 并在解释中显式提示', () => {
  const m = baseMetrics({ pe_pct: null, ps_pct: null, pcf_pct: null, inv_gap: null, ar_gap: null, na: { pe_pct: '有效样本不足', ps_pct: '无历史', pcf_pct: '无历史', inv_gap: '数据源不提供', ar_gap: '数据源不提供' } });
  const { s, ex } = run(m);
  const v = s.sections.find((x) => x.key === 'V');
  assert.equal(v.items.find((i) => i.key === 'v2').available, false);
  assert.equal(v.items.find((i) => i.key === 'v2').display, '数据源不提供');
  assert.ok(ex.risks.some((r) => r.includes('重归一化')));
  assert.ok(Number.isFinite(s.total));
});
console.log('\n== 取数层与筛选新增用例 ==');
const { createEastmoneySource } = await import('./lib/sources/eastmoney.mjs');
const { createHithinkSource, toThsCode } = await import('./lib/sources/hithink.mjs');
assert.equal(toThsCode('920107'), '920107.BJ');
assert.equal(toThsCode('600519'), '600519.SH');
assert.equal(toThsCode('000001'), '000001.SZ');
const { mergeThsIntoARaw } = await import('./lib/ths-merge.mjs');
const { coarseScore } = await import('./lib/screener.mjs');
const truncRows = Array.from({ length: 250 }, (_, i) => ({ SECURITY_CODE: String(600000 + i), TOTAL_MARKET_CAP: 1e9 + i, CLOSE_PRICE: 10, PE_TTM: 12, PB_MRQ: 1.5, PS_TTM: 2, PCF_OCF_TTM: 8, SECURITY_NAME_ABBR: 'T' + i, BOARD_NAME: '测试', TRADE_DATE: '2026-12-16 00:00:00' }));
const calls = [];
const mockEm = createEastmoneySource({ fetchJsonImpl: async (url) => {
  calls.push(url);
  const qs = new URL(url).searchParams;
  const pageSize = Number(qs.get('pageSize'));
  const pageNumber = Number(qs.get('pageNumber'));
  const total = truncRows.length;
  if (pageSize === 1) return { success: true, result: { pages: Math.ceil(total / 1000), count: total, data: truncRows.slice(0, 1) } };
  if (pageSize >= 1000) return { success: true, result: { pages: 1, count: total, data: truncRows.slice(0, 100) } };
  const start = (pageNumber - 1) * pageSize;
  return { success: true, result: { pages: Math.ceil(total / pageSize), count: total, data: truncRows.slice(start, start + pageSize) } };
} });
{
  const res = await mockEm.valueAllForLatestTradeDate(new Date('2026-12-16T10:00:00'));
  assert.equal(res.rows.length, 250);
  assert.equal(res.capped100, true);
  assert.equal(res.splitRequests, 2);
  assert.ok(calls.some((u) => u.includes('pageSize=100') && u.includes('pageNumber=3')));
  console.log('  PASS 东方财富 100 行截断自动拆分：250 行 → 100+100+50，拆分请求 2 次');
  passed += 1;
}
const mockTdx = async () => ({});
const baseRaw = {
  code: '600519', exchange: 'SH', name: '贵州茅台',
  val: { SECURITY_NAME_ABBR: '贵州茅台', TRADE_DATE: '2026-12-16 00:00:00', CLOSE_PRICE: 1500, TOTAL_MARKET_CAP: 1e12, PE_TTM: 22, PB_MRQ: 7, PS_TTM: 10, PCF_OCF_TTM: 18, BOARD_NAME: '白酒' },
  incRows: [{ 日期: '2026-09-30', 营业总收入: 100, 归属母公司净利润: 50, 扣非净利润: 49 }, { 日期: '2025-09-30', 营业总收入: 90, 归属母公司净利润: 45, 扣非净利润: 44 }],
  bsRows: [{ 日期: '2026-09-30', 存货: 600, 流动资产合计: 1000, 流动负债合计: 100, 应收票据及应收账款: 40, 固定资产: 200, 负债合计: 300, 资产合计: 2000, '其中：母公司股东权益': 1500 }],
  cfRows: [{ 日期: '2026-09-30', '经营活动现金流量净额': 60, '购建固定、无形和其他长期资产支付现金': 10 }],
  sharesTables: { 股本构成: [{ 变动日期: '2020-01-01', 总股本: 1250081601 }] }, divTables: {}, perfRows: [], history: []
};
const ms = (y, m, d) => Date.UTC(y, m - 1, d) - 8 * 3600 * 1000;
const thsData = {
  snapshotTimestamp: ms(2026, 12, 17),
  valuation: { pe_ttm: 23.5, pb_mrq: 6.9, ps_ttm: 10.5, pcf_ttm: 17.6 }, snapshot: { last_price: 1500 },
  income: [{ period_end_ms: ms(2026, 9, 30), operating_income: 110, operating_costs: 12, parent_holder_net_profit: 55 }],
  balance: [{ period_end_ms: ms(2026, 9, 30), total_debt: 320, assets_total: 2050, cash: 900, total_current_assets: 1100, accounts_receivable: 5, holder_equity_total: 1600 }],
  cashflow: [{ period_end_ms: ms(2026, 9, 30), act_cash_flow_net: 70, pay_fixed_assets_etc_cash: 12 }],
  indicators: { latest: { report: '2026-3', values: { index_weighted_avg_roe: 25.5 } }, annuals: [{ report: '2025-4', values: { index_weighted_avg_roe: 24 } }, { report: '2024-4', values: { index_weighted_avg_roe: 23 } }, { report: '2023-4', values: { index_weighted_avg_roe: 22 } }] }
};
test('同花顺合并：估值/报表覆盖主源字段并保留通达信独有科目', () => {
  const merged = mergeThsIntoARaw({ raw: baseRaw, ths: thsData, today: '2026-12-16' });
  assert.equal(merged.used, true);
  const r = merged.raw;
  assert.equal(r.val.PE_TTM, 23.5);
  assert.equal(r.val.CLOSE_PRICE, 1500);
  assert.equal(r.val.TOTAL_MARKET_CAP, 1500 * 1250081601);
  const inc = r.incRows.find((x) => x.日期 === '2026-09-30');
  // 同花顺 only 提供营业收入(operating_income)：只覆盖营业收入，营业总收入保留通达信口径
  assert.equal(inc.营业收入, 110);
  assert.equal(inc.营业总收入, 100);
  assert.equal(inc.扣非净利润, 49);
  assert.equal(r.val.TRADE_DATE, '2026-12-17');
  assert.ok(r.incRows.some((x) => x.日期 === '2025-09-30'));
  const bs = r.bsRows.find((x) => x.日期 === '2026-09-30');
  assert.equal(bs.负债合计, 320);
  assert.equal(bs.存货, 600);
  assert.equal(bs.应收票据及应收账款, 40);
  assert.equal(r.cfRows.find((x) => x.日期 === '2026-09-30').经营活动现金流量净额, 70);
  assert.equal(r.thsMeta.indicatorsUsed, true);
  assert.equal(r.thsIndicators.latest.values.index_weighted_avg_roe, 25.5);
});
let hkCalls = 0;
const mockHk = createHithinkSource({ resolveKey: async () => 'test-key', fetchJsonImpl: async (url) => {
  hkCalls += 1;
  const qs = new URL(url).searchParams;
  const codes = String(qs.get('thscodes') || '').split(',').filter(Boolean);
  if (codes.length > 60) return { code: 1003, message: '批量超过服务端上限', request_id: 't' };
  return { code: 0, message: 'success', request_id: 't', data: { item: codes.map((c) => ({ thscode: c, pe_ttm: 10 })) } };
} });
{
  const codes = Array.from({ length: 205 }, (_, i) => '6' + String(10000 + i).padStart(5, '0') + (i % 2 ? '.SZ' : '.SH'));
  const res = await mockHk.valuations(codes);
  assert.equal(res.list.length, 205);
  assert.ok(res.chunks >= 5, 'chunks=' + res.chunks);
  assert.ok(res.splits >= 2, 'splits=' + res.splits);
  console.log('  PASS 同花顺批量 100 上限与 1003 自动二分拆分：205 个代码 → ' + res.chunks + ' 次请求，拆分 ' + res.splits + ' 次');
  passed += 1;
}
const batchUrls = [];
const mockBatchHk = createHithinkSource({ resolveKey: async () => 'test-key', fetchJsonImpl: async (url) => {
  batchUrls.push(url);
  const qs = new URL(url).searchParams;
  const codes = String(qs.get('thscodes') || '').split(',').filter(Boolean);
  if (codes.length > 10) return { code: 1003, message: '批量超过上限', request_id: 't' };
  return { code: 0, data: { item: codes.map((c) => ({ thscode: c, timestamp: ms(2026, 9, 30), item: [{ thscode: c, fiscal_year: 2026, fiscal_period: 'Q3', period_end_ms: ms(2026, 9, 30), operating_income: 100, operating_costs: 30, parent_holder_net_profit: 20 }] })) } };
} });
{
  const codes = Array.from({ length: 25 }, (_, i) => '6' + String(10000 + i).padStart(5, '0') + (i % 2 ? '.SZ' : '.SH'));
  const rb = await mockBatchHk.statementBatch('income', codes, { period: 'quarterly', limit: 8 });
  assert.equal(rb.chunks, 3);
  assert.equal(rb.map.size, 25);
  assert.ok(batchUrls.every((u) => u.includes('income-statements-batch') && u.includes('period=quarterly') && u.includes('limit=8')));
  console.log('  PASS 同花顺批量利润表按 ≤10 代码分批并透传 period/limit：25 只 → ' + rb.chunks + ' 批');
  passed += 1;
}
{
  const { deriveL2FromThsIncome } = await import('./lib/screener.mjs');
  const rows = [
    { fiscal_year: 2026, fiscal_period: 'Q3', period_end_ms: ms(2026, 9, 30), operating_income: 1100, operating_costs: 220, parent_holder_net_profit: 550 },
    { fiscal_year: 2026, fiscal_period: 'Q2', period_end_ms: ms(2026, 6, 30), operating_income: 700, operating_costs: 140, parent_holder_net_profit: 350 },
    { fiscal_year: 2025, fiscal_period: 'Q3', period_end_ms: ms(2025, 9, 30), operating_income: 900, operating_costs: 200, parent_holder_net_profit: 500 }
  ];
  const d = deriveL2FromThsIncome(rows);
  assert.equal(d.reportDate, '2026-09-30');
  assert.equal(d.gRev, 22.22);
  assert.equal(d.gNp, 10);
  assert.equal(d.grossMargin, 80);
  assert.equal(d.prevFound, true);
  const d2 = deriveL2FromThsIncome([rows[0], rows[1]]);
  assert.equal(d2.gRev, null);
  assert.equal(d2.gNp, null);
  console.log('  PASS 同花顺 L2 派生：季度累计口径同比与毛利率，缺上年同期记 N/A');
  passed += 1;
}
test('粗筛分数：部分字段缺失按可得分项重归一化并标记粗筛', () => {
  const full = coarseScore({ pe: 8, pb: 0.9, gNp: 32, roe: 20, divYield: 5.2, grossMargin: 55 });
  assert.equal(full.coarsePartial, false);
  assert.equal(full.coarseScore, 100);
  assert.ok(full.coarseNote.includes('CAGR 待深度诊断确认'));
  const partial = coarseScore({ pe: 25, pb: 3.5, gNp: 5, roe: 11, divYield: null, grossMargin: null });
  assert.equal(partial.coarsePartial, true);
  assert.equal(partial.coarseMissing.includes('divYield'), true);
  assert.ok(partial.coarseScore > 0 && partial.coarseScore < 100);
  const none = coarseScore({});
  assert.equal(none.coarseScore, null);
});
console.log('\nSELFTEST OK: ' + passed + ' tests passed');
