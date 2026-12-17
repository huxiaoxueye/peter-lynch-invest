import {
  dateOf, priorYear, minusYears, sortRowsDesc, indexByDate, annualRows, cagr,
  percentileFromObjectRows, grossMargin, consecutiveNegative, currentRatioValue
} from './calc.mjs';
import { num, pctChange, round, fmtDate, mean, daysBetween } from './util.mjs';
import { FINANCIAL_RE, RULES } from './config.mjs';

export function buildAMetrics(raw, now = new Date()) {
  const { name, code, exchange, quote, val, history, perfRows, bsRows, incRows, cfRows, divTables, sharesTables, thsMeta, thsIndicators } = raw;
  const thsUsed = !!thsMeta?.used;
  if (!val) throw new Error('未找到 A 股估值数据：' + code);
  const na = {};
  const sources = {};
  const markNa = (k, reason) => { if (!na[k]) na[k] = reason; return null; };
  const pick = (v, k, reason) => { const x = num(v); if (x === null) markNa(k, reason || '数据源不提供'); return x; };

  const asOf = fmtDate(val.TRADE_DATE) || fmtDate(now);
  const displayName = val.SECURITY_NAME_ABBR || name || code;
  const perf = sortRowsDesc(perfRows || [], ['REPORTDATE']);
  const perfDated = perf.map((r) => ({ ...r, _date: fmtDate(r.REPORTDATE) })).filter((r) => r._date && r._date <= fmtDate(now));
  const latestPerf = perfDated[0] || null;
  const industry = val.BOARD_NAME || latestPerf?.PUBLISHNAME || null;
  const isFinancial = FINANCIAL_RE.test(displayName + ' ' + (industry || ''));

  const price = pick(val.CLOSE_PRICE, 'price', '收盘价缺失');
  const marketCap = pick(val.TOTAL_MARKET_CAP, 'marketCap', '总市值缺失');
  const pe = num(val.PE_TTM); if (pe === null) markNa('pe', 'PE_TTM 缺失');
  const pb = num(val.PB_MRQ); if (pb === null) markNa('pb', 'PB_MRQ 缺失');
  const ps = num(val.PS_TTM); if (ps === null) markNa('ps', 'PS_TTM 缺失');
  const pcf = num(val.PCF_OCF_TTM); if (pcf === null) markNa('pcf', 'PCF_OCF_TTM 缺失');

  // ---------- 5 年估值分位（东方财富 A 股日频估值序列自算） ----------
  const windowStart = minusYears(asOf, 5);
  const windowEnd = asOf;
  const histRows = (history || []).filter((r) => {
    const d = fmtDate(r.TRADE_DATE);
    return d && d >= windowStart && d <= windowEnd;
  });
  const pctMethod = '东方财富 RPT_VALUEANALYSIS_DET 日频估值序列；窗口 5 年（' + windowStart + ' 至 ' + windowEnd + '）；仅保留 >0 的有效值（亏损/负值日剔除）；分位 = 序列中 ≤ 当前值的交易日数 / 有效样本数 × 100；PE_TTM / PB_MRQ / PS_TTM / PCF_OCF_TTM 分别计算';
  const metaPct = { windowStart, windowEnd, method: pctMethod };
  const pctMeta = {};
  function pctFor(key, field, current) {
    const r = percentileFromObjectRows(histRows, field, current, metaPct);
    pctMeta[key] = r;
    if (r.pct === null) markNa(key + '_pct', r.reason);
    return r.pct;
  }
  const pe_pct = pctFor('pe', 'PE_TTM', pe);
  const pb_pct = pctFor('pb', 'PB_MRQ', pb);
  const ps_pct = pctFor('ps', 'PS_TTM', ps);
  const pcf_pct = pctFor('pcf', 'PCF_OCF_TTM', pcf);
  const div_pct = markNa('div_pct', '公开源历史估值序列不含股息率，股息率分位按 N/A 处理');

  // ---------- 股本与分红 ----------
  const shareRows = sortRowsDesc(sharesTables?.['股本构成'] || [], ['变动日期']);
  const latestShareRow = shareRows.find((r) => fmtDate(r['变动日期']) <= asOf) || shareRows[0];
  const shares = num(latestShareRow?.['总股本']) ?? num(quote?.shares);
  if (shares === null) markNa('shares', '总股本缺失');
  let sharesGrowth3y = null;
  if (shares !== null && shareRows.length) {
    const cutoff = minusYears(latestShareRow ? fmtDate(latestShareRow['变动日期']) : asOf, 3);
    const baseRow = shareRows.find((r) => fmtDate(r['变动日期']) <= cutoff);
    const baseShares = num(baseRow?.['总股本']);
    if (baseShares && baseShares > 0) sharesGrowth3y = round(pctChange(shares, baseShares), 2);
    else markNa('shares_growth_3y', '缺少 3 年前股本记录');
  } else markNa('shares_growth_3y', '缺少股本历史记录');

  const divStats = divTables?.dividend_ratio_stats?.[0] || {};
  const tdDivYield = num(divStats['最新股息率']);
  const div_yield = tdDivYield ?? num(quote?.divYield);
  if (div_yield === null) markNa('div_yield', '通达信分红概览与腾讯行情均未提供股息率');
  const payout_ratio = num(divStats['最新年度股利支付率']);
  if (payout_ratio === null) markNa('payout_ratio', '通达信分红概览未提供最新年度股利支付率');
  sources.dividends = '通达信 tdxf10_gg_fhrz 分红概览' + (tdDivYield !== null ? '（最新股息率）' : '') + '；腾讯行情交叉核对';

  const annualPerf = perfDated.filter((r) => r._date.slice(5) === '12-31');
  const last5Perf = annualPerf.slice(0, 5);
  const perfPaid = last5Perf.map((r) => {
    const d = r.ASSIGNDSCRPT;
    if (typeof d !== 'string' || !d.trim()) return false;
    if (/不分配|不派/.test(d)) return false;
    return /派/.test(d);
  });
  const dividend_years = last5Perf.length ? perfPaid.filter(Boolean).length : null;
  if (dividend_years === null) markNa('dividend_years', '缺少年度分红记录');
  const dividend_interrupted = last5Perf.length ? !perfPaid[0] : null;

  // ---------- 利润表 ----------
  const incSorted = sortRowsDesc(incRows || [], ['日期']);
  const bsSorted = sortRowsDesc(bsRows || [], ['日期']);
  const cfSorted = sortRowsDesc(cfRows || [], ['日期']);
  const incByDate = indexByDate(incRows || [], ['日期']);
  const bsByDate = indexByDate(bsRows || [], ['日期']);
  const cfByDate = indexByDate(cfRows || [], ['日期']);
  if (!incSorted.length) throw new Error('通达信 A 股利润表为空：' + code);
  const latestDate = dateOf(incSorted[0], ['日期']);
  const latestInc = incByDate.get(latestDate) || incSorted[0];
  const prevDate = priorYear(latestDate);
  const prevInc = incByDate.get(prevDate) || null;
  // 营业总收入为通达信口径（含其他业务收入等），同花顺 REST 只提供营业收入；
  // 若同花顺新增报告期在通达信尚无营业总收入，则回退到营业收入，避免误标 N/A。
  const revOf = (r) => { const a = num(r?.['营业总收入']); return a !== null ? a : num(r?.['营业收入']); };
  const g_rev = pctChange(revOf(latestInc), revOf(prevInc));
  if (g_rev === null) markNa('g_rev', '最新期或上年同期营业总收入/营业收入缺失/基期为负');
  const g_np = pctChange(latestInc?.['归属母公司净利润'], prevInc?.['归属母公司净利润']);
  if (g_np === null) markNa('g_np', '最新期或上年同期归母净利润缺失/基期为负');
  const gross_margin = grossMargin(latestInc?.['营业收入'], latestInc?.['营业成本']);
  const gross_margin_prev = prevInc ? grossMargin(prevInc?.['营业收入'], prevInc?.['营业成本']) : null;
  if (gross_margin === null) markNa('gross_margin', '利润表营业收入/营业成本缺失');
  const gross_margin_change = gross_margin !== null && gross_margin_prev !== null ? round(gross_margin - gross_margin_prev, 2) : null;
  if (gross_margin_change === null && !na.gross_margin_change) markNa('gross_margin_change', '缺少上年同期毛利率，无法比较');
  sources.financials = thsUsed
    ? '同花顺官方金融数据 REST 合并报表（利润表/资产负债表/现金流量表，最近 20 期季报；利润表仅提供营业收入）+ 通达信补充独有科目（营业总收入/存货/固定资产/长期股权投资/投资性房地产/流动负债/归母权益/应收票据及应收账款/股本/分红）；报告期 ' + latestDate
    : '通达信 利润表 ph_agf10_cw_lyb / 资产负债表 ph_agf10_cw_zcfzb / 现金流量表 ph_agf10_cw_xjllb；报告期 ' + latestDate;

  const annualInc = annualRows(incRows || [], ['日期']);
  const annualNP = annualInc.map((r) => num(r['归属母公司净利润'])).filter((v) => v !== null);
  const annualRev = annualInc.map((r) => revOf(r)).filter((v) => v !== null);
  const cagrNp = cagr(annualNP, 3);
  const cagrRev = cagr(annualRev, 3);
  const g_np_3y = cagrNp.value; if (g_np_3y === null) markNa('g_np_3y', cagrNp.reason || '无法计算净利 CAGR');
  const g_rev_3y = cagrRev.value; if (g_rev_3y === null) markNa('g_rev_3y', cagrRev.reason || '无法计算营收 CAGR');
  const cagrNote = [cagrNp.note, cagrRev.note].filter(Boolean).join('；');

  const growthSeriesLatestFirst = [];
  for (let i = 0; i < Math.min(RULES.classify.R2.growthLookback, annualNP.length - 1); i += 1) {
    const g = pctChange(annualNP[i], annualNP[i + 1]);
    if (g !== null) growthSeriesLatestFirst.push(round(g, 2));
  }
  const np_growth_series = [...growthSeriesLatestFirst].reverse(); // 时间正序
  const np_history_annual = annualNP.slice(0, 5);
  const np_annual_all_positive = np_history_annual.length >= 5 && np_history_annual.every((v) => v > 0);
  if (np_history_annual.length < 5) markNa('np_history_annual', '完整年报不足 5 期');
  const g_np_latest2 = incSorted.slice(0, 2).map((r) => {
    const d = dateOf(r, ['日期']);
    const pr = d ? incByDate.get(priorYear(d)) : null;
    return pctChange(r['归属母公司净利润'], pr?.['归属母公司净利润']);
  });
  const negative_periods_6 = incSorted.slice(0, 6).map((r) => num(r['归属母公司净利润'])).filter((v) => v !== null && v < 0).length;
  const periods_available_6 = incSorted.slice(0, 6).filter((r) => num(r['归属母公司净利润']) !== null).length;

  const deduct_annual = annualInc.slice(0, 2).map((r) => num(r['扣非净利润']));
  const deduct_available = deduct_annual.filter((v) => v !== null);

  // ROE：同花顺官方指标为主；缺 Key 或未返回时用东方财富业绩报表 WEIGHTAVG_ROE，再退回通达信近似。
  let roe = null;
  const thsRoe = num(thsIndicators?.latest?.values?.index_weighted_avg_roe);
  if (thsMeta?.indicatorsUsed && thsRoe !== null) {
    roe = thsRoe;
    sources.roe = '同花顺官方金融数据 financials/indicators index_weighted_avg_roe（最新报告期）';
  } else {
    roe = num(latestPerf?.WEIGHTAVG_ROE);
    sources.roe = '东方财富 RPT_LICO_FN_CPD WEIGHTAVG_ROE（最新报告期）';
  }
  if (roe === null) {
    const latestAnnualI = annualInc[0];
    const eqEnd = num(latestBS0()?.['其中：母公司股东权益']);
    const eqPrev = num(bsByDate.get(priorYear(dateOf(latestAnnualI || {}, ['日期']))) ?.['其中：母公司股东权益']);
    const npA = num(latestAnnualI?.['归属母公司净利润']);
    if (eqEnd !== null && eqPrev !== null && npA !== null && (eqEnd + eqPrev) > 0) {
      roe = (npA / ((eqEnd + eqPrev) / 2)) * 100;
      sources.roe = '通达信年报归母净利润 / 平均归母权益（近似摊薄 ROE）';
    } else markNa('roe', 'ROE 缺失（业绩报表与年报权益均不可用）');
  }
  const thsAnnualRoe = (thsIndicators?.annuals || []).map((a) => num(a?.values?.index_weighted_avg_roe)).filter((v) => v !== null);
  const annualRoeVals = annualPerf.slice(0, 3).map((r) => num(r.WEIGHTAVG_ROE)).filter((v) => v !== null);
  const roe_3y_mean = thsMeta?.indicatorsUsed && thsAnnualRoe.length >= 3
    ? mean(thsAnnualRoe.slice(0, 3))
    : (annualRoeVals.length >= 3 ? mean(annualRoeVals) : null);
  if (roe_3y_mean === null) markNa('roe_3y_mean', '近 3 个完整年度 ROE 不足 3 期');

  // ---------- 资产负债表 ----------
  function latestBS0() { return bsByDate.get(latestDate) || bsSorted[0] || null; }
  const latestBS = latestBS0();
  const latestBSDate = dateOf(latestBS || {}, ['日期']) || latestDate;
  const prevBS = bsByDate.get(priorYear(latestBSDate)) || null;
  if (!latestBS) throw new Error('通达信 A 股资产负债表为空：' + code);
  const debt = (() => { const l = num(latestBS['负债合计']), a = num(latestBS['资产合计']); return l !== null && a ? (l / a) * 100 : null; })();
  if (debt === null) markNa('debt', '资产负债率缺失');
  const debt_prev = (() => { if (!prevBS) return null; const l = num(prevBS['负债合计']), a = num(prevBS['资产合计']); return l !== null && a ? (l / a) * 100 : null; })();
  if (debt_prev === null) markNa('debt_prev', '上年同期资产负债表缺失，无法比较负债率变化');
  const current = currentRatioValue(latestBS['流动资产合计'], latestBS['流动负债合计']);
  if (current === null) markNa('current', '流动资产/流动负债缺失');
  const cash = num(latestBS['货币资金']);
  const inventory = num(latestBS['存货']);
  // A 股“应收”采用通达信「应收票据及应收账款」（含应收票据），缺失时退回「应收账款」。
  // 仅用“应收账款”会因票据重分类导致同比失真（如贵州茅台 2025Q3 票据重分类）。
  const ar = num(latestBS['应收票据及应收账款']) ?? num(latestBS['应收账款']);
  const fixed = num(latestBS['固定资产']);
  const lte = num(latestBS['长期股权投资']);
  const ire = num(latestBS['投资性房地产']);
  if (cash === null) markNa('cash', '货币资金缺失');
  if (inventory === null) markNa('inventory', '存货缺失（金融业通常不适用）');
  if (ar === null) markNa('ar', '应收票据及应收账款缺失（金融业通常不适用）');
  if (fixed === null) markNa('fixed_assets', '固定资产缺失');
  if (lte === null) markNa('long_term_equity', '长期股权投资缺失');
  if (ire === null) markNa('ire', '通达信资产负债表未提供投资性房地产；ire_ratio 按 N/A 处理');
  const inv_g = pctChange(inventory, prevBS?.['存货']);
  if (inv_g === null) markNa('inv_g', '存货或上年同期存货缺失/基期为负');
  const prevAr = num(prevBS?.['应收票据及应收账款']) ?? num(prevBS?.['应收账款']);
  const ar_g = pctChange(ar, prevAr);
  if (ar_g === null) markNa('ar_g', '应收票据及应收账款或上年同期数据缺失/基期为负');
  let inv_gap = inv_g !== null && g_rev !== null ? round(inv_g - g_rev, 2) : null;
  let ar_gap = ar_g !== null && g_rev !== null ? round(ar_g - g_rev, 2) : null;
  if (inv_gap === null) markNa('inv_gap', inv_g === null ? '存货同比不可得' : '营收同比不可得');
  if (ar_gap === null) markNa('ar_gap', ar_g === null ? '应收同比不可得' : '营收同比不可得');
  if (isFinancial) {
    inv_gap = markNa('inv_gap', '金融业存货指标无意义，按 N/A 处理');
    ar_gap = markNa('ar_gap', '金融业应收指标无意义，按 N/A 处理（H5 固定 N/A）');
  }
  const parentEquity = num(latestBS['其中：母公司股东权益']) ?? num(latestBS['所有者权益合计']);
  const liabilities = num(latestBS['负债合计']);
  if (parentEquity === null) markNa('parent_equity', '归母权益缺失');
  const bps = shares && parentEquity !== null ? parentEquity / shares : null;
  if (bps === null) markNa('bps', 'BPS 无法计算（归母权益或总股本缺失）');
  const bps_price = bps !== null && price ? bps / price : null;
  if (bps_price === null) markNa('bps_price', 'BPS 或股价缺失');
  const ratioToCap = (v, key) => {
    if (v === null || marketCap === null || !marketCap) { markNa(key, '市值或科目缺失'); return null; }
    return (v / marketCap) * 100;
  };
  const cash_ratio = ratioToCap(cash, 'cash_ratio');
  const fixed_ratio = ratioToCap(fixed, 'fixed_ratio');
  const lte_ratio = ratioToCap(lte, 'lte_ratio');
  const ire_ratio = ratioToCap(ire, 'ire_ratio');
  const cash_to_liab = (() => { if (cash === null || liabilities === null || !liabilities) { markNa('cash_to_liab', '货币资金或负债合计缺失'); return null; } return cash / liabilities; })();

  // ---------- 现金流量表 ----------
  const latestCF = cfByDate.get(latestDate) || cfSorted[0] || null;
  if (!latestCF) throw new Error('通达信 A 股现金流量表为空：' + code);
  const ocf = num(latestCF['经营活动现金流量净额']);
  if (ocf === null) markNa('ocf', '经营活动现金流量净额缺失');
  const capex = num(latestCF['购建固定、无形和其他长期资产支付现金']);
  if (capex === null) markNa('capex', '资本开支缺失');
  const fcf = ocf !== null && capex !== null ? ocf - capex : null;
  if (fcf === null) markNa('fcf', '经营现金流或资本开支缺失');
  const cf3 = cfSorted.slice(0, 3);
  const ocf_history = cf3.map((r) => num(r['经营活动现金流量净额']));
  const ocf_np_history = cf3.map((r) => {
    const d = dateOf(r, ['日期']);
    const incRow = d ? incByDate.get(d) : null;
    const np = num(incRow?.['归属母公司净利润']);
    const c = num(r['经营活动现金流量净额']);
    if (np === null || c === null || np <= 0) return null;
    return c / np;
  });
  const ocf_np = ocf_np_history[0] ?? null;
  if (ocf_np === null) markNa('ocf_np', '最新期归母净利 ≤ 0 或现金流/净利缺失');
  const ocf_consecutive_neg = consecutiveNegative(ocf_history);
  const ocf_np_3_all_available = ocf_np_history.length >= 3 && ocf_np_history.every((v) => v !== null);
  const np_latest = num(latestInc?.['归属母公司净利润']);
  const ocf_latest = ocf;
  const np_prev_same = num(prevInc?.['归属母公司净利润']);
  const np_ttm = pe && pe > 0 && marketCap ? marketCap / pe : null;
  const peg = g_np_3y !== null && g_np_3y > 0 && pe !== null && pe > 0 ? (pe / g_np_3y) : null;
  if (peg === null) markNa('peg', g_np_3y === null ? '缺少 3 年净利 CAGR' : '净利 CAGR ≤ 0 或 PE ≤ 0，PEG 不适用');

  const announceDate = latestPerf ? fmtDate(latestPerf.NOTICE_DATE) : null;
  const days_since_report = daysBetween(announceDate || latestDate, now);
  if (days_since_report === null) markNa('days_since_report', '缺少报告期/公告日期');

  const incSeries = [...incSorted.slice(0, 6)].reverse().map((r) => ({
    date: dateOf(r, ['日期']),
    label: r['截止日期'] || dateOf(r, ['日期']),
    revenue: revOf(r),
    netProfit: num(r['归属母公司净利润']),
    ocf: (() => { const d = dateOf(r, ['日期']); const c = d ? cfByDate.get(d) : null; return num(c?.['经营活动现金流量净额']); })()
  }));

  sources.valuation = thsUsed
    ? '同花顺官方金融数据 REST /api/a-share/valuations/snapshot 与 /prices/snapshot（最新交易日 ' + asOf + '）'
    : '东方财富 RPT_VALUEANALYSIS_DET 最新交易日 ' + asOf;
  sources.percentiles = '自算 5 年分位 · 东方财富日频估值' + (thsUsed ? '（同花顺官方公开 REST 不提供历史估值序列，分位仍用东方财富日频序列自算）' : '') + ' · 窗口 ' + windowStart + ' 至 ' + windowEnd + '（PE 有效样本 ' + (pctMeta.pe?.sample ?? 0) + ' 日）';
  sources.price = thsUsed
    ? '同花顺官方金融数据 REST /prices/snapshot 最新价 · ' + asOf
    : '东方财富估值快照收盘价（与腾讯行情交叉核对）· ' + asOf;
  sources.quote = (thsUsed ? '同花顺官方金融数据 REST /prices/snapshot；' : '') + '东方财富 RPT_VALUEANALYSIS_DET；腾讯行情 qt.gtimg.cn 交叉核对';
  sources.shares = '通达信 tdxf10_gg_gbjg 股本构成';
  sources.notice = latestPerf ? '东方财富业绩报表公告日期 ' + (announceDate || '数据源不提供') : '未取得公告日期，按报告期口径';

  const metrics = {
    market: 'A', code, displayCode: code + '.' + (exchange || 'SH'), name: displayName,
    industry, isFinancial, currency: 'CNY', quoteCurrency: 'CNY',
    price, marketCap, marketCapRep: marketCap, shares, asOf,
    pe, pb, ps, pcf, div_yield, pe_pct, pb_pct, ps_pct, pcf_pct, div_pct,
    peg, np_ttm,
    g_rev, g_np, g_rev_3y, g_np_3y, cagrYearsNp: cagrNp.years, cagrYearsRev: cagrRev.years, cagrNote,
    roe, roe_3y_mean, debt, debt_prev, current, gross_margin, gross_margin_prev, gross_margin_change,
    inv: inventory, ar, inv_g, ar_g, inv_gap, ar_gap,
    ocf, capex, fcf, ocf_np, ocf_latest, ocf_history, ocf_np_history, ocf_consecutive_neg, ocf_np_3_all_available,
    np_latest, np_prev_same, cash, fixed, lte, ire, parentEquity,
    cash_ratio, cash_to_liab, fixed_ratio, lte_ratio, ire_ratio, bps, bps_price,
    np_history_annual, np_growth_series, np_annual_all_positive, g_np_latest2, negative_periods_6, periods_available_6,
    deduct_annual, deduct_available, dividend_years, dividend_interrupted, payout_ratio, shares_growth_3y: sharesGrowth3y,
    latest_report_date: latestDate, latest_announce_date: announceDate || latestDate, days_since_report,
    inc_series: incSeries,
    peerQuote: quote ? { price: quote.price, pe: quote.pe, pb: quote.pb, marketCapYi: quote.marketCapYi, divYield: quote.divYield, time: quote.time } : null
  };

  return {
    metrics, na, pctMeta, sources,
    meta: {
      sources, na, pctMeta,
      dates: { tradeDate: asOf, reportDate: latestDate, announceDate: announceDate || latestDate, fetchedAt: now.toISOString() },
      method: {
        valuation: thsUsed
          ? 'A 股当前估值以同花顺官方金融数据 REST valuations/snapshot 为主源；5 年分位因官方 REST 不提供历史估值，用东方财富日频估值序列自算'
          : 'A 股当前估值取自东方财富 RPT_VALUEANALYSIS_DET；5 年分位用同源日频序列自算（非 Wind 分位）',
        financials: thsUsed
          ? '同花顺官方金融数据 REST 合并报表（元）为主（利润表仅提供营业收入，不提供营业总收入），营业总收入及存货等通达信独有科目继续取通达信；同比取上年同期（营业总收入缺失时回退营业收入）；ROE 取同花顺 financials/indicators'
          : '通达信三大报表；金额原始单位元，原样使用；同比取上年同期；ROE 取东方财富业绩报表 WEIGHTAVG_ROE',
        cagr: '年报口径：最近年报 / n 年前年报，n = min(3, 可得年报期数-1)，X_t 与 X_{t-n} 均 > 0 才计算',
        reportFreshness: '最新报告期公告日期（东方财富业绩报表 NOTICE_DATE）距今天数；无公告日期用报告期'
      },
      cagr: { np: cagrNp, rev: cagrRev }
    }
  };
}
