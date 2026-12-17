import { parseCodeInput, normalizeEntity } from './normalize.mjs';
import { buildAMetrics } from './indicators-a.mjs';
import { buildHkMetrics } from './indicators-hk.mjs';
import { classifyCompany } from './classify.mjs';
import { scoreCompany } from './score.mjs';
import { evaluateSignals } from './signals.mjs';
import { buildExplanation } from './explain.mjs';
import { fetchFxHkdCny, createFxSeries } from './sources/fx.mjs';
import { toThsCode, epochToDate } from './sources/hithink.mjs';
import { mergeThsIntoARaw } from './ths-merge.mjs';
import { minusYears } from './calc.mjs';
import { fmtDate, addDays, parseDate, num } from './util.mjs';

export class DiagnoseError extends Error {
  constructor(stage, cause) {
    const msg = cause?.message || String(cause);
    super('[' + stage + '] ' + msg);
    this.name = 'DiagnoseError';
    this.stage = stage;
    this.code = cause?.code || 'DIAGNOSE_FAILED';
    this.cause = cause;
  }
}

export function createDiagnoseService({ store, tdx, eastmoney, tencent, sina, hithink = null, nowFn = () => new Date() }) {
  async function tracked(source, action, fn) {
    const t0 = Date.now();
    try {
      const r = await fn();
      await store.recordCall({ ts: new Date().toISOString(), source, action, tool: source, ok: true, channel: 'http', durationMs: Date.now() - t0, bytes: 0, error: null }).catch(() => {});
      return r;
    } catch (e) {
      await store.recordCall({ ts: new Date().toISOString(), source, action, tool: source, ok: false, channel: 'http', durationMs: Date.now() - t0, bytes: 0, error: { code: e?.code || 'HTTP_ERROR', message: (e?.message || String(e)).slice(0, 300) } }).catch(() => {});
      throw e;
    }
  }
  async function stage(name, promise) {
    try { return await promise; } catch (e) { throw new DiagnoseError(name, e); }
  }

  async function resolveInput(input) {
    const parsed = parseCodeInput(input);
    if (!parsed.fromName) return parsed;
    const query = String(input).trim();
    let entities = [];
    let firstErr = null;
    for (const range of ['AG', 'HK-GP']) {
      try {
        const found = await tdx.lookup(query, range);
        if (Array.isArray(found) && found.length) { entities = entities.concat(found.map((e) => ({ e, range }))); }
      } catch (e) { firstErr = e; }
    }
    for (const { e } of entities) {
      const norm = normalizeEntity(e);
      if (norm) return { ...norm, sourceInput: input, fromName: true };
    }
    if (firstErr) throw new DiagnoseError('名称检索', firstErr);
    throw new DiagnoseError('代码归一', new Error('未找到证券名称“' + query + '”，请输入 6 位 A 股代码或 4–5 位港股代码'));
  }

  async function fetchThsA(code, exchange, warnings) {
    if (!hithink) return null;
    let hasKey = false;
    try { hasKey = await hithink.hasKey(); } catch { hasKey = false; }
    if (!hasKey) return null;
    const tc = toThsCode(code, exchange);
    const tryPart = async (label, fn) => {
      try { return await tracked('hithink', label, fn); }
      catch (e) { warnings.push('同花顺官方 REST ' + label + ' 获取失败，按可得数据回退：' + e.message); return null; }
    };
    const [valRes, snapRes, incRes, balRes, cfRes] = await Promise.all([
      tryPart('valuations_snapshot', () => hithink.valuations([tc])),
      tryPart('prices_snapshot', () => hithink.priceSnapshot([tc])),
      tryPart('income_statements', () => hithink.statement('income', tc, 'quarterly', 20)),
      tryPart('balance_sheets', () => hithink.statement('balance', tc, 'quarterly', 20)),
      tryPart('cash_flow_statements', () => hithink.statement('cashflow', tc, 'quarterly', 20))
    ]);
    const incomeItems = incRes?.items || [];
    const balanceItems = balRes?.items || [];
    const cashflowItems = cfRes?.items || [];
    const valuation = valRes?.map?.get(tc.toUpperCase()) || null;
    const snapshot = snapRes?.map?.get(tc.toUpperCase()) || null;
    let indicators = null;
    if (incomeItems.length) {
      const reportOf = (r) => {
        const q = { Q1: 1, Q2: 2, Q3: 3, Q4: 4, FY: 4 }[String(r.fiscal_period || '').toUpperCase()];
        return q && r.fiscal_year ? r.fiscal_year + '-' + q : null;
      };
      const reports = [];
      const add = (rep) => { if (rep && !reports.includes(rep)) reports.push(rep); };
      add(reportOf(incomeItems[0]));
      for (const r of incomeItems) {
        if (reports.length >= 4) break;
        const fp = String(r.fiscal_period || '').toUpperCase();
        if (fp === 'Q4' || fp === 'FY') add(reportOf(r));
      }
      const results = await Promise.all(reports.map(async (rep) => {
        try { const r = await tracked('hithink', 'financials_indicators_' + rep, () => hithink.indicators(tc, rep)); return { report: rep, values: r.values }; }
        catch (e) { warnings.push('同花顺官方 REST 财务指标 ' + rep + ' 获取失败：' + e.message); return null; }
      }));
      const ok = results.filter(Boolean);
      if (ok.length) {
        const latestReport = reportOf(incomeItems[0]);
        const latestInd = ok.find((x) => x.report === latestReport) || ok[0];
        const annuals = ok.filter((x) => x !== latestInd).slice(0, 3);
        indicators = { latest: latestInd, annuals };
      }
    }
    const usedAny = valuation || snapshot || incomeItems.length || balanceItems.length || cashflowItems.length;
    if (!usedAny) return null;
    const snapshotTimestamp = num(snapRes?.timestamp) ?? num(valRes?.timestamp) ?? null;
    const valuationTimestamp = num(valRes?.timestamp);
    return { valuation, snapshot, income: incomeItems, balance: balanceItems, cashflow: cashflowItems, indicators, snapshotTimestamp, valuationTimestamp };
  }

  async function fetchA(resolved, now) {
    const { code, exchange } = resolved;
    const warnings = [];
    const today = fmtDate(now);
    const thsPromise = fetchThsA(code, exchange, warnings);
    const [bsRes, incRes, cfRes, val, perfRows, quote] = await Promise.all([
      stage('通达信资产负债表', tdx.balanceA(code)),
      stage('通达信利润表', tdx.incomeA(code)),
      stage('通达信现金流量表', tdx.cashflowA(code)),
      stage('东方财富估值快照', tracked('eastmoney_value', 'value_latest', () => eastmoney.valueLatest(code))),
      tracked('eastmoney_perf', 'performance', () => eastmoney.performance(code)).catch((e) => { warnings.push('东方财富业绩报表获取失败，ROE/公告日/分红年数改用可得数据或 N/A：' + e.message); return []; }),
      tracked('tencent_quote', 'quote_A', () => tencent.quote('A', code)).catch((e) => { warnings.push('腾讯行情交叉核对失败：' + e.message); return null; })
    ]);
    const optional = await Promise.all([
      tracked('tdx', 'tdx_dividend_a', () => tdx.dividendA(code)).catch((e) => { warnings.push('通达信分红概览获取失败，股息率/分红率改用可得数据或 N/A：' + e.message); return { tables: {} }; }),
      tracked('tdx', 'tdx_shares_a', () => tdx.sharesA(code)).catch((e) => { warnings.push('通达信股本构成获取失败，股本改用行情数据或 N/A：' + e.message); return { tables: {} }; })
    ]);
    const thsData = await thsPromise;
    if (!val && !thsData) throw new DiagnoseError('A 股估值/同花顺数据', new Error('代码不存在或市场判断错误（未取得 A 股估值数据；同花顺官方 REST 也未返回）'));
    // 交易日期与估值分位窗口以同花顺快照数据时间为准（较东方财富最新交易日更新时可对齐盘中最新价）。
    const thsDate = thsData?.snapshotTimestamp ? epochToDate(thsData.snapshotTimestamp) : '';
    const asOf = thsDate || fmtDate(val?.TRADE_DATE) || today;
    const windowStart = minusYears(asOf, 5);
    const history = await tracked('eastmoney_history', 'value_history_5y', () => eastmoney.valueHistory(code, windowStart, asOf)).catch((e) => { warnings.push('东方财富 5 年历史估值获取失败，估值分位按 N/A 处理：' + e.message); return []; });
    let raw = {
      name: val?.SECURITY_NAME_ABBR || quote?.name || code,
      code, exchange, quote, val, history, perfRows,
      bsRows: bsRes.rows, incRows: incRes.rows, cfRows: cfRes.rows,
      divTables: optional[0].tables || {}, sharesTables: optional[1].tables || {}
    };
    if (thsData) {
      const merged = mergeThsIntoARaw({ raw, ths: thsData, today });
      if (merged.used) raw = merged.raw;
    }
    if (!raw.val) throw new DiagnoseError('A 股估值快照', new Error('未取得 A 股估值数据'));
    return { raw, warnings };
  }

  async function fetchHk(resolved, now) {
    const { code } = resolved;
    const warnings = [];
    const today = fmtDate(now);
    const startDate = fmtDate(addDays(minusYears(today, 5), -10));
    const endDate = today;
    const [incRes, bsRes, cfRes, f10Rows, quote, priceRows, fxRows] = await Promise.all([
      stage('通达信港股利润表', tdx.hkIncome(code)),
      stage('通达信港股资产负债表', tdx.hkBalance(code)),
      stage('通达信港股现金流量表', tdx.hkCashflow(code)),
      tracked('eastmoney_hk_f10', 'hk_f10', () => eastmoney.hkF10(code)).catch((e) => { warnings.push('东方财富港股 F10 获取失败，EPS_TTM/BPS/毛利率/分红等按 N/A 处理：' + e.message); return []; }),
      tracked('tencent_quote', 'quote_HK', () => tencent.quote('HK', code)),
      tracked('tencent_kline', 'hk_kline_5y', () => tencent.hkKline(code, startDate, endDate)).catch((e) => { warnings.push('腾讯港股历史日线获取失败，估值分位按 N/A 处理：' + e.message); return []; }),
      tracked('fx', 'fx_hkd_cny_5y', () => fetchFxHkdCny(startDate, endDate)).catch(async (e) => {
        warnings.push('Frankfurter 汇率获取失败，尝试新浪外汇备用：' + e.message);
        try {
          const rows = await tracked('fx_sina', 'fx_hkdcny_fallback', () => sina.fxHistory());
          return rows.filter(([d]) => d >= startDate);
        } catch (e2) { warnings.push('新浪外汇备用同样失败，港股人民币报表的分位与折算指标按 N/A：' + e2.message); return null; }
      })
    ]);
    if (!quote && !(f10Rows || []).length) throw new DiagnoseError('港股行情/财务', new Error('代码不存在或市场判断错误（未取得港股行情与财务数据）'));
    const raw = {
      code, quote: quote || { name: code, price: null, marketCapYi: null, code, market: 'HK' }, f10Rows: f10Rows || [],
      incomeRows: incRes.rows, bsRows: bsRes.rows, cfRows: cfRes.rows,
      priceRows: priceRows || [], fxSeries: fxRows && fxRows.length ? createFxSeries(fxRows) : null
    };
    return { raw, warnings };
  }

  async function diagnose(input, opts = {}) {
    const t0 = Date.now();
    const now = nowFn();
    const resolved = await resolveInput(input);
    const cacheKey = { market: resolved.market, code: resolved.code };
    if (!opts.refresh && !opts.force) {
      const cached = await store.getDiagnose(resolved.market, resolved.code);
      if (cached && !cached.expired && cached.result) {
        const r = cached.result;
        const explanation = buildExplanation({ m: r.metrics, classification: r.classification, score: r.score, signals: r.signals, durationMs: r.fetchDurationMs || r.durationMs || 0, cached: true });
        return { ...r, cached: true, cachedAt: cached.cachedAt, cacheAgeMs: cached.ageMs, durationMs: 0, explanation };
      }
    }
    let raw, warnings;
    try {
      if (resolved.market === 'A') { const r = await fetchA(resolved, now); raw = r.raw; warnings = r.warnings; }
      else { const r = await fetchHk(resolved, now); raw = r.raw; warnings = r.warnings; }
    } catch (e) {
      if (e instanceof DiagnoseError) throw e;
      throw new DiagnoseError('取数', e);
    }
    let built;
    try {
      built = resolved.market === 'A' ? buildAMetrics(raw, now) : buildHkMetrics(raw, now);
    } catch (e) {
      throw new DiagnoseError('指标归一与派生计算', e);
    }
    const m = built.metrics;
    if (resolved.market === 'A') m.displayCode = resolved.displayCode; else m.displayCode = resolved.displayCode;
    let classification, score, signals, explanation;
    try {
      classification = classifyCompany(m, m.market);
      score = scoreCompany(m, classification);
      signals = evaluateSignals(m, classification, score);
    } catch (e) {
      throw new DiagnoseError('分类/评分', e);
    }
    const fetchDurationMs = Date.now() - t0;
    explanation = buildExplanation({ m, classification, score, signals, durationMs: fetchDurationMs, cached: false });
    const result = {
      ok: true, cached: false, generatedAt: new Date().toISOString(), input, resolvedFromName: !!resolved.fromName,
      market: resolved.market, code: resolved.code, displayCode: resolved.displayCode, name: m.name,
      metrics: m, classification, score, signals, explanation,
      meta: built.meta, fetchDurationMs, durationMs: fetchDurationMs, warnings
    };
    await store.setDiagnose(resolved.market, resolved.code, { result }).catch(() => {});
    return result;
  }

  return { diagnose, resolveInput };
}
