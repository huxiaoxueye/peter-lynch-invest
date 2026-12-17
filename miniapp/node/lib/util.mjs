// 通用工具：数字解析、格式化、日期、并发限流、N/A 标记
export function num(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.replace(/,/g, '').replace(/%/g, '').trim();
    if (!s || s === '-' || s === '--' || s === 'null' || s === 'undefined' || s === 'N/A') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
export function round(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round((v + Number.EPSILON) * f) / f;
}
export function pctChange(cur, prev) {
  const c = num(cur), p = num(prev);
  if (c === null || p === null || p === 0) return null;
  if (p < 0) return null; // 基期为负时同比无经济意义，按 N/A
  return (c / p - 1) * 100;
}
export function ratio(a, b) {
  const x = num(a), y = num(b);
  if (x === null || y === null || y === 0) return null;
  return x / y;
}
export function addDays(date, n) {
  const d = new Date(typeof date === 'string' ? date + 'T00:00:00' : date);
  d.setDate(d.getDate() + n);
  return d;
}
export function parseDate(s) {
  if (!s) return null;
  if (s instanceof Date) return isNaN(s) ? null : s;
  const str = String(s).trim().slice(0, 10).replace(/\//g, '-');
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(str + 'T00:00:00');
  return isNaN(d) ? null : d;
}
export function fmtDate(s) {
  const d = parseDate(s);
  if (!d) return '';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
export function daysBetween(from, to) {
  const a = parseDate(from), b = parseDate(to);
  if (!a || !b) return null;
  return Math.floor((b.getTime() - a.getTime()) / 86400000);
}
export function mean(arr) {
  const xs = arr.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}
export function populationStd(arr) {
  const xs = arr.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
}
export function fmtAmount(v, unit = '元', digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '数据源不提供';
  const abs = Math.abs(v);
  let out;
  if (abs >= 1e8) out = (v / 1e8).toFixed(digits) + ' 亿' + unit;
  else if (abs >= 1e4) out = (v / 1e4).toFixed(digits) + ' 万' + unit;
  else out = v.toFixed(digits) + ' ' + unit;
  return out;
}
export function fmtNum(v, digits = 2, suffix = '') {
  if (v === null || v === undefined || !Number.isFinite(v)) return '数据源不提供';
  return Number(v).toFixed(digits) + suffix;
}
export function fmtPct(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '数据源不提供';
  return Number(v).toFixed(digits) + '%';
}
export function decodeHostValue(value) {
  if (Array.isArray(value)) {
    if (value.length === 1 && value[0] && typeof value[0] === 'object' && typeof value[0].text === 'string') {
      let cur = value[0].text;
      for (let i = 0; i < 3 && typeof cur === 'string'; i += 1) {
        const t = cur.trim();
        if (!(t.startsWith('{') || t.startsWith('['))) break;
        try { cur = JSON.parse(cur); } catch { break; }
      }
      return cur;
    }
    return value;
  }
  if (value && typeof value === 'object' && typeof value.text === 'string' && Object.keys(value).every((k) => k === 'type' || k === 'text')) {
    let cur = value.text;
    for (let i = 0; i < 3 && typeof cur === 'string'; i += 1) {
      const t = cur.trim();
      if (!(t.startsWith('{') || t.startsWith('['))) break;
      try { cur = JSON.parse(cur); } catch { break; }
    }
    return cur;
  }
  return value;
}
export function extractJsonFromText(text) {
  if (typeof text !== 'string') return text;
  const cleaned = text.replace(/^\uFEFF/, '').trim();
  try { return JSON.parse(cleaned); } catch {}
  // 跳过日志前缀，截取第一个 { 到最后一个 }
  const a = cleaned.indexOf('{'), b = cleaned.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(cleaned.slice(a, b + 1)); } catch {}
  }
  throw new Error('无法从返回文本解析 JSON');
}
export function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active += 1;
    const { fn, resolve, reject } = queue.shift();
    Promise.resolve().then(fn).then(resolve, reject).finally(() => { active -= 1; next(); });
  };
  return function run(fn) {
    return new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
  };
}
export function nowIso(now = new Date()) { return now.toISOString(); }
export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
export function safeName(s) { return String(s).replace(/[^a-zA-Z0-9_\-]/g, '_'); }
export function isMissing(v) { return v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)); }
