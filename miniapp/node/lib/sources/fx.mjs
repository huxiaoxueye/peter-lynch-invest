import { fetchJson, SourceError } from '../http.mjs';

export async function fetchFxHkdCny(startDate, endDate) {
  const url = 'https://api.frankfurter.app/' + startDate + '..' + endDate + '?from=HKD&to=CNY';
  const j = await fetchJson(url, { source: 'fx', timeoutMs: 18000, retries: 2 });
  const rates = j?.rates;
  if (!rates || typeof rates !== 'object') throw new SourceError('Frankfurter 汇率返回为空', { code: 'FX_EMPTY', source: 'fx' });
  const out = [];
  for (const [date, v] of Object.entries(rates)) {
    if (v && typeof v.CNY === 'number') out.push([date, v.CNY]);
  }
  out.sort((a, b) => a[0].localeCompare(b[0]));
  if (out.length < 100) throw new SourceError('汇率样本不足', { code: 'FX_SHORT', source: 'fx' });
  return out;
}

export function createFxSeries(rows) {
  const dates = rows.map((r) => r[0]);
  const values = rows.map((r) => r[1]);
  return {
    dates, values,
    length: rows.length,
    get(date) {
      // 二分查找 <= date 的最后一个有效汇率
      let lo = 0, hi = dates.length - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (dates[mid] <= date) { ans = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return ans >= 0 ? values[ans] : null;
    }
  };
}
