import { BANDS, CATEGORY, RULES, ST_RE, TURNAROUND_T1, SIGNALS } from './config.mjs';
import { num, mean, populationStd, round } from './util.mjs';

const has = (v) => typeof v === 'number' && Number.isFinite(v);
const fmtVal = (v, unit = '') => {
  if (!has(v)) return '数据源不提供';
  if (unit === '%') return v.toFixed(2) + '%';
  if (unit === 'pp') return v.toFixed(2) + 'pp';
  if (unit === '倍' || unit === 'x') return v.toFixed(2) + '倍';
  return Number(v).toFixed(2);
};

export function bandPick(value, bands) {
  if (!has(value)) return null;
  for (const b of bands) {
    if (b.min !== undefined && value < b.min) continue;
    if (b.minExcl !== undefined && value <= b.minExcl) continue;
    if (b.max !== undefined && value > b.max) continue;
    if (b.maxExcl !== undefined && value >= b.maxExcl) continue;
    return { pts: b.pts, label: b.label };
  }
  return null;
}

const GENERIC_MAP = {
  fast: {
    g1: { metric: 'g_np_3y', unit: '%' }, g2: { metric: 'g_rev_3y', unit: '%' },
    g3: { metric: 'g_np', unit: '%' }, g4: { metric: 'roe', unit: '%' },
    v1: { metric: 'peg', unit: '倍' }, v2: { metric: 'pe_pct', unit: '%' },
    v3: { metric: 'ps_pct', unit: '%' }, v4: { metric: 'pcf_pct', unit: '%' }
  },
  stable: {
    g1: { metric: 'g_np_3y', unit: '%' }, g2: { metric: '__np_growth_std__', unit: 'pp' },
    g3: { metric: 'roe', unit: '%' }, v1: { metric: 'pe', unit: '倍' },
    v2: { metric: 'pe_pct', unit: '%' }, v3: { metric: 'div_yield', unit: '%' },
    v4: { metric: 'pcf_pct', unit: '%' }
  },
  slow: {
    d1: { metric: 'div_yield', unit: '%' }, d2: { metric: 'payout_ratio', unit: '%' },
    d3: { metric: 'dividend_years', unit: '年' }, d4: { metric: 'g_np_3y', unit: '%' },
    v1: { metric: 'pe', unit: '倍' }, v2: { metric: 'pe_pct', unit: '%' },
    v3: { metric: 'pb_pct', unit: '%' }
  },
  cyclical: {
    c1: { metric: 'pe_pct', unit: '%' }, c2: { metric: 'pb_pct', unit: '%' },
    c3: { metric: '__roe_relative__', unit: '倍' }, v1: { metric: 'pb', unit: '倍' },
    v2: { metric: 'ps_pct', unit: '%' }, v3: { metric: 'cash_ratio', unit: '%' }
  },
  turnaround: {
    t3: { metric: 'gross_margin_change', unit: 'pp' }, t4: { metric: 'g_rev', unit: '%' },
    s1: { metric: 'debt', unit: '%' }, s2: { metric: 'current', unit: '倍' },
    s3: { metric: 'cash_to_liab', unit: '倍' }, v1: { metric: 'pb', unit: '倍' },
    v2: { metric: 'ps_pct', unit: '%' }
  },
  asset: {
    a1: { metric: 'pb', unit: '倍' }, a2: { metric: 'cash_ratio', unit: '%' },
    a3: { metric: 'bps_price', unit: '倍' }, q1: { metric: 'fixed_ratio', unit: '%' },
    q2: { metric: 'lte_ratio', unit: '%' }, q3: { metric: 'ire_ratio', unit: '%' },
    q4: { metric: 'shares_growth_3y', unit: '%' }
  }
};

