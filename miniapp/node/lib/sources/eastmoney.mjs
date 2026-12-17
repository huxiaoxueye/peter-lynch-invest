import { fetchJson, SourceError } from '../http.mjs';
import { fmtDate, num } from '../util.mjs';

const WEB_BASE = 'https://datacenter-web.eastmoney.com/api/data/v1/get';
const HK_BASE = 'https://datacenter.eastmoney.com/securities/api/data/v1/get';

async function emQuery(fetcher, base, { reportName, columns = 'ALL', filter = '', pageNumber = 1, pageSize = 100, sortColumns = '', sortTypes = '' }, source = 'eastmoney') {
  const params = ['reportName=' + encodeURIComponent(reportName), 'columns=' + encodeURIComponent(columns), 'pageNumber=' + pageNumber, 'pageSize=' + pageSize];
  if (filter) params.push('filter=' + encodeURIComponent(filter));
  if (sortColumns) params.push('sortColumns=' + encodeURIComponent(sortColumns) + '&sortTypes=' + encodeURIComponent(sortTypes || '1'));
  const url = base + '?' + params.join('&');
  const j = await fetcher(url, { source, timeoutMs: 18000, retries: 2, headers: { Referer: 'https://data.eastmoney.com/' } });
  if (!j) return { rows: [], pages: 0, count: 0, success: false, message: 'empty' };
  if (j.success === false && j.code !== 0) {
    return { rows: [], pages: 0, count: 0, success: false, message: j.message || 'eastmoney error', code: j.code };
  }
  const r = j.result || {};
  return { rows: r.data || [], pages: num(r.pages) || 0, count: num(r.count) || 0, success: true };
}

// 拉取全部分页；若接口把单页硬截断为 100 行（pageSize 请求 >100 但仅返回 100 且 count/pages 表明还有更多），
// 自动改用 100 行/页逐页拆分请求，确保不丢行。返回 splitRequests 记录自动拆分次数。
async function fetchPagesSmart(fetcher, base, opts, source, { maxPages = 100 } = {}) {
  const requestedSize = opts.pageSize || 100;
  const first = await emQuery(fetcher, base, { ...opts, pageNumber: 1 }, source);
  if (!first.rows.length) return { ...first, splitRequests: 0, capped100: false, truncated: false };
  const count = first.count || 0;
  const pages = first.pages || 0;
  const capped100 = first.rows.length === 100 && requestedSize > 100 && (count > 100 || pages > 1);
  if (capped100) {
    const per = 100;
    const totalPages = count ? Math.ceil(count / per) : Math.max(pages, 1);
    const rows = [...first.rows];
    let splitRequests = 0;
    for (let p = 2; p <= totalPages && p <= maxPages; p += 1) {
      const r = await emQuery(fetcher, base, { ...opts, pageSize: per, pageNumber: p }, source);
      splitRequests += 1;
      if (!r.rows.length) break;
      rows.push(...r.rows);
      if (r.rows.length < per && count && rows.length >= count) break;
    }
    return { rows, pages: totalPages, count: count || rows.length, success: true, splitRequests, capped100: true, truncated: count ? rows.length < count : false };
  }
  const rows = [...first.rows];
  const totalPages = pages || Math.ceil((count || rows.length) / requestedSize);
  for (let p = 2; p <= totalPages && p <= maxPages; p += 1) {
    const r = await emQuery(fetcher, base, { ...opts, pageNumber: p }, source);
    if (!r.rows.length) break;
    rows.push(...r.rows);
  }
  return { rows, pages: totalPages, count: count || rows.length, success: true, splitRequests: 0, capped100: false, truncated: count ? rows.length < count : false };
}

