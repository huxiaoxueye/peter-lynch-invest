import { CYCLICAL_INDUSTRIES, FINANCIAL_RE, RULES, ST_RE } from './config.mjs';
import { num, round } from './util.mjs';

const has = (v) => typeof v === 'number' && Number.isFinite(v);
const fmt = (v, d = 2) => (has(v) ? Number(v).toFixed(d) : '数据源不提供');
const pct = (v, d = 2) => (has(v) ? Number(v).toFixed(d) + '%' : '数据源不提供');

export function isCyclicalIndustry(industry) {
  if (!industry) return false;
  return CYCLICAL_INDUSTRIES.some((k) => String(industry).includes(k));
}

export function buildVetoChecks(m) {
  const checks = [];
  const add = (code, label, triggered, evidence, naReason) => {
    const status = triggered === true ? 'trigger' : triggered === false ? 'pass' : 'na';
    checks.push({ code, label, status, evidence: evidence || (status === 'na' ? '数据源不提供：' + (naReason || '缺少判定字段') : ''), naReason: status === 'na' ? (naReason || '缺少判定字段') : undefined });
  };
  // V1
  add('V1', RULES.veto.V1.label, ST_RE.test(m.name || ''), '证券简称=' + (m.name || '未提供'));
  // V2
  add('V2', '每股净资产 BPS ≤ 0', has(m.bps) ? m.bps <= 0 : null, 'BPS=' + fmt(m.bps) + ' 元', m.na?.bps);
  // V3
  add('V3', RULES.veto.V3.label, has(m.days_since_report) ? m.days_since_report > RULES.veto.V3.maxDays : null, '公告日期 ' + (m.latest_announce_date || '—') + '，距今 ' + (has(m.days_since_report) ? m.days_since_report : '—') + ' 天', m.na?.days_since_report);
  // V4
  if (m.isFinancial) add('V4', RULES.veto.V4.label, null, '金融业不适用', '金融业不适用');
  else add('V4', RULES.veto.V4.label, has(m.debt) ? m.debt >= RULES.veto.V4.threshold : null, '资产负债率=' + pct(m.debt), m.na?.debt);
  // V5
  if (m.isFinancial) add('V5', RULES.veto.V5.label, null, '金融业不适用', '金融业不适用');
  else add('V5', RULES.veto.V5.label, has(m.current) ? m.current < RULES.veto.V5.threshold : null, '流动比率=' + fmt(m.current) + ' 倍', m.na?.current);
  // V6
  {
    const hist = Array.isArray(m.ocf_history) ? m.ocf_history.slice(0, 2) : [];
    const vals = hist.filter(has);
    if (vals.length < 2) add('V6', RULES.veto.V6.label, null, '', '经营现金流连续 2 期数据不足');
    else add('V6', RULES.veto.V6.label, vals.every((v) => v < 0), '最近 2 期经营现金流=' + vals.map((v) => (v / 1e8).toFixed(2) + '亿').join(' / '));
  }
  // V7 / V8
  if (m.isFinancial) {
    add('V7', RULES.veto.V7.label, null, '金融业不适用', '金融业不适用');
    add('V8', RULES.veto.V8.label, null, '金融业不适用', '金融业不适用');
  } else {
    add('V7', RULES.veto.V7.label, has(m.inv_gap) ? m.inv_gap > RULES.veto.V7.threshold : null, '存货同比−营收同比=' + (has(m.inv_gap) ? round(m.inv_gap, 2) + 'pp' : '数据源不提供'), m.na?.inv_gap);
    add('V8', RULES.veto.V8.label, has(m.ar_gap) ? m.ar_gap > RULES.veto.V8.threshold : null, '应收同比−营收同比=' + (has(m.ar_gap) ? round(m.ar_gap, 2) + 'pp' : '数据源不提供'), m.na?.ar_gap);
  }
  // V9
  {
    const d = Array.isArray(m.deduct_annual) ? m.deduct_annual.slice(0, 2) : [];
    const vals = d.filter(has);
    if (vals.length < 2) add('V9', RULES.veto.V9.label, null, '', m.na?.deduct_annual || '港股/数据源不提供扣非归母净利润（近 2 年不足）');
    else add('V9', RULES.veto.V9.label, vals.every((v) => v < 0), '最近 2 年扣非归母净利润=' + vals.map((v) => (v / 1e8).toFixed(2) + '亿').join(' / '));
  }
  // V10
  {
    const threshold = m.market === 'HK' ? RULES.veto.V10.minHK : RULES.veto.V10.minA;
    const unit = m.market === 'HK' ? '亿港元' : '亿人民币';
    add('V10', RULES.veto.V10.label, has(m.marketCap) ? m.marketCap < threshold : null, '总市值=' + (has(m.marketCap) ? (m.marketCap / 1e8).toFixed(2) + unit : '数据源不提供') + '，下限=' + (threshold / 1e8) + unit, m.na?.marketCap);
  }
  // V11
  {
    const hist = Array.isArray(m.ocf_np_history) ? m.ocf_np_history.slice(0, 3) : [];
    const all = hist.length >= 3 && hist.every((v) => has(v) && v < RULES.veto.V11.ocfNp);
    if (!m.ocf_np_3_all_available || !has(m.ar_gap)) {
      add('V11', RULES.veto.V11.label, null, '', !has(m.ar_gap) ? '应收同比不可得（数据源不提供）' : '近 3 期 ocf_np 数据不足');
    } else {
      add('V11', RULES.veto.V11.label, all && m.ar_gap > RULES.veto.V11.arGap, 'ocf_np=' + hist.map((v) => fmt(v)).join('/') + '；ar_gap=' + round(m.ar_gap, 2) + 'pp');
    }
  }
  return checks;
}

