import { num, pctChange, round, parseDate, fmtDate } from './util.mjs';
import { PERCENTILE } from './config.mjs';

export function dateOf(row, fields = ['日期', '报告期', '截止日期']) {
  for (const f of fields) {
    if (row && row[f] !== undefined && row[f] !== null) {
      const d = fmtDate(row[f]);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    }
  }
  return null;
}

export function priorYear(dateStr) {
  const d = parseDate(dateStr);
  if (!d) return null;
  const y = d.getFullYear() - 1;
  const m = d.getMonth();
  const day = d.getDate();
  const p = new Date(y, m, 1);
  const lastDay = new Date(y, m + 1, 0).getDate();
  p.setDate(Math.min(day, lastDay));
  return fmtDate(p);
}

export function minusYears(dateStr, years) {
  const d = parseDate(dateStr);
  if (!d) return null;
  const y = d.getFullYear() - years;
  const res = new Date(y, d.getMonth(), d.getDate());
  return fmtDate(res);
}

export function sortRowsDesc(rows, fields = ['日期', '报告期', '截止日期']) {
  return [...rows].map((r) => ({ r, d: dateOf(r, fields) || '' })).sort((a, b) => b.d.localeCompare(a.d)).map((x) => x.r);
}

export function sortRowsAsc(rows, fields = ['日期', '报告期', '截止日期']) {
  return [...rows].map((r) => ({ r, d: dateOf(r, fields) || '' })).sort((a, b) => a.d.localeCompare(b.d)).map((x) => x.r);
}

export function indexByDate(rows, fields = ['日期', '报告期', '截止日期']) {
  const m = new Map();
  for (const r of rows) { const d = dateOf(r, fields); if (d) m.set(d, r); }
  return m;
}

export function annualRows(rows, fields = ['日期', '报告期', '截止日期']) {
  return sortRowsDesc(rows, fields).filter((r) => { const d = dateOf(r, fields); return d && d.slice(5) === '12-31'; });
}

export function cagr(annualValues, maxYears = 3) {
  // 仅剔除缺失值；保留负值以保持年报期数对齐。终值或基值 ≤ 0 时按 N/A 处理。
  const vals = annualValues.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (vals.length < 2) return { value: null, years: 0, note: '完整年报不足 2 期', reason: '完整年报不足 2 期' };
  const n = Math.min(maxYears, vals.length - 1);
  const cur = vals[0], base = vals[n];
  if (!(cur > 0) || !(base > 0)) return { value: null, years: n, note: '基期或最新年报净利/营收 ≤ 0', reason: '基期或最新年报对应值为负，无法计算 CAGR' };
  const v = ((cur / base) ** (1 / n) - 1) * 100;
  return { value: v, years: n, note: n < 3 ? '仅 ' + n + ' 年数据' : '' };
}

export function computeTtmMap(f10Rows, field) {
  const rows = sortRowsAsc(f10Rows, ['REPORT_DATE']).map((r) => ({ date: fmtDate(r.REPORT_DATE), raw: r, val: num(r[field]) }));
  const byDate = new Map(rows.map((x) => [x.date, x]));
  const out = new Map();
  for (const x of rows) {
    if (x.val === null) { out.set(x.date, null); continue; }
    if (x.date.slice(5) === '12-31') { out.set(x.date, x.val); continue; }
    // 找最近一期年报（< 当前报告期）
    let annual = null;
    for (const y of rows) { if (y.date < x.date && y.date.slice(5) === '12-31' && y.val !== null) annual = y; }
    const prev = byDate.get(priorYear(x.date));
    if (!annual || !prev || prev.val === null) { out.set(x.date, null); continue; }
    out.set(x.date, x.val + annual.val - prev.val);
  }
  return out;
}

export function percentileFromSeries(series, current, meta = {}) {
  const minSample = meta.minSample ?? PERCENTILE.minSample;
  const windowStart = meta.windowStart || '';
  const windowEnd = meta.windowEnd || '';
  if (current === null || current === undefined || !Number.isFinite(current)) {
    return { pct: null, reason: '当前值缺失，无法计算分位', sample: 0, windowStart, windowEnd };
  }
  if (current <= 0) {
    return { pct: null, reason: '当前值 ≤ 0（亏损/负现金流），按 N/A 处理', sample: 0, windowStart, windowEnd };
  }
  const vals = series.filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
  if (vals.length < minSample) {
    return { pct: null, reason: '有效样本不足（' + vals.length + ' < ' + minSample + ' 个交易日）', sample: vals.length, windowStart, windowEnd };
  }
  const sorted = [...vals].sort((a, b) => a - b);
  const below = vals.filter((v) => v <= current).length;
  const pct = (below / vals.length) * 100;
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];
  return {
    pct: round(pct, 2), sample: vals.length, windowStart, windowEnd,
    min: round(sorted[0], 2), median: round(q(0.5), 2), max: round(sorted[sorted.length - 1], 2),
    p20: round(q(0.2), 2), p80: round(q(0.8), 2),
    method: meta.method || '5 年交易日序列百分位：分位 = 序列中 ≤ 当前值的交易日数 / 有效样本数 × 100；仅保留 >0 的有效值'
  };
}

export function percentileFromObjectRows(rows, field, current, meta) {
  const series = rows.map((r) => num(r[field]));
  return percentileFromSeries(series, current, meta);
}

export function median(arr) {
  const xs = arr.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function grossMargin(rev, cost) {
  const r = num(rev), c = num(cost);
  if (r === null || c === null || r <= 0) return null;
  return ((r - c) / r) * 100;
}

export function changePct(cur, prev) { return pctChange(cur, prev); }

export function consecutiveNegative(valuesDesc) {
  let n = 0;
  for (const v of valuesDesc) {
    if (typeof v === 'number' && Number.isFinite(v) && v < 0) n += 1; else break;
  }
  return n;
}

export function currentRatioValue(curAssets, curLiab) {
  const a = num(curAssets), l = num(curLiab);
  if (a === null || l === null || l === 0) return null;
  return a / l;
}

export function convertUnits(rows, multiplier = 1e4, exclude = new Set()) {
  return rows.map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      if (exclude.has(k) || typeof v !== 'number') out[k] = v;
      else out[k] = v * multiplier;
    }
    return out;
  });
}

export function asOfDateFromNow(now = new Date()) { return fmtDate(now); }