export function createEastmoneySource(opts = {}) {
  const fetcher = opts.fetchJsonImpl || fetchJson;

  return {
    async valueLatest(code) {
      const r = await emQuery(fetcher, WEB_BASE, {
        reportName: 'RPT_VALUEANALYSIS_DET', filter: '(SECURITY_CODE="' + code + '")',
        pageNumber: 1, pageSize: 1, sortColumns: 'TRADE_DATE', sortTypes: -1
      }, 'eastmoney_value');
      return r.rows[0] || null;
    },
    async valueHistory(code, startDate, endDate) {
      let filter = '(SECURITY_CODE="' + code + '")';
      if (startDate) filter += '(TRADE_DATE>=\'' + startDate + '\')';
      if (endDate) filter += '(TRADE_DATE<=\'' + endDate + '\')';
      const r = await fetchPagesSmart(fetcher, WEB_BASE, {
        reportName: 'RPT_VALUEANALYSIS_DET', filter, pageSize: 1000, sortColumns: 'TRADE_DATE', sortTypes: 1
      }, 'eastmoney_history');
      return r.rows;
    },
    async valueByDate(dateStr, pageNumber = 1, pageSize = 1000) {
      return emQuery(fetcher, WEB_BASE, {
        reportName: 'RPT_VALUEANALYSIS_DET', filter: "(TRADE_DATE='" + dateStr + "')",
        pageNumber, pageSize, sortColumns: 'SECURITY_CODE', sortTypes: 1
      }, 'eastmoney_value');
    },
    async valueAllForLatestTradeDate(now = new Date()) {
      for (let back = 0; back <= 12; back += 1) {
        const d = new Date(now.getTime() - back * 86400000);
        const ds = fmtDate(d);
        const probe = await emQuery(fetcher, WEB_BASE, {
          reportName: 'RPT_VALUEANALYSIS_DET', filter: "(TRADE_DATE='" + ds + "')",
          pageNumber: 1, pageSize: 1, sortColumns: 'SECURITY_CODE', sortTypes: 1
        }, 'eastmoney_value');
        if (probe.rows.length) {
          const r = await fetchPagesSmart(fetcher, WEB_BASE, {
            reportName: 'RPT_VALUEANALYSIS_DET', filter: "(TRADE_DATE='" + ds + "')",
            pageSize: 1000, sortColumns: 'SECURITY_CODE', sortTypes: 1
          }, 'eastmoney_value', { maxPages: 80 });
          return { tradeDate: ds, rows: r.rows, count: r.rows.length, pages: r.pages, splitRequests: r.splitRequests, capped100: r.capped100, truncated: r.truncated };
        }
      }
      throw new SourceError('近 12 天未获取到 A 股估值快照（可能非交易日或接口不可用）', { code: 'EM_EMPTY', source: 'eastmoney' });
    },
    async performance(code) {
      const r = await fetchPagesSmart(fetcher, WEB_BASE, {
        reportName: 'RPT_LICO_FN_CPD', filter: '(SECURITY_CODE="' + code + '")',
        pageSize: 200, sortColumns: 'REPORTDATE', sortTypes: -1
      }, 'eastmoney_perf');
      return r.rows;
    },
    async performanceAllForLatestReport(now = new Date()) {
      const candidates = [];
      const y = now.getFullYear(), m = now.getMonth() + 1;
      const push = (yy, mm, dd) => { const d = new Date(yy, mm - 1, dd); if (d <= now) candidates.push(fmtDate(d)); };
      push(y, 9, 30); push(y, 6, 30); push(y, 3, 31); push(y - 1, 12, 31);
      push(y - 1, 9, 30); push(y - 1, 6, 30); push(y - 1, 3, 31); push(y - 2, 12, 31);
      candidates.sort((a, b) => b.localeCompare(a));
      for (const ds of candidates) {
        const probe = await emQuery(fetcher, WEB_BASE, {
          reportName: 'RPT_LICO_FN_CPD', filter: "(REPORTDATE='" + ds + "')",
          pageNumber: 1, pageSize: 1, sortColumns: 'SECURITY_CODE', sortTypes: 1
        }, 'eastmoney_perf');
        if (probe.rows.length > 0) {
          const r = await fetchPagesSmart(fetcher, WEB_BASE, {
            reportName: 'RPT_LICO_FN_CPD', filter: "(REPORTDATE='" + ds + "')",
            pageSize: 1000, sortColumns: 'SECURITY_CODE', sortTypes: 1
          }, 'eastmoney_perf', { maxPages: 80 });
          if (r.rows.length > 100 || probe.count > 100) {
            return { reportDate: ds, rows: r.rows, count: r.rows.length, splitRequests: r.splitRequests, capped100: r.capped100, truncated: r.truncated };
          }
        }
      }
      throw new SourceError('未获取到最新 A 股业绩报表', { code: 'EM_PERF_EMPTY', source: 'eastmoney_perf' });
    },
    async hkF10(code5) {
      const secucode = code5 + '.HK';
      const r = await fetchPagesSmart(fetcher, HK_BASE, {
        reportName: 'RPT_HKF10_FN_MAININDICATOR', filter: '(SECUCODE="' + secucode + '")',
        pageSize: 500, sortColumns: 'REPORT_DATE', sortTypes: -1
      }, 'eastmoney_hk_f10', { maxPages: 10 });
      return r.rows;
    }
  };
}