export function buildHealth(m) {
  const items = [];
  const spec = [
    ['h1', 'debt'], ['h2', 'ocf_np'], ['h3', 'current'], ['h4', 'inv_gap'], ['h5', 'ar_gap']
  ];
  for (const [key, metric] of spec) {
    const def = BANDS.health[key];
    const base = { key, label: def.label, max: 20, unit: def.unit };
    let reason = m.na?.[metric] || '数据源不提供';
    if (m.isFinancial && ['h1', 'h3', 'h5'].includes(key)) {
      items.push({ ...base, value: null, display: '数据源不提供', points: null, bandLabel: '金融业固定 N/A', available: false, reason: '金融业固定 N/A（' + def.label + '）' });
      continue;
    }
    if (key === 'h2') {
      if (has(m.np_latest) && m.np_latest <= 0) {
        items.push({ ...base, value: m.ocf_np, display: '净利≤0', points: 0, bandLabel: '净利≤0 → 0 分', available: true, reason: null, note: '归母净利润≤0，按规则 H2 记 0 分' });
        continue;
      }
      if (!has(metricValue(m, metric))) {
        items.push({ ...base, value: null, display: '数据源不提供', points: null, bandLabel: 'N/A', available: false, reason });
        continue;
      }
    }
    const value = metricValue(m, metric);
    if (!has(value)) {
      items.push({ ...base, value: null, display: '数据源不提供', points: null, bandLabel: 'N/A', available: false, reason });
      continue;
    }
    const picked = bandPick(value, def.bands);
    if (!picked) {
      items.push({ ...base, value, display: fmtVal(value, def.unit), points: null, bandLabel: 'N/A', available: false, reason: '无适用分档' });
      continue;
    }
    items.push({ ...base, value, display: fmtVal(value, def.unit), points: picked.pts, bandLabel: picked.label, available: true, reason: null });
  }
  const avail = items.filter((x) => x.available);
  const rawSum = avail.reduce((a, b) => a + b.points, 0);
  const rawMax = avail.length * 20;
  const score = rawMax > 0 ? (rawSum / rawMax) * 100 : null;
  return {
    score: score === null ? null : round(score, 1),
    rawScore: score,
    rawSum, rawMax,
    items,
    naCount: items.length - avail.length,
    renormalized: avail.length < items.length,
    formulaNote: avail.length < items.length ? 'N/A 子项不计，按剩余 ' + avail.length + ' 项折算到 0–100：' + rawSum + '/' + rawMax + '×100' : '五项合计 ' + rawSum + '/100'
  };
}

function metricValue(m, metric) {
  if (metric === '__np_growth_std__') {
    const series = (m.np_growth_series || []).filter(has).slice(-5);
    if (series.length < 3) return null;
    return populationStd(series);
  }
  if (metric === '__roe_relative__') {
    if (!has(m.roe) || !has(m.roe_3y_mean) || m.roe_3y_mean <= 0) return null;
    return m.roe / m.roe_3y_mean;
  }
  return has(m[metric]) ? m[metric] : null;
}

function buildSpecialItem(key, m, table, categoryKey) {
  if (key === 't1') {
    const base = { key: 't1', label: 'T1 最新期净利 vs 上年同期', max: 35, unit: '' };
    const cur = m.np_latest, prev = m.np_prev_same;
    if (!has(cur) || !has(prev)) {
      return { ...base, value: null, display: '数据源不提供', points: null, bandLabel: 'N/A', available: false, reason: m.na?.np_prev_same || '最新期或上年同期归母净利缺失，无法判定' };
    }
    const curTxt = (cur / 1e8).toFixed(2) + '亿', prevTxt = (prev / 1e8).toFixed(2) + '亿';
    if (prev < 0 && cur > 0) {
      return { ...base, value: cur, display: '上年同期 ' + prevTxt + ' → 本期 ' + curTxt, points: TURNAROUND_T1.turnProfit, bandLabel: '扭亏为盈', available: true, reason: null };
    }
    if (prev < 0 && cur < 0) {
      const shrink = ((Math.abs(prev) - Math.abs(cur)) / Math.abs(prev)) * 100;
      let pts = 0, label = '亏损扩大';
      for (const b of TURNAROUND_T1.shrinkBands) { if (shrink >= b.min) { pts = b.pts; label = '亏损收窄 ' + shrink.toFixed(1) + '%'; break; } }
      return { ...base, value: shrink, display: '上年同期 ' + prevTxt + ' → 本期 ' + curTxt + '（收窄 ' + shrink.toFixed(1) + '%）', points: pts, bandLabel: label, available: true, reason: null };
    }
    return { ...base, value: null, display: '上年同期 ' + prevTxt + '，本期 ' + curTxt, points: 0, bandLabel: '非扭亏/非亏损收窄', available: true, reason: null };
  }
  if (key === 't2') {
    const base = { key: 't2', label: 'T2 经营现金流', max: 25, unit: '' };
    const ocf = m.ocf_latest ?? m.ocf;
    if (!has(ocf)) return { ...base, value: null, display: '数据源不提供', points: null, bandLabel: 'N/A', available: false, reason: m.na?.ocf || '经营现金流缺失' };
    const np = m.np_latest;
    const both = has(np);
    let pts, label;
    if (ocf > 0 && both && ocf >= np) { pts = 25; label = 'OCF≥净利润 且 >0'; }
    else if (ocf > 0) { pts = 18; label = both ? 'OCF>0 但低于净利润' : 'OCF>0（净利缺失，按 >0 档）'; }
    else { pts = 0; label = 'OCF≤0'; }
    return { ...base, value: ocf, display: (ocf / 1e8).toFixed(2) + '亿' + (both ? ' vs 净利 ' + (np / 1e8).toFixed(2) + '亿' : ''), points: pts, bandLabel: label, available: true, reason: null };
  }
  if (key === 's4') {
    const base = { key: 's4', label: 'S4 净资产 >0 且非 ST', max: 15, unit: '' };
    if (!has(m.bps)) return { ...base, value: null, display: '数据源不提供', points: null, bandLabel: 'N/A', available: false, reason: m.na?.bps || 'BPS 缺失' };
    const ok = m.bps > 0 && !ST_RE.test(m.name || '');
    return { ...base, value: ok ? 1 : 0, display: 'BPS=' + m.bps.toFixed(2) + '；简称“' + (m.name || '') + '”', points: ok ? 15 : 0, bandLabel: ok ? '是' : '否', available: true, reason: null };
  }
  if (key === 'v3' && table === 'turnaround') {
    const def = BANDS.turnaround.v3;
    const base = { key: 'v3', label: def.label, max: 20, unit: '亿' };
    if (!has(m.marketCap)) return { ...base, value: null, display: '数据源不提供', points: null, bandLabel: 'N/A', available: false, reason: m.na?.marketCap || '总市值缺失' };
    const capYi = m.marketCap / 1e8;
    const effective = m.market === 'HK' ? capYi / 2 : capYi;
    const picked = bandPick(effective, def.bands);
    return { ...base, value: effective, display: capYi.toFixed(1) + '亿' + (m.market === 'HK' ? '港元（按 1/2 折算为 ' + effective.toFixed(1) + '亿）' : '人民币'), points: picked.pts, bandLabel: picked.label, available: true, reason: null };
  }
  return null;
}