export function classifyCompany(m, market = m.market) {
  const vetoChecks = buildVetoChecks(m);
  const triggered = vetoChecks.filter((c) => c.status === 'trigger');
  if (triggered.length) {
    return {
      r0Triggered: true,
      veto: { triggered, checks: vetoChecks },
      category: {
        key: 'VETO', name: '直接否决', rule: 'R0',
        hits: triggered.map((c) => c.code + '：' + c.label + '（' + c.evidence + '）'),
        note: '命中 R0 否决项，不打分、不进入分类。'
      },
      considered: []
    };
  }
  const considered = [];
  const th = RULES.classify;

  // R1 困境反转
  {
    const neg = has(m.negative_periods_6) ? m.negative_periods_6 : null;
    const conds = [
      { ok: neg !== null ? neg >= th.R1.minNegativePeriods : false, ev: '近 6 期亏损期数=' + (neg !== null ? neg : '数据不足') + '（需 ≥' + th.R1.minNegativePeriods + '）' },
      { ok: has(m.np_latest) ? m.np_latest > 0 : false, ev: '最新期归母净利=' + (has(m.np_latest) ? (m.np_latest / 1e8).toFixed(2) + '亿' : '数据源不提供') },
      { ok: has(m.ocf_latest) ? m.ocf_latest > 0 : false, ev: '最新期经营现金流=' + (has(m.ocf_latest) ? (m.ocf_latest / 1e8).toFixed(2) + '亿' : '数据源不提供') },
      { ok: has(m.debt) ? m.debt < th.R1.debtMax : false, ev: '资产负债率=' + pct(m.debt) + '（需 <' + th.R1.debtMax + '%）' }
    ];
    const hit = neg !== null && conds.every((c) => c.ok);
    considered.push({ rule: 'R1', name: '困境反转', hit });
    if (hit) {
      const cyclicalDouble = market === 'A' && isCyclicalIndustry(m.industry);
      return {
        r0Triggered: false, veto: { triggered: [], checks: vetoChecks },
        category: {
          key: 'TURNAROUND', name: '困境反转', rule: 'R1',
          hits: ['R1 困境反转：' + conds.map((c) => c.ev).join('；') + '（全部满足）'],
          note: '若同时属于周期行业白名单，标记“周期/困境反转双重属性”，建议人工核实。',
          doubleAttribute: cyclicalDouble ? '周期/困境反转双重属性' : null
        },
        considered
      };
    }
  }

  // R2 / R2' 周期
  {
    const series = (m.np_growth_series || []).filter(has);
    const range = series.length >= 2 ? Math.max(...series) - Math.min(...series) : null;
    const hasNegGrowth = series.some((g) => g < 0);
    const industryOk = market === 'A' ? isCyclicalIndustry(m.industry) : true;
    const threshold = market === 'HK' ? th.R2.rangeHK : th.R2.rangeA;
    const hit = industryOk && range !== null && range > threshold && hasNegGrowth;
    considered.push({ rule: market === 'HK' ? "R2'" : 'R2', name: '周期', hit });
    if (hit) {
      const rule = market === 'HK' ? "R2'" : 'R2';
      return {
        r0Triggered: false, veto: { triggered: [], checks: vetoChecks },
        category: {
          key: 'CYCLICAL', name: '周期', rule,
          hits: [rule + ' 周期：' + (market === 'A' ? '行业“' + (m.industry || '未提供') + '”∈周期白名单；' : '港股无行业字段，走 R2′ 兜底；') + '近 5 年净利同比出现过负增长，增速极差=' + range.toFixed(2) + 'pp（阈值 >' + threshold + 'pp）'],
          note: market === 'HK' ? '港股无行业字段，周期判定采用 R2′（增速极差 > 60pp）' : ''
        },
        considered
      };
    }
  }

  // R3 隐蔽资产
  {
    const assetHits = [];
    if (has(m.cash_ratio) && m.cash_ratio > th.R3.cashRatio * 100) assetHits.push('现金/市值=' + pct(m.cash_ratio));
    if (has(m.fixed_ratio) && m.fixed_ratio > th.R3.fixedRatio * 100) assetHits.push('固定资产/市值=' + pct(m.fixed_ratio));
    if (has(m.lte_ratio) && m.lte_ratio > th.R3.lteRatio * 100) assetHits.push('长期股权投资/市值=' + pct(m.lte_ratio));
    if (has(m.ire_ratio) && m.ire_ratio > th.R3.ireRatio * 100) assetHits.push('投资性房地产/市值=' + pct(m.ire_ratio));
    const hit = has(m.pb) && has(m.bps) && m.pb < th.R3.pbMax && m.bps > 0 && assetHits.length > 0;
    considered.push({ rule: 'R3', name: '隐蔽资产', hit });
    if (hit) {
      return {
        r0Triggered: false, veto: { triggered: [], checks: vetoChecks },
        category: {
          key: 'ASSET', name: '隐蔽资产', rule: 'R3',
          hits: ['R3 隐蔽资产：PB=' + fmt(m.pb) + ' < ' + th.R3.pbMax + '；BPS=' + fmt(m.bps) + ' > 0；' + assetHits.join('；')],
          note: '代理指标，建议人工核实资产质量（土地重估、子公司持股价值等未体现在报表中）。'
        },
        considered
      };
    }
  }

  // R4 快速增长
  {
    const growthOk = (has(m.g_np_3y) && m.g_np_3y >= th.R4.cagrMin) || (has(m.g_rev_3y) && m.g_rev_3y >= th.R4.cagrMin);
    const latestOk = has(m.g_np) && m.g_np >= th.R4.gNpMin;
    const capMax = market === 'HK' ? th.R4.mcapMaxHK : th.R4.mcapMaxA;
    const capOk = has(m.marketCap) && m.marketCap < capMax;
    const roeOk = has(m.roe) && m.roe >= th.R4.roeMin;
    const hit = growthOk && latestOk && capOk && roeOk;
    considered.push({ rule: 'R4', name: '快速增长', hit });
    if (hit) {
      return {
        r0Triggered: false, veto: { triggered: [], checks: vetoChecks },
        category: {
          key: 'FAST', name: '快速增长', rule: 'R4',
          hits: ['R4 快速增长：净利CAGR=' + pct(m.g_np_3y) + ' / 营收CAGR=' + pct(m.g_rev_3y) + '（≥20% 任一）；最新净利增速=' + pct(m.g_np) + '（≥15%）；市值=' + (m.marketCap / 1e8).toFixed(1) + (market === 'HK' ? '亿港元' : '亿人民币') + '（<' + (capMax / 1e8) + '亿）；ROE=' + pct(m.roe) + '（≥10%）'],
          note: ''
        },
        considered
      };
    }
  }

  // R5 稳定增长
  {
    const cagrOk = (has(m.g_np_3y) && m.g_np_3y >= th.R5.cagrLo && m.g_np_3y < th.R5.cagrHi) || (has(m.g_rev_3y) && m.g_rev_3y >= th.R5.cagrLo && m.g_rev_3y < th.R5.cagrHi);
    const profitOk = m.np_annual_all_positive === true;
    const capMin = market === 'HK' ? th.R5.mcapMinHK : th.R5.mcapMinA;
    const capOk = has(m.marketCap) && m.marketCap >= capMin;
    const hit = cagrOk && profitOk && capOk;
    considered.push({ rule: 'R5', name: '稳定增长', hit });
    if (hit) {
      return {
        r0Triggered: false, veto: { triggered: [], checks: vetoChecks },
        category: {
          key: 'STABLE', name: '稳定增长', rule: 'R5',
          hits: ['R5 稳定增长：净利CAGR=' + pct(m.g_np_3y) + ' / 营收CAGR=' + pct(m.g_rev_3y) + '（10–20% 任一）；近 5 年归母净利润均为正；市值=' + (m.marketCap / 1e8).toFixed(1) + (market === 'HK' ? '亿港元' : '亿人民币') + '（≥' + (capMin / 1e8) + '亿）'],
          note: ''
        },
        considered
      };
    }
  }

  // R6 缓慢增长
  {
    const cagrOk = has(m.g_np_3y) && has(m.g_rev_3y) && m.g_np_3y < th.R6.cagrMax && m.g_rev_3y < th.R6.cagrMax;
    const profitOk = m.np_annual_all_positive === true;
    const divOk = has(m.div_yield) && m.div_yield >= th.R6.divYieldMin;
    const hit = cagrOk && profitOk && divOk;
    considered.push({ rule: 'R6', name: '缓慢增长', hit });
    if (hit) {
      return {
        r0Triggered: false, veto: { triggered: [], checks: vetoChecks },
        category: {
          key: 'SLOW', name: '缓慢增长', rule: 'R6',
          hits: ['R6 缓慢增长：净利CAGR=' + pct(m.g_np_3y) + ' 且 营收CAGR=' + pct(m.g_rev_3y) + '（均 <10%）；近 5 年归母净利润均为正；股息率=' + pct(m.div_yield) + '（≥3%）'],
          note: ''
        },
        considered
      };
    }
  }

  // R7 未分类
  considered.push({ rule: 'R7', name: '未分类', hit: true });
  return {
    r0Triggered: false, veto: { triggered: [], checks: vetoChecks },
    category: {
      key: 'UNCLASSIFIED', name: '未分类', rule: 'R7',
      hits: ['R7 未分类：不满足 R1–R6 任一分类的全部条件'],
      note: '无法归类，建议人工判断；只给财务健康分，不给投资结论与买卖信号。'
    },
    considered
  };
}
