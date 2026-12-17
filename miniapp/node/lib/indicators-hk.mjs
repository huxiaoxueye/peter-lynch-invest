import {
  dateOf, priorYear, minusYears, sortRowsDesc, sortRowsAsc, indexByDate, annualRows, cagr,
  computeTtmMap, percentileFromSeries, grossMargin, consecutiveNegative, currentRatioValue, convertUnits
} from './calc.mjs';
import { num, pctChange, round, fmtDate, addDays, parseDate, mean, daysBetween } from './util.mjs';
import { FINANCIAL_RE, PERCENTILE, RULES } from './config.mjs';

function mapCurrency(cn) {
  const s = String(cn || '');
  if (/人民币|CNY|RMB/i.test(s)) return 'CNY';
  if (/港元|港币|HKD/i.test(s)) return 'HKD';
  if (/美元|USD/i.test(s)) return 'USD';
  return null;
}

export function buildHkMetrics(raw, now = new Date()) {
  const { code, quote, f10Rows, incomeRows: rawIncome, bsRows: rawBs, cfRows: rawCf, priceRows, fxSeries } = raw;
  if (!quote) throw new Error('未找到港股行情：' + code);
  const na = {};
  const sources = {};
  const markNa = (k, reason) => { if (!na[k]) na[k] = reason; return null; };
  const pick = (v, k, reason) => { const x = num(v); if (x === null) markNa(k, reason || '数据源不提供'); return x; };

  const incomeRows = convertUnits(rawIncome || [], 1e4, new Set(['每股盈利-基本', '每股盈利-摊薄']));
  const bsRows = convertUnits(rawBs || [], 1e4);
  const cfRows = convertUnits(rawCf || [], 1e4);
  const incSorted = sortRowsDesc(incomeRows, ['截止日期']);
  const bsSorted = sortRowsDesc(bsRows, ['报告期', '截止日期']);
  const cfSorted = sortRowsDesc(cfRows, ['报告期', '截止日期']);
  const incByDate = indexByDate(incomeRows, ['截止日期']);
  const bsByDate = indexByDate(bsRows, ['报告期', '截止日期']);
  const cfByDate = indexByDate(cfRows, ['报告期', '截止日期']);
  if (!incSorted.length) throw new Error('通达信港股利润表为空：' + code);
  const f10Sorted = sortRowsDesc(f10Rows || [], ['REPORT_DATE']);
  const f10ByDate = new Map(f10Sorted.map((r) => [fmtDate(r.REPORT_DATE), r]));

  const latestInc = incSorted[0];
  const latestDate = dateOf(latestInc, ['截止日期']);
  if (!latestDate) throw new Error('通达信港股利润表缺少报告期：' + code);
  const prevInc = incByDate.get(priorYear(latestDate)) || null;
  const latestF10 = f10ByDate.get(latestDate) || f10Sorted[0] || {};
  const latestF10Date = fmtDate(latestF10.REPORT_DATE) || latestDate;

  const name = quote.name || raw.name || code;
  const isFinancial = FINANCIAL_RE.test(name);
  const industry = null;
  const reportingCurrency = mapCurrency(latestInc['币种']);
  if (!reportingCurrency) markNa('reporting_currency', '通达信港股报表未提供可识别币种（' + (latestInc['币种'] || '空') + '）');

  // 价格与时间
  const priceRowsSorted = (priceRows || []).filter((p) => p && p.date && p.close !== null).sort((a, b) => a.date.localeCompare(b.date));
  const asOf = priceRowsSorted.length ? priceRowsSorted[priceRowsSorted.length - 1].date : fmtDate(now);
  const price = num(quote.price);
  if (price === null) markNa('price', '腾讯行情收盘价缺失');
  let marketCapHKD = num(quote.marketCapYi);
  marketCapHKD = marketCapHKD !== null ? marketCapHKD * 1e8 : null;
  if (marketCapHKD === null) markNa('marketCap', '腾讯行情总市值缺失');

  const fx = fxSeries || null;
  let fxNow = null;
  if (reportingCurrency === 'HKD') fxNow = 1;
  else if (reportingCurrency === 'CNY') {
    fxNow = fx ? fx.get(asOf) : null;
    if (fxNow === null) markNa('fx', 'HKD/CNY 历史汇率不可用（窗口内无有效汇率）');
  } else if (reportingCurrency === 'USD') {
    fxNow = null;
    markNa('fx', '报表币种为美元，当前版本未接入 USD/HKD 统一汇率，相关指标按 N/A 处理');
  } else {
    fxNow = null;
  }
  const priceRep = price !== null && fxNow !== null ? price * fxNow : null;
  if (priceRep === null && !na.priceRep) markNa('priceRep', '无法将港元股价折算为报表币种（汇率或币种缺失）');
  const marketCapRep = marketCapHKD !== null && fxNow !== null ? marketCapHKD * fxNow : null;
  if (marketCapRep === null) markNa('marketCapRep', '市值无法折算为报表币种，比率类指标 N/A');

  // 股本 / TTM
  const shares = num(latestF10.ISSUED_COMMON_SHARES) ?? num(quote.shares);
  if (shares === null) markNa('shares', '总股本缺失');
  const ttmRevMap = computeTtmMap(f10Rows || [], 'OPERATE_INCOME');
  const ttmOcfMap = computeTtmMap(f10Rows || [], 'NETCASH_OPERATE');
  const ttmRev = ttmRevMap.get(latestF10Date) ?? null;
  const ttmOcf = ttmOcfMap.get(latestF10Date) ?? null;
  if (ttmRev === null) markNa('ttm_revenue', 'TTM 营业收入不可得（F10 报告期不足）');
  if (ttmOcf === null) markNa('ttm_ocf', 'TTM 经营现金流不可得（F10 报告期不足）');
  const epsTTM = num(latestF10.EPS_TTM);
  const bpsF10 = num(latestF10.BPS);
  const parentEquityLatest = num(bsByDate.get(latestDate)?.['股东权益']);
  const bps = bpsF10 ?? (shares && parentEquityLatest !== null ? parentEquityLatest / shares : null);
  if (bps === null) markNa('bps', 'BPS 缺失');

  // 当前估值（与自算分位同口径）
  const pe = priceRep !== null && epsTTM !== null && epsTTM > 0 ? priceRep / epsTTM : null;
  if (pe === null) markNa('pe', priceRep === null ? '股价无法折算为报表币种' : 'EPS_TTM ≤ 0 或缺失（亏损），PE 按 N/A 处理');
  const pb = priceRep !== null && bps !== null && bps > 0 ? priceRep / bps : null;
  if (pb === null) markNa('pb', priceRep === null ? '股价无法折算为报表币种' : 'BPS ≤ 0 或缺失，PB 按 N/A 处理');
  const ps = priceRep !== null && ttmRev !== null && ttmRev > 0 && shares ? priceRep / (ttmRev / shares) : null;
  if (ps === null) markNa('ps', 'TTM 营收/股 ≤ 0 或缺失，PS 按 N/A 处理');
  const pcf = priceRep !== null && ttmOcf !== null && ttmOcf > 0 && shares ? priceRep / (ttmOcf / shares) : null;
  if (pcf === null) markNa('pcf', 'TTM 经营现金流/股 ≤ 0 或缺失，PCF 按 N/A 处理');
  const div_yield = num(latestF10.DIVIDEND_RATE) ?? num(quote.divYield);
  if (div_yield === null) markNa('div_yield', '东方财富港股 F10 与腾讯行情均未提供股息率');
  const div_pct = markNa('div_pct', '公开源港股 F10 无股息率历史序列，股息率分位按 N/A 处理');

  // ---------- 港股 5 年估值分位自算 ----------
  const windowStart = minusYears(asOf, 5);
  const windowEnd = asOf;
  const announceMap = new Map();
  for (const r of incSorted) {
    const d = dateOf(r, ['截止日期']);
    const a = fmtDate(r['公告日期']);
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(a)) announceMap.set(d, a);
  }
  function fallbackEffective(reportDate) {
    const d = parseDate(reportDate);
    if (!d) return reportDate;
    const m = d.getMonth() + 1;
    const lag = m === 12 ? 120 : (m === 6 ? 60 : 45);
    return fmtDate(addDays(reportDate, lag));
  }
  const reportList = f10Sorted.map((r) => {
    const d = fmtDate(r.REPORT_DATE);
    return {
      date: d,
      effectiveDate: announceMap.get(d) || fallbackEffective(d),
      epsTTM: num(r.EPS_TTM), bps: num(r.BPS),
      ttmRev: ttmRevMap.get(d), ttmOcf: ttmOcfMap.get(d),
      shares: num(r.ISSUED_COMMON_SHARES)
    };
  }).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date)).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.date.localeCompare(b.date));

  const pctMeta = {};
  const series = { pe: [], pb: [], ps: [], pcf: [] };
  const fxMissingCount = { n: 0 };
  if (reportingCurrency === 'CNY' || reportingCurrency === 'HKD') {
    let ptr = -1;
    for (const p of priceRowsSorted) {
      if (p.date < windowStart || p.date > windowEnd) continue;
      while (ptr + 1 < reportList.length && reportList[ptr + 1].effectiveDate <= p.date) ptr += 1;
      if (ptr < 0) continue;
      const rep = reportList[ptr];
      let fxRate = 1;
      if (reportingCurrency === 'CNY') {
        fxRate = fx ? fx.get(p.date) : null;
        if (fxRate === null) { fxMissingCount.n += 1; continue; }
      }
      const pRep = p.close * fxRate;
      if (rep.epsTTM !== null && rep.epsTTM > 0) series.pe.push(pRep / rep.epsTTM);
      if (rep.bps !== null && rep.bps > 0) series.pb.push(pRep / rep.bps);
      if (rep.ttmRev !== null && rep.ttmRev > 0 && rep.shares) series.ps.push(pRep / (rep.ttmRev / rep.shares));
      if (rep.ttmOcf !== null && rep.ttmOcf > 0 && rep.shares) series.pcf.push(pRep / (rep.ttmOcf / rep.shares));
    }
  }
  const hkMethod = '港股自算：腾讯未复权日线收盘价' + (reportingCurrency === 'CNY' ? ' × 日频 HKD/CNY 汇率（Frankfurter/ECB，缺失日用前一有效值）' : '') + '，除以东方财富港股 F10 财务指标（EPS_TTM / BPS / TTM 营收每股 / TTM 经营现金流每股）；财报按公告日生效（通达信港股报表公告日期，缺失时按报告期+披露滞后）；仅保留 >0 的有效交易日（亏损/负值期剔除）；窗口 5 年（' + windowStart + ' 至 ' + windowEnd + '）；分位 = 序列中 ≤ 当前值的交易日数 / 有效样本数 × 100';
  function pctHk(key, current) {
    let reasonOverride = null;
    if (reportingCurrency !== 'CNY' && reportingCurrency !== 'HKD') reasonOverride = '报表币种（' + (latestInc['币种'] || '未知') + '）未统一，分位 N/A';
    else if (reportingCurrency === 'CNY' && (!fx || fxMissingCount.n > 0 && series[key].length < PERCENTILE.minSample)) reasonOverride = 'HKD/CNY 历史汇率样本不足，分位 N/A';
    const r = reasonOverride ? { pct: null, reason: reasonOverride, sample: series[key].length, windowStart, windowEnd } : percentileFromSeries(series[key], current, { windowStart, windowEnd, minSample: PERCENTILE.minSample, method: hkMethod });
    if (current === null) {
      r.pct = null;
      r.reason = '当前' + key.toUpperCase() + '缺失或 ≤ 0，分位 N/A';
    }
    pctMeta[key] = r;
    if (r.pct === null) markNa(key + '_pct', r.reason);
    return r.pct;
  }
  const pe_pct = pctHk('pe', pe);
  const pb_pct = pctHk('pb', pb);
  const ps_pct = pctHk('ps', ps);
  const pcf_pct = pctHk('pcf', pcf);

  // ---------- 利润表 / 成长 ----------
  const g_rev = pctChange(latestInc?.['营业额'], prevInc?.['营业额']);
  if (g_rev === null) markNa('g_rev', '最新期或上年同期营业额缺失/基期为负');
  const g_np = pctChange(latestInc?.['股东应占溢利'], prevInc?.['股东应占溢利']);
  if (g_np === null) markNa('g_np', '最新期或上年同期股东应占溢利缺失/基期为负');
  const annualInc = annualRows(incomeRows, ['截止日期']);
  const annualNP = annualInc.map((r) => num(r['股东应占溢利'])).filter((v) => v !== null);
  const annualRev = annualInc.map((r) => num(r['营业额'])).filter((v) => v !== null);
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
  const np_growth_series = [...growthSeriesLatestFirst].reverse();
  const np_history_annual = annualNP.slice(0, 5);
  const np_annual_all_positive = np_history_annual.length >= 5 && np_history_annual.every((v) => v > 0);
  if (np_history_annual.length < 5) markNa('np_history_annual', '完整年报不足 5 期');
  const g_np_latest2 = incSorted.slice(0, 2).map((r) => {
    const d = dateOf(r, ['截止日期']);
    const pr = d ? incByDate.get(priorYear(d)) : null;
    return pctChange(r['股东应占溢利'], pr?.['股东应占溢利']);
  });
  const negative_periods_6 = incSorted.slice(0, 6).map((r) => num(r['股东应占溢利'])).filter((v) => v !== null && v < 0).length;
  const periods_available_6 = incSorted.slice(0, 6).filter((r) => num(r['股东应占溢利']) !== null).length;

  const f10Prev = f10ByDate.get(priorYear(latestF10Date)) || null;
  const gross_margin = num(latestF10.GROSS_PROFIT_RATIO);
  const gross_margin_prev = f10Prev ? num(f10Prev.GROSS_PROFIT_RATIO) : null;
  if (gross_margin === null) markNa('gross_margin', '东方财富港股 F10 未提供销售毛利率');
  const gross_margin_change = gross_margin !== null && gross_margin_prev !== null ? round(gross_margin - gross_margin_prev, 2) : null;
  if (gross_margin_change === null && !na.gross_margin_change) markNa('gross_margin_change', '缺少上年同期毛利率，无法比较');

  const roe = num(latestF10.ROE_AVG);
  if (roe === null) markNa('roe', '东方财富港股 F10 未提供 ROE_AVG');
  const annualF10 = f10Sorted.slice().sort((a, b) => String(b.REPORT_DATE).localeCompare(String(a.REPORT_DATE))).filter((r) => fmtDate(r.REPORT_DATE).slice(5) === '12-31');
  const annualRoeVals = annualF10.slice(0, 3).map((r) => num(r.ROE_AVG)).filter((v) => v !== null);
  const roe_3y_mean = annualRoeVals.length >= 3 ? mean(annualRoeVals) : null;
  if (roe_3y_mean === null) markNa('roe_3y_mean', '近 3 个完整年度 ROE_AVG 不足 3 期');

  sources.valuation = '港股自算估值：腾讯行情收盘价 ' + asOf + ' + 东方财富港股 F10 财务指标（报告期 ' + latestF10Date + '）' + (reportingCurrency === 'CNY' ? ' + HKD/CNY 汇率 ' + (fxNow !== null ? fxNow.toFixed(4) : '缺失') : '');
  sources.percentiles = '自算 5 年分位 · ' + hkMethod + '（PE 有效样本 ' + (pctMeta.pe?.sample ?? 0) + ' 日）';
  sources.financials = '通达信港股三大报表 skef10_hk_cwfx（报告期 ' + latestDate + '，原始单位万元已换算；报表币种 ' + (latestInc['币种'] || '未知') + '）';
  sources.perShare = '东方财富港股 F10 RPT_HKF10_FN_MAININDICATOR（EPS_TTM / BPS / ROE_AVG / 毛利率 / 分红率 / 股本）';
  sources.price = '腾讯行情 qt.gtimg.cn · ' + asOf;
  sources.priceHistory = '腾讯历史日线 kline/kline（未复权）· ' + (priceRowsSorted[0]?.date || '') + ' 至 ' + (priceRowsSorted[priceRowsSorted.length - 1]?.date || '');
  sources.fx = reportingCurrency === 'CNY' ? 'Frankfurter（ECB 参考汇率 HKD/CNY）' : '无需汇率（报表币种与交易币种同为港元，或币种不可用）';

  // ---------- 资产负债表 ----------
  const latestBS = bsByDate.get(latestDate) || bsSorted[0] || null;
  if (!latestBS) markNa('balance_sheet', '通达信港股资产负债表缺失');
  const latestBSDate = dateOf(latestBS || {}, ['报告期', '截止日期']) || latestDate;
  const prevBS = bsByDate.get(priorYear(latestBSDate)) || null;
  const debt = latestBS ? (() => { const l = num(latestBS['总负债']), a = num(latestBS['总资产']); return l !== null && a ? (l / a) * 100 : null; })() : null;
  if (debt === null) markNa('debt', '港股资产负债表总负债/总资产缺失');
  const debt_prev = prevBS ? (() => { const l = num(prevBS['总负债']), a = num(prevBS['总资产']); return l !== null && a ? (l / a) * 100 : null; })() : null;
  if (debt_prev === null) markNa('debt_prev', '上年同期港股资产负债表缺失，无法比较负债率变化');
  const current = latestBS ? currentRatioValue(latestBS['流动资产'], latestBS['流动负债']) : null;
  if (current === null) markNa('current', '流动资产/流动负债缺失');
  const cash = num(latestBS?.['现金及银行存款']);
  const inventory = num(latestBS?.['存货']);
  const ar = num(latestBS?.['应收账款']);
  const fixed = num(latestBS?.['物业、厂房及设备']);
  const lte = num(latestBS?.['联营公司及合营公司权益']);
  const ire = null;
  markNa('ire', '通达信港股资产负债表不提供投资性房地产；ire_ratio 按 N/A 处理');
  if (cash === null) markNa('cash', '港股资产负债表未提供现金及银行存款');
  if (inventory === null) markNa('inventory', '港股资产负债表未提供存货');
  if (ar === null) markNa('ar', '数据源不提供：应收账款缺失（港股常见）');
  if (fixed === null) markNa('fixed_assets', '港股资产负债表未提供物业、厂房及设备');
  if (lte === null) markNa('long_term_equity', '港股资产负债表未提供联营/合营公司权益');
  const inv_g = pctChange(inventory, prevBS?.['存货']);
  if (inv_g === null) markNa('inv_g', '存货或上年同期存货缺失/数据源不提供');
  const ar_g = pctChange(ar, prevBS?.['应收账款']);
  if (ar_g === null) markNa('ar_g', '应收账款或上年同期应收账款缺失/数据源不提供');
  let inv_gap = inv_g !== null && g_rev !== null ? round(inv_g - g_rev, 2) : null;
  let ar_gap = ar_g !== null && g_rev !== null ? round(ar_g - g_rev, 2) : null;
  if (inv_gap === null) markNa('inv_gap', inv_g === null ? '存货同比不可得' : '营收同比不可得');
  if (ar_gap === null) markNa('ar_gap', ar_g === null ? '应收同比不可得（数据源不提供）' : '营收同比不可得');
  if (isFinancial) {
    inv_gap = markNa('inv_gap', '金融业存货指标无意义，按 N/A 处理');
    ar_gap = markNa('ar_gap', '金融业应收指标无意义，按 N/A 处理（H5 固定 N/A）');
  }
  const ratioToCap = (v, key) => {
    if (v === null || marketCapRep === null || !marketCapRep) { markNa(key, marketCapRep === null ? '市值无法折算为报表币种' : '科目缺失'); return null; }
    return (v / marketCapRep) * 100;
  };
  const cash_ratio = ratioToCap(cash, 'cash_ratio');
  const fixed_ratio = ratioToCap(fixed, 'fixed_ratio');
  const lte_ratio = ratioToCap(lte, 'lte_ratio');
  const ire_ratio = markNa('ire_ratio', '港股投资性房地产缺失，按 N/A 处理');
  const liabilities = latestBS ? num(latestBS['总负债']) : null;
  const cash_to_liab = cash !== null && liabilities !== null && liabilities ? cash / liabilities : (markNa('cash_to_liab', '货币资金或总负债缺失'), null);
  const bps_price = bps !== null && priceRep !== null && priceRep > 0 ? bps / priceRep : null;
  if (bps_price === null) markNa('bps_price', 'BPS 或折算后股价缺失');

  // 近 3 年总股本变化
  let sharesGrowth3y = null;
  if (annualF10.length >= 4) {
    const latestSharesA = num(annualF10[0].ISSUED_COMMON_SHARES);
    const baseSharesA = num(annualF10[3].ISSUED_COMMON_SHARES);
    if (latestSharesA && baseSharesA && baseSharesA > 0) sharesGrowth3y = round(pctChange(latestSharesA, baseSharesA), 2);
    else markNa('shares_growth_3y', '年报股本数据缺失');
  } else markNa('shares_growth_3y', '年度股本数据不足 4 期');

  // 分红
  const payoutRaw = num(latestF10.DIVI_RATIO);
  const payout_ratio = payoutRaw !== null ? payoutRaw * 100 : null;
  if (payout_ratio === null) markNa('payout_ratio', '东方财富港股 F10 未提供分红率（DIVI_RATIO）');
  const last5AnnualF10 = annualF10.slice(0, 5);
  const paidFlags = last5AnnualF10.map((r) => {
    const dps = num(r.DPS_HKD), pr = num(r.DIVI_RATIO);
    return (dps !== null && dps > 0) || (pr !== null && pr > 0);
  });
  const dividend_years = last5AnnualF10.length ? paidFlags.filter(Boolean).length : null;
  if (dividend_years === null) markNa('dividend_years', '缺少年度分红记录');
  const dividend_interrupted = last5AnnualF10.length ? !paidFlags[0] : null;
  sources.dividends = '东方财富港股 F10（DPS_HKD / DIVI_RATIO，按年度报告期聚合；DPS 为披露口径，可能包含特别股息）';

  // ---------- 现金流量表 ----------
  const latestCF = cfByDate.get(latestDate) || cfSorted[0] || null;
  const ocf = num(latestCF?.['经营活动产生的现金净额']);
  if (ocf === null) markNa('ocf', '港股经营活动现金净额缺失');
  let capexRaw = latestCF ? num(latestCF['资本支出']) : null;
  if (capexRaw === null && latestCF) {
    for (const [k, v] of Object.entries(latestCF)) {
      if (/资本支出|购建/.test(k) && typeof v === 'number') { capexRaw = v; break; }
    }
  }
  const capex = capexRaw !== null ? Math.abs(capexRaw) : null;
  if (capex === null) markNa('capex', '最新期资本开支缺失，FCF 按 N/A 处理');
  const fcf = ocf !== null && capex !== null ? ocf - capex : null;
  if (fcf === null) markNa('fcf', '经营现金流或资本开支缺失');
  const cf3 = cfSorted.slice(0, 3);
  const ocf_history = cf3.map((r) => num(r['经营活动产生的现金净额']));
  const ocf_np_history = cf3.map((r) => {
    const d = dateOf(r, ['报告期', '截止日期']);
    const incRow = d ? incByDate.get(d) : null;
    const np = num(incRow?.['股东应占溢利']);
    const c = num(r['经营活动产生的现金净额']);
    if (np === null || c === null || np <= 0) return null;
    return c / np;
  });
  const ocf_np = ocf_np_history[0] ?? null;
  if (ocf_np === null) markNa('ocf_np', '最新期归母净利 ≤ 0 或现金流/净利缺失');
  const ocf_consecutive_neg = consecutiveNegative(ocf_history);
  const ocf_np_3_all_available = ocf_np_history.length >= 3 && ocf_np_history.every((v) => v !== null);
  const np_latest = num(latestInc?.['股东应占溢利']);
  const np_prev_same = num(prevInc?.['股东应占溢利']);
  const np_ttm = epsTTM !== null && shares ? epsTTM * shares : null;
  const peg = g_np_3y !== null && g_np_3y > 0 && pe !== null && pe > 0 ? pe / g_np_3y : null;
  if (peg === null) markNa('peg', g_np_3y === null ? '缺少 3 年净利 CAGR' : '净利 CAGR ≤ 0 或 PE 缺失，PEG 不适用');
  const deduct_annual = [null, null];
  markNa('deduct_annual', '港股报表不提供扣非归母净利润（V9 无法判定，按 N/A 不触发）');

  const announceDateRaw = fmtDate(latestInc['公告日期']);
  const announceDate = /^\d{4}-\d{2}-\d{2}$/.test(announceDateRaw) ? announceDateRaw : null;
  const days_since_report = daysBetween(announceDate || latestDate, now);
  if (days_since_report === null) markNa('days_since_report', '缺少报告期/公告日期');

  const incSeries = [...incSorted.slice(0, 6)].reverse().map((r) => {
    const d = dateOf(r, ['截止日期']);
    const c = d ? cfByDate.get(d) : null;
    return { date: d, label: d, revenue: num(r['营业额']), netProfit: num(r['股东应占溢利']), ocf: num(c?.['经营活动产生的现金净额']) };
  });

  const metrics = {
    market: 'HK', code, displayCode: code + '.HK', name, industry, isFinancial,
    currency: reportingCurrency, quoteCurrency: 'HKD',
    price, marketCap: marketCapHKD, marketCapRep, shares, asOf, fxRate: fxNow,
    pe, pb, ps, pcf, div_yield, pe_pct, pb_pct, ps_pct, pcf_pct, div_pct, peg, np_ttm,
    g_rev, g_np, g_rev_3y, g_np_3y, cagrYearsNp: cagrNp.years, cagrYearsRev: cagrRev.years, cagrNote,
    roe, roe_3y_mean, debt, debt_prev, current, gross_margin, gross_margin_prev, gross_margin_change,
    inv: inventory, ar, inv_g, ar_g, inv_gap, ar_gap,
    ocf, capex, fcf, ocf_np, ocf_latest: ocf, ocf_history, ocf_np_history, ocf_consecutive_neg, ocf_np_3_all_available,
    np_latest, np_prev_same, cash, fixed, lte, ire, parentEquity: parentEquityLatest,
    cash_ratio, cash_to_liab, fixed_ratio, lte_ratio, ire_ratio, bps, bps_price,
    np_history_annual, np_growth_series, np_annual_all_positive, g_np_latest2, negative_periods_6, periods_available_6,
    deduct_annual, deduct_available: [], dividend_years, dividend_interrupted, payout_ratio,
    shares_growth_3y: sharesGrowth3y,
    latest_report_date: latestDate, latest_announce_date: announceDate || latestDate, days_since_report,
    inc_series: incSeries,
    eps_ttm: epsTTM, ttm_revenue: ttmRev, ttm_ocf: ttmOcf,
    peerQuote: { price: quote.price, pe: quote.pe, pb: quote.pb, marketCapYi: quote.marketCapYi, divYield: quote.divYield, time: quote.time, currency: quote.currency }
  };

  return {
    metrics, na, pctMeta, sources,
    meta: {
      sources, na, pctMeta,
      dates: { tradeDate: asOf, reportDate: latestDate, announceDate: announceDate || latestDate, fetchedAt: now.toISOString() },
      method: {
        valuation: '港股当前估值与 5 年分位均按自算口径：报表币种金额 / 股本 × 汇率 统一；腾讯行情 PE/PB 作为交叉核对',
        currency: reportingCurrency === 'CNY' ? '报表币种为人民币：历史与当前股价按日频 HKD/CNY 折算为人民币；市值门槛用港元市值' : (reportingCurrency === 'HKD' ? '报表币种为港元：无需折算' : '报表币种未统一，相关比率/分位 N/A'),
        percentiles: hkMethod,
        reportEffectiveDate: '优先使用通达信港股报表公告日期；缺失时按报告期 + 披露滞后（年报 120 天、中报 60 天、季报 45 天）生效，避免使用未来信息',
        financials: '通达信港股三大报表（原始单位万元，换算为元/报表币种）；F10 用于 EPS_TTM、BPS、ROE_AVG、TTM 营收/现金流、毛利率、分红率与股本',
        cagr: '年报口径：最近年报 / n 年前年报，n = min(3, 可得年报期数-1)，X_t 与 X_{t-n} 均 > 0 才计算',
        negativePE: '亏损期（EPS_TTM ≤ 0）不计入 PE 分位有效样本；当前 PE ≤ 0 时以 N/A 处理',
        reportFreshness: '最新报告期公告日期（通达信港股利润表公告日期）距今天数'
      },
      cagr: { np: cagrNp, rev: cagrRev },
      hkDiag: { fxMissingCount: fxMissingCount.n, seriesSample: { pe: series.pe.length, pb: series.pb.length, ps: series.ps.length, pcf: series.pcf.length }, reportingCurrency, fxNow }
    }
  };
}