function buildGenericItem(table, subKey, m) {
  const def = BANDS[table]?.[subKey];
  if (!def) return null;
  const map = GENERIC_MAP[table]?.[subKey];
  const unit = map?.unit || '';
  const max = Math.max(...def.bands.map((b) => b.pts));
  const base = { key: subKey, label: def.label, max, unit };
  let value = null, reason = '数据源不提供', displayOverride = null;
  if (map) {
    if (map.metric === '__np_growth_std__') {
      const series = (m.np_growth_series || []).filter(has).slice(-5);
      if (series.length >= 3) value = populationStd(series);
      reason = '近 5 年净利同比增速样本不足（<' + 3 + ' 期）';
      if (has(value)) displayOverride = value.toFixed(2) + 'pp（' + series.length + ' 期）';
    } else if (map.metric === '__roe_relative__') {
      if (has(m.roe) && has(m.roe_3y_mean) && m.roe_3y_mean > 0) value = m.roe / m.roe_3y_mean;
      reason = m.na?.roe_3y_mean || m.na?.roe || 'ROE 或近 3 年 ROE 均值缺失';
      if (has(value)) displayOverride = value.toFixed(2) + '×（ROE ' + m.roe.toFixed(2) + '% / 均值 ' + m.roe_3y_mean.toFixed(2) + '%）';
    } else {
      value = has(m[map.metric]) ? m[map.metric] : null;
      reason = m.na?.[map.metric] || '数据源不提供';
    }
  }
  if (!has(value)) {
    return { ...base, value: null, display: '数据源不提供', points: null, bandLabel: 'N/A', available: false, reason };
  }
  const picked = bandPick(value, def.bands);
  if (!picked) return { ...base, value, display: displayOverride || fmtVal(value, unit), points: null, bandLabel: 'N/A', available: false, reason: '无适用分档' };
  let display = displayOverride;
  if (!display) {
    if (unit === '年') display = Number.isInteger(value) ? value + ' 年' : value.toFixed(1) + ' 年';
    else if (unit === '亿') display = value.toFixed(1) + ' 亿';
    else display = fmtVal(value, unit);
  }
  return { ...base, value, display, points: picked.pts, bandLabel: picked.label, available: true, reason: null };
}

