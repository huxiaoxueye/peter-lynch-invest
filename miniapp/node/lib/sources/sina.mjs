import { fetchText, fetchJson, SourceError } from '../http.mjs';
import { num, mean } from '../util.mjs';

export function createSinaSource() {
  return {
    async hkList(concurrency = 4) {
      const base = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHKStockData?page=';
      const headers = { Referer: 'https://finance.sina.com.cn/' };
      const maxPages = 55;
      const all = [];
      let page = 1;
      const first = await fetchJson(base + '1&num=60&sort=symbol&asc=1&node=qbgg_hk&_s_r_a=page', { source: 'sina_hk_list', headers, timeoutMs: 15000, retries: 2 });
      const firstArr = Array.isArray(first) ? first : [];
      if (!firstArr.length) throw new SourceError('新浪港股列表返回为空', { code: 'SINA_HK_EMPTY', source: 'sina_hk_list' });
      all.push(...firstArr);
      // 并发拉取后续页，遇空页停止（先按 47 页上限，若满页继续）
      let cursor = 2;
      let done = false;
      const worker = async () => {
        while (!done && cursor <= maxPages) {
          const p = cursor++;
          try {
            const j = await fetchJson(base + p + '&num=60&sort=symbol&asc=1&node=qbgg_hk&_s_r_a=page', { source: 'sina_hk_list', headers, timeoutMs: 15000, retries: 1 });
            const arr = Array.isArray(j) ? j : [];
            if (!arr.length) { done = true; return; }
            all.push(...arr);
          } catch (e) { /* 单页失败不阻塞，由后续去重/数量校验兜底 */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, 6) }, () => worker()));
      const map = new Map();
      for (const r of all) {
        if (!r || !r.symbol) continue;
        const code = String(r.symbol).padStart(5, '0');
        map.set(code, { code, name: r.name || ('HK' + code), raw: r });
      }
      if (map.size < 1000) throw new SourceError('新浪港股股票池数量异常（' + map.size + '）', { code: 'SINA_HK_SHORT', source: 'sina_hk_list' });
      return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
    },
    async fxHistory() {
      const url = 'https://vip.stock.finance.sina.com.cn/forex/api/jsonp.php/var%20_fx_shkdcny=/NewForexService.getDayKLine?symbol=fx_shkdcny';
      const { text } = await fetchText(url, { source: 'fx_sina', headers: { Referer: 'https://finance.sina.com.cn/' }, timeoutMs: 15000, retries: 1 });
      const m = text.match(/\((".*")\)/s);
      if (!m) throw new SourceError('新浪汇率返回解析失败', { code: 'FX_PARSE', source: 'fx_sina' });
      let payload;
      try { payload = JSON.parse(m[1]); } catch { payload = m[1].slice(1, -1); }
      const out = [];
      for (const rec of String(payload).split('|')) {
        const f = rec.split(',');
        if (f.length < 5) continue;
        const date = f[0];
        const close = num(f[4]);
        if (/^\d{4}-\d{2}-\d{2}$/.test(date) && close !== null) out.push([date, close]);
      }
      out.sort((a, b) => a[0].localeCompare(b[0]));
      return out;
    }
  };
}
