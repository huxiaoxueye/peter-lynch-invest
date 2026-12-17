import { SIGNALS } from './config.mjs';

const has = (v) => typeof v === 'number' && Number.isFinite(v);
const show = (v, unit = '') => {
  if (!has(v)) return '数据源不提供';
  if (unit === '%') return v.toFixed(2) + '%';
  if (unit === 'pp') return v.toFixed(2) + 'pp';
  if (unit === '倍') return v.toFixed(2) + '倍';
  return v.toFixed(2);
};

function mkCondition(code, label, actual, met, threshold, group) {
  return { code, label, actual, met, threshold: threshold ?? null, group: group || null };
}

export function evaluateSignals(m, classification, score) {
  const catKey = classification.category.key;
  if (catKey === 'VETO' || catKey === 'UNCLASSIFIED') {
    return {
      applicable: false,
      buy: { triggered: false, conditions: [], summary: catKey === 'VETO' ? '命中 R0 否决项，不输出买入信号' : '未分类，不输出买入信号' },
      sell: { triggered: false, conditions: [], triggeredReasons: [], summary: catKey === 'VETO' ? '命中 R0 否决项，不输出卖出信号' : '未分类，不输出卖出信号' }
    };
  }
  const b = SIGNALS.buy;
  const s = SIGNALS.sell;
  const total = score.total;
  const hScore = score.health.score;
  const buyConds = [];
  buyConds.push(mkCondition('B1', '总分 ≥ ' + b.totalMin, has(total) ? total.toFixed(1) : '数据源不提供', has(total) ? total >= b.totalMin : null, '≥' + b.totalMin, '买入前置'));
  buyConds.push(mkCondition('B2', '未命中任何 R0 否决项', classification.r0Triggered ? '命中' : '未命中', !classification.r0Triggered, '未命中', '买入前置'));
  buyConds.push(mkCondition('B3', '财务健康分 H ≥ ' + b.healthMin, has(hScore) ? hScore.toFixed(1) : '数据源不提供', has(hScore) ? hScore >= b.healthMin : null, '≥' + b.healthMin, '买入前置'));

  function addBuy(code, label, value, unit, test, threshold) {
    buyConds.push(mkCondition(code, label, show(value, unit), has(value) ? test(value) : null, threshold, 'B4 分类估值条件'));
  }
  if (catKey === 'FAST') {
    addBuy('B4-1', 'PEG ≤ ' + b.fast.pegMax, m.peg, '倍', (v) => v <= b.fast.pegMax, '≤' + b.fast.pegMax);
    addBuy('B4-2', 'PE 分位 ≤ ' + b.fast.pePctMax + '%', m.pe_pct, '%', (v) => v <= b.fast.pePctMax, '≤' + b.fast.pePctMax + '%');
  } else if (catKey === 'STABLE') {
    addBuy('B4-1', 'PE ≤ ' + b.stable.peMax, m.pe, '倍', (v) => v <= b.stable.peMax, '≤' + b.stable.peMax);
    addBuy('B4-2', 'PE 分位 ≤ ' + b.stable.pePctMax + '%', m.pe_pct, '%', (v) => v <= b.stable.pePctMax, '≤' + b.stable.pePctMax + '%');
  } else if (catKey === 'SLOW') {
    addBuy('B4-1', 'PE ≤ ' + b.slow.peMax, m.pe, '倍', (v) => v <= b.slow.peMax, '≤' + b.slow.peMax);
    addBuy('B4-2', '股息率 ≥ ' + b.slow.divYieldMin + '%', m.div_yield, '%', (v) => v >= b.slow.divYieldMin, '≥' + b.slow.divYieldMin + '%');
  } else if (catKey === 'CYCLICAL') {
    addBuy('B4-1', 'PE 分位 ≥ ' + b.cyclical.pePctMin + '%', m.pe_pct, '%', (v) => v >= b.cyclical.pePctMin, '≥' + b.cyclical.pePctMin + '%');
    addBuy('B4-2', 'PB 分位 ≤ ' + b.cyclical.pbPctMax + '%', m.pb_pct, '%', (v) => v <= b.cyclical.pbPctMax, '≤' + b.cyclical.pbPctMax + '%');
    addBuy('B4-3', 'PB ≤ ' + b.cyclical.pbMax, m.pb, '倍', (v) => v <= b.cyclical.pbMax, '≤' + b.cyclical.pbMax);
  } else if (catKey === 'TURNAROUND') {
    addBuy('B4-1', 'PB ≤ ' + b.turnaround.pbMax, m.pb, '倍', (v) => v <= b.turnaround.pbMax, '≤' + b.turnaround.pbMax);
    const tSection = score.sections.find((x) => x.key === 'T');
    const t1 = tSection?.items.find((x) => x.key === 't1');
    const t1Pts = t1 && t1.available ? t1.points : null;
    buyConds.push(mkCondition('B4-2', 'T1 ≥ ' + b.turnaround.t1Min + ' 分', has(t1Pts) ? t1Pts + ' 分（' + t1.bandLabel + '）' : '数据源不提供', has(t1Pts) ? t1Pts >= b.turnaround.t1Min : null, '≥' + b.turnaround.t1Min, 'B4 分类估值条件'));
  } else if (catKey === 'ASSET') {
    addBuy('B4-1', 'PB ≤ ' + b.asset.pbMax, m.pb, '倍', (v) => v <= b.asset.pbMax, '≤' + b.asset.pbMax);
    addBuy('B4-2', '现金/市值 ≥ ' + b.asset.cashRatioMin + '%', m.cash_ratio, '%', (v) => v >= b.asset.cashRatioMin, '≥' + b.asset.cashRatioMin + '%');
  }
  const buyTriggered = buyConds.every((c) => c.met === true);
  const buyMissing = buyConds.filter((c) => c.met === null).map((c) => c.code + ' ' + c.label);
  const buyFailed = buyConds.filter((c) => c.met === false).map((c) => c.code + ' ' + c.label + '（实际 ' + c.actual + '，阈值 ' + c.threshold + '）');
  const buySummary = buyTriggered
    ? '触发买入信号：B1–B4 全部满足（总分 ' + total.toFixed(1) + '，健康分 ' + hScore.toFixed(1) + '）'
    : '未触发买入信号' + (buyFailed.length ? '；未满足：' + buyFailed.join('；') : '') + (buyMissing.length ? '；数据缺失未能确认：' + buyMissing.join('；') : '');

  const sellConds = [];
  const addSell = (code, label, actual, met, group) => sellConds.push(mkCondition(code, label, actual, met, null, group));
  function condNum(code, label, value, unit, test, thresholdLabel, group) {
    addSell(code, label, show(value, unit), has(value) ? test(value) : null, group);
  }
  if (catKey === 'FAST') {
    condNum('S-OVER-1', 'PEG > ' + s.fast.pegMax, m.peg, '倍', (v) => v > s.fast.pegMax, '>' + s.fast.pegMax, '分类专属高估');
    condNum('S-OVER-2', 'PE 分位 > ' + s.fast.pePctMax + '%', m.pe_pct, '%', (v) => v > s.fast.pePctMax, '>' + s.fast.pePctMax + '%', '分类专属高估');
    condNum('S-OVER-3', '最新净利增速 < 0（增速失速）', m.g_np, '%', (v) => v < 0, '<0', '分类专属高估');
  } else if (catKey === 'STABLE') {
    condNum('S-OVER-1', 'PE > ' + s.stable.peMax, m.pe, '倍', (v) => v > s.stable.peMax, '>' + s.stable.peMax, '分类专属高估');
    condNum('S-OVER-2', 'PE 分位 > ' + s.stable.pePctMax + '%', m.pe_pct, '%', (v) => v > s.stable.pePctMax, '>' + s.stable.pePctMax + '%', '分类专属高估');
  } else if (catKey === 'SLOW') {
    condNum('S-OVER-1', '股息率 < ' + s.slow.divYieldMin + '%', m.div_yield, '%', (v) => v < s.slow.divYieldMin, '<' + s.slow.divYieldMin + '%', '分类专属高估');
    addSell('S-OVER-2', '分红中断', m.dividend_interrupted === true ? '是' : m.dividend_interrupted === false ? '否' : '数据源不提供', m.dividend_interrupted === null || m.dividend_interrupted === undefined ? null : m.dividend_interrupted === true, '分类专属高估');
  } else if (catKey === 'CYCLICAL') {
    const ok = has(m.pe_pct) && has(m.pb_pct) ? (m.pe_pct < s.cyclical.pePctMax && m.pb_pct > s.cyclical.pbPctMin) : null;
    addSell('S-OVER-1', 'PE 分位 < ' + s.cyclical.pePctMax + '% 且 PB 分位 > ' + s.cyclical.pbPctMin + '%（盈利顶部、估值高）', 'PE分位 ' + show(m.pe_pct, '%') + ' / PB分位 ' + show(m.pb_pct, '%'), ok, '分类专属高估');
  } else if (catKey === 'TURNAROUND') {
    const arr = Array.isArray(m.g_np_latest2) ? m.g_np_latest2 : [];
    const ok = arr.length >= 2 && arr.slice(0, 2).every((v) => has(v) && v < 0);
    const met = arr.length >= 2 && arr.slice(0, 2).every(has) ? ok : null;
    addSell('S-OVER-1', '扭亏后连续 2 期 g_np < 0', arr.length ? arr.slice(0, 2).map((v) => show(v, '%')).join(' / ') : '数据源不提供', met, '分类专属高估');
    condNum('S-OVER-2', '经营现金流转负（ocf < 0）', m.ocf_latest, '', (v) => v < 0, '<0', '分类专属高估');
  } else if (catKey === 'ASSET') {
    condNum('S-OVER-1', 'PB > ' + s.asset.pbMax + '（折价消失）', m.pb, '倍', (v) => v > s.asset.pbMax, '>' + s.asset.pbMax, '分类专属高估');
  }

  // 基本面恶化 D1–D5
  {
    const hist = Array.isArray(m.ocf_history) ? m.ocf_history.slice(0, 2) : [];
    const met = hist.length >= 2 && hist.every(has) ? hist.every((v) => v < 0) : null;
    addSell('D1', '连续 2 期经营现金流 < 0', hist.length ? hist.map((v) => has(v) ? (v / 1e8).toFixed(2) + '亿' : 'N/A').join(' / ') : '数据源不提供', met, '基本面恶化');
  }
  condNum('D2', '最新期净利增速 < −30%', m.g_np, '%', (v) => v < s.deterioration.gNpMin, '<' + s.deterioration.gNpMin + '%', '基本面恶化');
  {
    const met = has(m.debt) && has(m.debt_prev) ? (m.debt - m.debt_prev) > s.deterioration.debtRiseMax : null;
    addSell('D3', '资产负债率较上年同期上升 > ' + s.deterioration.debtRiseMax + 'pp', has(m.debt) && has(m.debt_prev) ? show(m.debt, '%') + ' vs ' + show(m.debt_prev, '%') + '（' + show(m.debt - m.debt_prev, 'pp') + '）' : '数据源不提供', met, '基本面恶化');
  }
  {
    const vals = [m.inv_gap, m.ar_gap].filter(has);
    const met = vals.length ? vals.some((v) => v > s.deterioration.gapMax) : null;
    addSell('D4', '存货或应收增速差 > ' + s.deterioration.gapMax + 'pp', '存货差 ' + show(m.inv_gap, 'pp') + ' / 应收差 ' + show(m.ar_gap, 'pp'), met, '基本面恶化');
  }
  condNum('D5', '毛利率较上年同期下降 > ' + s.deterioration.marginDropMax + 'pp', m.gross_margin_change, 'pp', (v) => v < -s.deterioration.marginDropMax, '<−' + s.deterioration.marginDropMax + 'pp', '基本面恶化');
  addSell('TOTAL', '总分 < ' + s.totalMin, has(total) ? total.toFixed(1) : '数据源不提供', has(total) ? total < s.totalMin : null, '总分触发');

  const sellTriggeredList = sellConds.filter((c) => c.met === true);
  const sellTriggered = sellTriggeredList.length > 0;
  const sellMissing = sellConds.filter((c) => c.met === null).map((c) => c.code);
  const sellSummary = sellTriggered
    ? '触发卖出信号：' + sellTriggeredList.map((c) => c.code + ' ' + c.label + '（' + c.actual + '）').join('；')
    : '未触发卖出信号' + (sellMissing.length ? '；数据缺失未能确认：' + sellMissing.join('、') : '');

  return {
    applicable: true,
    buy: { triggered: buyTriggered, conditions: buyConds, summary: buySummary, failed: buyFailed, missing: buyMissing },
    sell: { triggered: sellTriggered, conditions: sellConds, triggeredReasons: sellTriggeredList.map((c) => ({ code: c.code, label: c.label, actual: c.actual })), summary: sellSummary, missing: sellMissing }
  };
}
