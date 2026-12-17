import { fetchText, fetchJson, SourceError } from '../http.mjs';
import { num } from '../util.mjs';

export const TENCENT_PREFIX = { A: 'sh', HK: 'hk' };

export function quoteCode(market, code) {
  if (market === 'HK') return 'hk' + String(code).padStart(5, '0');
  if (String(code).startsWith('6')) return 'sh' + code;
  if (String(code).startsWith('0') || String(code).startsWith('3')) return 'sz' + code;
  return 'bj' + code;
}

export function parseTencentQuoteLine(line) {
  const m = line.match(/v_([a-z]{2}\d+)=["']([^"']*)["']/i);
  if (!m) return null;
  const key = m[1].toLowerCase();
  const parts = m[2].split('~');
  const isHK = key.startsWith('hk');
  const get = (i) => parts[i] ?? '';
  const n = (i) => num(parts[i]);
  const market = isHK ? 'HK' : 'A';
  const code = isHK ? key.slice(2).padStart(5, '0') : key.slice(2);
  return {
    key, market, code,
    name: get(1),
    price: n(3),
    prevClose: n(4),
    open: n(5),
    changePct: n(32),
    time: get(30),
    pe: isHK ? n(57) : n(39),
    pb: isHK ? n(58) : n(46),
    marketCapYi: n(45) || n(44),
    divYield: isHK ? n(47) : n(64),
    shares: isHK ? n(69) : n(72),
    currency: isHK ? (get(75) || 'HKD') : (get(82) || 'CNY'),
    raw: parts
  };
}

export function createTencentSource() {
  return {
    async quotes(items) {
      // items: [{market, code}]，每批最多 60 个
      const out = new Map();
      const chunks = [];
      for (let i = 0; i < items.length; i += 60) chunks.push(items.slice(i, i + 60));
      for (const chunk of chunks) {
        const keys = chunk.map((x) => quoteCode(x.market, x.code));
        const url = 'https://qt.gtimg.cn/q=' + keys.join(',');
        const { text } = await fetchText(url, { source: 'tencent_quote', encoding: 'gb18030', headers: { Referer: 'https://gu.qq.com/' }, timeoutMs: 15000, retries: 2 });
        for (const line of text.split(';')) {
          const q = parseTencentQuoteLine(line.trim());
          if (q && q.code) out.set(q.market + ':' + q.code, q);
        }
      }
      return out;
    },
    async quote(market, code) {
      const m = await this.quotes([{ market, code }]);
      return m.get(market + ':' + code) || null;
    },
    async hkKline(code5, startDate, endDate, count = 2000) {
      const key = 'hk' + String(code5).padStart(5, '0');
      const url = 'https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param=' + key + ',day,' + startDate + ',' + endDate + ',' + count;
      const j = await fetchJson(url, { source: 'tencent_kline', timeoutMs: 18000, retries: 2, headers: { Referer: 'https://gu.qq.com/' } });
      const arr = j?.data?.[key]?.day || [];
      if (!Array.isArray(arr) || !arr.length) throw new SourceError('腾讯港股日线返回为空', { code: 'KLINE_EMPTY', source: 'tencent_kline' });
      return arr.map((r) => ({ date: String(r[0]), open: num(r[1]), close: num(r[2]), high: num(r[3]), low: num(r[4]), volume: num(r[5]) })).filter((x) => x.date && x.close !== null);
    }
  };
}
