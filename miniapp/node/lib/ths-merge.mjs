import { sortRowsDesc, dateOf } from './calc.mjs';
import { num, fmtDate, round } from './util.mjs';
import { epochToDate } from './sources/hithink.mjs';

function thsPeriodToReport(year, fp) {
  const y = num(year);
  if (!y) return null;
  const p = String(fp || '').toUpperCase();
  const q = { Q1: 1, Q2: 2, Q3: 3, Q4: 4, FY: 4 }[p];
  return q ? y + '-' + q : null;
}

export function latestSharesFromTables(sharesTables, asOf) {
  const rows = sortRowsDesc(sharesTables?.['股本构成'] || [], ['变动日期']);
  const latest = rows.find((r) => fmtDate(r['变动日期']) <= asOf) || rows[0];
  return num(latest?.['总股本']);
}

// 将同花顺官方 REST 返回映射到现有 A 股 raw 结构，与通达信行按报告期合并。
// 原则：同花顺为主源，覆盖其提供的科目；通达信保留其独有科目（存货/固定资产/
// 长期股权投资/投资性房地产/流动负债/归母权益/应收票据及应收账款/股本/分红）。
export function mergeThsIntoARaw({ raw, ths, today }) {
  if (!ths) return { used: false, raw };
  const fields = [];
  const { valuation, snapshot, income, balance, cashflow, indicators } = ths;
  const hasAny = valuation || snapshot || (income && income.length) || (balance && balance.length) || (cashflow && cashflow.length);
  if (!hasAny) return { used: false, raw };

  // 数据日期：优先采用同花顺快照时间戳（最近交易日），缺省退回东方财富快照交易日。
  const thsTs = num(ths.snapshotTimestamp) ?? num(ths.valuationTimestamp);
  const thsDate = ths.snapshotAt || (thsTs !== null ? epochToDate(thsTs) : '');
  let val = raw.val ? { ...raw.val } : null;
  const baseDate = thsDate || (val && fmtDate(val.TRADE_DATE)) || today || fmtDate(new Date());
  if (!val) {
    val = {
      SECURITY_CODE: raw.code, SECUCODE: raw.code + '.' + (raw.exchange || 'SH'),
      SECURITY_NAME_ABBR: raw.name || raw.code, TRADE_DATE: baseDate,
      BOARD_NAME: null, TOTAL_MARKET_CAP: null, CLOSE_PRICE: snapshot?.last_price ?? null,
      PE_TTM: null, PB_MRQ: null, PS_TTM: null, PCF_OCF_TTM: null
    };
    fields.push('val.synthesized');
  }
  if (snapshot && num(snapshot.last_price) !== null) {
    val.CLOSE_PRICE = num(snapshot.last_price);
    val.TRADE_DATE = baseDate;
    fields.push('price');
  }
  if (thsDate) {
    val.TRADE_DATE = thsDate;
    fields.push('tradeDate');
  }
  if (valuation) {
    for (const [emKey, thsKey] of [['PE_TTM', 'pe_ttm'], ['PB_MRQ', 'pb_mrq'], ['PS_TTM', 'ps_ttm'], ['PCF_OCF_TTM', 'pcf_ttm']]) {
      if (Object.prototype.hasOwnProperty.call(valuation, thsKey)) {
        val[emKey] = num(valuation[thsKey]);
        fields.push(emKey);
      }
    }
  }
  const shares = latestSharesFromTables(raw.sharesTables, baseDate);
  const price = num(val.CLOSE_PRICE);
  if (price !== null && shares !== null && shares > 0) {
    val.TOTAL_MARKET_CAP = price * shares;
    fields.push('marketCap');
  }

  function mergeRows(tdxRows, thsRows, dateKeys) {
    const tdxBy = new Map();
    for (const r of tdxRows || []) { const d = dateOf(r, dateKeys); if (d) tdxBy.set(d, { ...r }); }
    const out = [];
    const seen = new Set();
    for (const tr of thsRows) {
      const d = dateOf(tr, dateKeys);
      if (!d) continue;
      const base = tdxBy.get(d) ? { ...tdxBy.get(d) } : { [dateKeys[0]]: d };
      for (const [k, v] of Object.entries(tr)) {
        if (v === null || v === undefined) continue;
        base[k] = v;
      }
      out.push(base);
      seen.add(d);
    }
    for (const [d, r] of tdxBy) if (!seen.has(d)) out.push(r);
    return out;
  }

  const incItems = (income || []).slice();
  const incThs = incItems.map((r) => ({
    日期: epochToDate(r.period_end_ms),
    截止日期: epochToDate(r.period_end_ms),
    // 同花顺官方 REST 只提供“营业收入”(operating_income)，不提供“营业总收入”；
    // 营业总收入保留通达信口径，不在合并时用营业收入覆盖。
    营业收入: num(r.operating_income),
    营业成本: num(r.operating_costs),
    归属母公司净利润: num(r.parent_holder_net_profit),
    扣非净利润: null,
    _ths: true
  })).filter((r) => r.日期);
  const incRows = incThs.length ? mergeRows(raw.incRows, incThs, ['日期', '截止日期']) : raw.incRows;
  if (incThs.length) fields.push('income');

  const balThs = (balance || []).map((r) => ({
    日期: epochToDate(r.period_end_ms),
    截止日期: epochToDate(r.period_end_ms),
    资产合计: num(r.assets_total),
    流动资产合计: num(r.total_current_assets),
    货币资金: num(r.cash),
    应收账款: num(r.accounts_receivable),
    负债合计: num(r.total_debt),
    所有者权益合计: num(r.holder_equity_total),
    _ths: true
  })).filter((r) => r.日期);
  const bsRows = balThs.length ? mergeRows(raw.bsRows, balThs, ['日期', '截止日期']) : raw.bsRows;
  if (balThs.length) fields.push('balance');

  const cfThs = (cashflow || []).map((r) => ({
    日期: epochToDate(r.period_end_ms),
    截止日期: epochToDate(r.period_end_ms),
    经营活动现金流量净额: num(r.act_cash_flow_net),
    '购建固定、无形和其他长期资产支付现金': num(r.pay_fixed_assets_etc_cash),
    _ths: true
  })).filter((r) => r.日期);
  const cfRows = cfThs.length ? mergeRows(raw.cfRows, cfThs, ['日期', '截止日期']) : raw.cfRows;
  if (cfThs.length) fields.push('cashflow');

  // 指标：仅使用同花顺提供的 ROE 指标（最新期 + 近 3 个年报），其余估值/盈利/偿债
  // 指标由合并后的报表与估值快照计算，保持与原有评分口径一致。
  const ind = indicators || {};
  const latestInd = ind.latest ? { report: ind.latest.report || null, values: { ...(ind.latest.values || {}) } } : null;
  const annuals = Array.isArray(ind.annuals) ? ind.annuals.map((a) => ({ report: a?.report || null, values: { ...(a?.values || {}) } })) : [];
  const indUsed = !!(latestInd && num(latestInd.values.index_weighted_avg_roe) !== null);
  if (indUsed) fields.push('indicators.roe');

  const thsMeta = {
    used: true,
    fields,
    valuation: valuation || null,
    snapshotAt: thsDate || null,
    indicatorsUsed: !!indUsed,
    note: '同花顺官方金融数据 REST 为主源；5 年估值分位因官方公开 REST 不提供历史估值序列，仍用东方财富日频估值自算'
  };
  return {
    used: true,
    fields,
    raw: { ...raw, val, incRows, bsRows, cfRows, thsMeta, thsIndicators: { latest: latestInd, annuals } }
  };
}

export function pickAnnualRoe(indicators) {
  const out = [];
  for (const a of indicators?.annuals || []) {
    const v = num(a?.values?.index_weighted_avg_roe);
    if (v !== null) out.push(v);
  }
  return out;
}