export function scoreCompany(m, classification) {
  const health = buildHealth(m);
  const catKey = classification.category.key;
  if (catKey === 'VETO') {
    return {
      categoryKey: 'VETO', categoryName: '直接否决', health, sections: [], total: null, totalRounded: null,
      conclusion: '直接否决', conclusionBand: 'R0 前置否决', formulaText: '命中 R0 否决项，不打分。',
      radar: { valuation: null, category: null, health: health.score, cashQuality: null, debtSafety: null },
      weightsUsed: {}, weightsSum: 0, renormalizedWeights: false
    };
  }
  const cat = CATEGORY[catKey] || CATEGORY.UNCLASSIFIED;
  const sections = [];
  for (const [secKey, weight] of Object.entries(cat.weights)) {
    if (secKey === 'H') {
      sections.push({
        key: 'H', name: '健康分', weight, score: health.score, rawScore: health.rawScore,
        items: health.items, rawSum: health.rawSum, rawMax: health.rawMax, renormalized: health.renormalized,
        formulaNote: health.formulaNote
      });
      continue;
    }
    const table = cat.table;
    const subKeys = cat.sections[secKey] || [];
    const items = subKeys.map((sk) => {
      const special = buildSpecialItem(sk, m, table, catKey);
      return special || buildGenericItem(table, sk, m);
    }).filter(Boolean);
    const avail = items.filter((x) => x.available);
    const rawSum = avail.reduce((a, b) => a + b.points, 0);
    const rawMax = avail.reduce((a, b) => a + b.max, 0);
    const rawScore = rawMax > 0 ? (rawSum / rawMax) * 100 : null;
    const names = { V: '估值分', G: '成长分', D: '股息分', C: '周期位置分', T: '反转证据分', S: '财务安全分', A: '资产折价分', Q: '资产质量分' };
    sections.push({
      key: secKey, name: names[secKey] || secKey, weight,
      score: rawScore === null ? null : round(rawScore, 1), rawScore,
      items, rawSum, rawMax,
      renormalized: avail.length < items.length,
      formulaNote: rawMax > 0 ? (avail.length < items.length ? 'N/A 子项不计，按剩余 ' + avail.length + '/' + items.length + ' 项重归一化：' + rawSum + '/' + rawMax + '×100' : '子项合计 ' + rawSum + '/' + rawMax) : '全部子项 N/A，无法评分'
    });
  }
  if (catKey === 'UNCLASSIFIED') {
    return {
      categoryKey: 'UNCLASSIFIED', categoryName: '未分类', health,
      sections: [{ key: 'H', name: '健康分', weight: 1, score: health.score, rawScore: health.rawScore, items: health.items, rawSum: health.rawSum, rawMax: health.rawMax, renormalized: health.renormalized, formulaNote: health.formulaNote }],
      total: null, totalRounded: null, conclusion: '无法归类', conclusionBand: 'R7 未分类', formulaText: '未分类：仅给财务健康分，不给投资结论。',
      radar: { valuation: null, category: null, health: health.score, cashQuality: healthItemPct(health, 'h2'), debtSafety: healthItemPct(health, 'h1') },
      weightsUsed: {}, weightsSum: 0, renormalizedWeights: false
    };
  }
  const weighted = sections.filter((s) => s.weight > 0 && has(s.rawScore));
  const weightSum = weighted.reduce((a, s) => a + s.weight, 0);
  let totalRaw = null;
  if (weightSum > 0) {
    totalRaw = weighted.reduce((a, s) => a + s.weight * s.rawScore, 0) / weightSum;
  }
  const total = totalRaw === null ? null : round(totalRaw, 1);
  const th = RULES.conclusion;
  let conclusion = '数据不足', band = '';
  if (total !== null) {
    if (total >= th.key) { conclusion = '值得重点研究'; band = '≥' + th.key + ' 档'; }
    else if (total >= th.watch) { conclusion = '值得关注'; band = th.watch + '–' + (th.key - 1) + ' 档'; }
    else if (total >= th.wait) { conclusion = '观望'; band = th.wait + '–' + (th.watch - 1) + ' 档'; }
    else { conclusion = '不建议'; band = '<' + th.wait + ' 档'; }
  }
  const weightMap = Object.fromEntries(weighted.map((s) => [s.key, s.weight]));
  const formulaText = total === null
    ? '所有加权分项均为 N/A，无法计算总分。'
    : '总分 ' + total.toFixed(1) + ' = ' + weighted.map((s) => s.weight.toFixed(2) + '×' + s.name + ' ' + s.rawScore.toFixed(1)).join(' + ') + (Math.abs(weightSum - 1) > 1e-9 ? '（权重和=' + weightSum.toFixed(2) + '，缺失分项已按可得权重重归一化）' : '');
  const sec = (k) => sections.find((s) => s.key === k);
  const categorySection = sections.find((s) => !['V', 'H'].includes(s.key));
  const radar = {
    valuation: sec('V')?.rawScore ?? null,
    category: categorySection?.rawScore ?? null,
    health: health.rawScore,
    cashQuality: healthItemPct(health, 'h2'),
    debtSafety: healthItemPct(health, 'h1')
  };
  return {
    categoryKey: catKey, categoryName: cat.name, health, sections,
    total, totalRounded: total, conclusion, conclusionBand: band, formulaText, radar,
    weightsUsed: weightMap, weightsSum: weightSum, renormalizedWeights: Math.abs(weightSum - 1) > 1e-9
  };
}

function healthItemPct(health, key) {
  const item = health.items.find((x) => x.key === key);
  if (!item || !item.available || item.points === null) return null;
  return round((item.points / item.max) * 100, 1);
}
