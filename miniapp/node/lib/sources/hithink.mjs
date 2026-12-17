import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fetchJson, SourceError } from '../http.mjs';
import { sleep, num } from '../util.mjs';

const execFileAsync = promisify(execFile);
export const HITHINK_BASE = 'https://fuyao.aicubes.cn';
export const HITHINK_ENV_KEY = 'HITHINK_FINANCE_API_KEY';

const AUTH_CODES = new Set([2001, 2003, 2004]);
const RETRY_CODES = new Set([4001, 5001, 5002, 5003]);

let keyCache = { at: 0, key: null };

export function clearHithinkKeyCache() { keyCache = { at: 0, key: null }; }

// 读取顺序：进程环境变量 → Windows 用户级环境变量（注册表 HKCU\Environment，仅读取不写入）。
// Key 绝不写入日志、响应、缓存或客户端。
export async function resolveHithinkKey() {
  const env = process.env[HITHINK_ENV_KEY];
  if (env && String(env).trim()) return String(env).trim();
  if (keyCache.key && Date.now() - keyCache.at < 30000) return keyCache.key;
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('reg.exe', ['query', 'HKCU\\Environment', '/v', HITHINK_ENV_KEY], { timeout: 3500, windowsHide: true });
      const m = String(stdout || '').match(new RegExp(HITHINK_ENV_KEY + '\\s+REG_(?:SZ|EXPAND_SZ)\\s+([^\\r\\n]+)'));
      if (m && m[1] && m[1].trim()) {
        keyCache = { at: Date.now(), key: m[1].trim() };
        return keyCache.key;
      }
    } catch { /* 无用户级变量 */ }
  }
  keyCache = { at: Date.now(), key: null };
  return null;
}

export function toThsCode(code, exchange) {
  const c = String(code || '').replace(/^(sh|sz|bj)/i, '').trim();
  if (exchange) return c + '.' + String(exchange).toUpperCase();
  if (/^92/.test(c)) return c + '.BJ'; // 北交所新代码段 920xxx，不可按沪市 9 开头处理
  if (/^(6|9)/.test(c)) return c + '.SH';
  if (/^(0|2|3)/.test(c)) return c + '.SZ';
  if (/^(4|8)/.test(c)) return c + '.BJ';
  return c + '.SH';
}

export function epochToDate(ms) {
  const n = num(ms);
  if (n === null) return '';
  const d = new Date(n + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

export class HithinkError extends SourceError {
  constructor(message, { code = 'HITHINK_ERROR', httpCode = null, requestId = '', retryable = false } = {}) {
    super(message, { code, source: 'hithink', retryable });
    this.name = 'HithinkError';
    this.httpCode = httpCode;
    this.requestId = requestId;
  }
}

function describeCode(code, message) {
  switch (Number(code)) {
    case 2001: return '未认证：缺少 X-api-key';
    case 2003: return '无权限或 Key 无效（需在 fuyao.aicubes.cn/admin 获取并配置 HITHINK_FINANCE_API_KEY）';
    case 2004: return '当前凭据未获该接口授权';
    case 4001: return '触发限流（4001）';
    case 3001: return '标的不存在（3001）';
    case 3002: return '数据尚未准备（3002）';
    case 1001: return '缺少必填参数（1001）';
    case 1002: return '参数格式无效（1002）';
    case 1003: return '参数超出范围或批量上限（1003）';
    case 1004: return '参数冲突（1004）';
    default: return '同花顺服务返回错误 code=' + code + (message ? ' ' + message : '');
  }
}

export function createHithinkSource(opts = {}) {
  const base = opts.base || HITHINK_BASE;
  const fetchImpl = opts.fetchJsonImpl || fetchJson;
  const keyResolver = opts.resolveKey || resolveHithinkKey;
  const stats = { calls: 0, ok: 0, failed: 0, lastError: null, lastOkAt: null, splitRequests: 0, lastDurationMs: null };

  async function request(path, params = {}, { timeoutMs = 18000, source = 'hithink' } = {}) {
    const key = await keyResolver();
    if (!key) {
      throw new HithinkError('缺少 ' + HITHINK_ENV_KEY + '（未检测到进程或 Windows 用户级环境变量）', { code: 'HITHINK_NO_KEY', httpCode: 2003 });
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
    const url = base + path + (qs.toString() ? '?' + qs.toString() : '');
    const t0 = Date.now();
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      stats.calls += 1;
      try {
        const j = await fetchImpl(url, { source, timeoutMs, retries: 1, headers: { 'X-api-key': key, Referer: 'https://fuyao.aicubes.cn/' } });
        const code = Number(j?.code);
        if (code === 0) {
          stats.ok += 1; stats.lastOkAt = new Date().toISOString(); stats.lastDurationMs = Date.now() - t0;
          return j.data;
        }
        const requestId = j?.request_id || '';
        const desc = describeCode(code, j?.message);
        const retryable = RETRY_CODES.has(code);
        if (retryable && attempt < 2) { await sleep(600 * (attempt + 1)); continue; }
        throw new HithinkError(desc, { code: AUTH_CODES.has(code) ? 'HITHINK_AUTH' : (RETRY_CODES.has(code) ? 'HITHINK_RETRY_EXHAUSTED' : 'HITHINK_API_ERROR'), httpCode: code, requestId, retryable });
      } catch (e) {
        lastErr = e;
        if (e instanceof HithinkError) {
          stats.failed += 1; stats.lastError = { at: new Date().toISOString(), code: e.code, httpCode: e.httpCode, message: e.message.slice(0, 200) };
          throw e;
        }
        if (attempt < 2) { await sleep(600 * (attempt + 1)); continue; }
      }
    }
    const err = new HithinkError('同花顺网络请求失败：' + (lastErr?.message || 'timeout'), { code: 'HITHINK_NETWORK', retryable: true });
    stats.failed += 1; stats.lastError = { at: new Date().toISOString(), code: err.code, httpCode: null, message: err.message.slice(0, 200) };
    throw err;
  }

  function normalizeCodes(codes) {
    // 接受 ['600519'] 或 [{code,exchange}] 或 ['600519.SH']；去重保序
    const out = [];
    const seen = new Set();
    for (const c of codes || []) {
      let tc;
      if (c && typeof c === 'object') tc = c.thscode || toThsCode(c.code, c.exchange);
      else if (String(c).includes('.')) tc = String(c).toUpperCase();
      else tc = toThsCode(c);
      if (!seen.has(tc)) { seen.add(tc); out.push(tc); }
    }
    return out;
  }

  // 100 个代码上限：自动分批；若仍遇 1003 则二分继续拆分（自动拆分逻辑）。
  // 保留响应 data.timestamp（上游数据就绪时间，毫秒），供诊断/筛选标注数据时间。
  async function chunkedCall(path, codes, pickItems, maxChunk = 100, extraParams = {}) {
    const list = normalizeCodes(codes);
    const out = [];
    let chunks = 0, splits = 0;
    let timestamp = null;
    async function runChunk(chunk) {
      chunks += 1;
      try {
        const data = await request(path, { ...extraParams, thscodes: chunk.join(',') });
        const ts = num(data?.timestamp);
        if (ts !== null && (timestamp === null || ts > timestamp)) timestamp = ts;
        const items = pickItems ? pickItems(data) : (data?.item || []);
        out.push(...items);
      } catch (e) {
        if (e instanceof HithinkError && e.httpCode === 1003 && chunk.length > 1) {
          splits += 1;
          stats.splitRequests += 1;
          const mid = Math.ceil(chunk.length / 2);
          await runChunk(chunk.slice(0, mid));
          await runChunk(chunk.slice(mid));
        } else if (e instanceof HithinkError && e.httpCode === 1003 && chunk.length === 1) {
          // 单只仍被拒绝，跳过并记录，避免整批失败
          stats.lastError = { at: new Date().toISOString(), code: 'HITHINK_BATCH_SKIPPED', httpCode: 1003, message: '单只代码批次被拒: ' + chunk[0] };
        } else {
          throw e;
        }
      }
    }
    for (let i = 0; i < list.length; i += maxChunk) {
      await runChunk(list.slice(i, i + maxChunk));
    }
    return { items: out, requested: list.length, chunks, splits, timestamp };
  }

  return {
    stats,
    async hasKey() { return !!(await keyResolver()); },
    async ping() {
      const key = await keyResolver();
      if (!key) return { ok: false, status: 'missing_key', summary: '未配置 ' + HITHINK_ENV_KEY + '（同花顺官方 REST 需要 API Key）' };
      try {
        const data = await request('/api/a-share/prices/snapshot', { thscodes: '600519.SH' });
        const item = data?.item?.[0];
        if (!item) return { ok: false, status: 'empty', summary: '同花顺返回空记录' };
        return { ok: true, status: 'ok', summary: '同花顺官方金融数据 REST 可用（示例 600519.SH 最新价 ' + item.last_price + '）', sample: { thscode: item.thscode, last_price: item.last_price, timestamp: data.timestamp || null } };
      } catch (e) {
        return { ok: false, status: e.code === 'HITHINK_AUTH' ? 'unauthorized' : 'error', summary: e.message, error: { code: e.code, httpCode: e.httpCode ?? null, requestId: e.requestId || '' } };
      }
    },
    async valuations(codes) {
      const r = await chunkedCall('/api/a-share/valuations/snapshot', codes, (d) => d?.item || []);
      const map = new Map();
      for (const it of r.items) map.set(String(it.thscode).toUpperCase(), it);
      return { map, list: r.items, requested: r.requested, chunks: r.chunks, splits: r.splits, timestamp: r.timestamp };
    },
    async priceSnapshot(codes) {
      const r = await chunkedCall('/api/a-share/prices/snapshot', codes, (d) => d?.item || []);
      const map = new Map();
      for (const it of r.items) map.set(String(it.thscode).toUpperCase(), it);
      return { map, list: r.items, requested: r.requested, chunks: r.chunks, splits: r.splits, timestamp: r.timestamp };
    },
    async priceSnapshotPage(limit = 100, offset = 0) {
      const data = await request('/api/a-share/prices/snapshot', { limit, offset });
      return { total: num(data?.total) ?? 0, items: data?.item || [], timestamp: data?.timestamp ?? null };
    },
    async historical(thscode, startMs, endMs, adjust = 'none') {
      const tc = normalizeCodes([thscode])[0];
      const data = await request('/api/a-share/prices/historical', { thscode: tc, interval: '1d', start: startMs, end: endMs, adjust });
      return { items: (data?.item || []).map((r) => ({ date: epochToDate(r.date_ms), open: num(r.open_price), high: num(r.high_price), low: num(r.low_price), close: num(r.close_price), volume: num(r.volume), turnover: num(r.turnover) })), timestamp: data?.timestamp ?? null };
    },
    async statement(kind, thscode, period = 'quarterly', limit = 20) {
      const path = { income: '/api/a-share/financials/income-statements', balance: '/api/a-share/financials/balance-sheets', cashflow: '/api/a-share/financials/cash-flow-statements' }[kind];
      if (!path) throw new HithinkError('未知报表类型: ' + kind, { code: 'HITHINK_ARGS' });
      const tc = normalizeCodes([thscode])[0];
      const data = await request(path, { thscode: tc, period, limit });
      return { items: data?.item || [], timestamp: data?.timestamp ?? null };
    },
    // 批量报表（利润表/资产负债表/现金流量表）：单次最多 10 个代码，limit 按每个代码分别生效。
    async statementBatch(kind, codes, { period = 'quarterly', limit = 8 } = {}) {
      const path = {
        income: '/api/a-share/financials/income-statements-batch',
        balance: '/api/a-share/financials/balance-sheets-batch',
        cashflow: '/api/a-share/financials/cash-flow-statements-batch'
      }[kind];
      if (!path) throw new HithinkError('未知报表类型: ' + kind, { code: 'HITHINK_ARGS' });
      const r = await chunkedCall(path, codes, (d) => (d?.item || []).map((g) => ({
        thscode: String(g.thscode || '').toUpperCase(),
        timestamp: num(g.timestamp),
        rows: Array.isArray(g.item) ? g.item : []
      })), 10, { period, limit });
      const map = new Map();
      for (const g of r.items) map.set(g.thscode, g.rows);
      return { map, list: r.items, requested: r.requested, chunks: r.chunks, splits: r.splits };
    },
    async indicators(thscode, report) {
      const tc = normalizeCodes([thscode])[0];
      const data = await request('/api/a-share/financials/indicators', { thscode: tc, report });
      const flat = {};
      for (const ab of data?.abilities || []) {
        for (const ind of ab.indicators || []) flat[ind.index_id] = num(ind.value);
      }
      return { report: data?.report, thscode: data?.thscode, values: flat, raw: data };
    },
    async tickersSearch(q, limit = 5) {
      const data = await request('/api/meta/tickers/search', { q, limit });
      return data?.item || data?.items || [];
    },
    async tickersList(limit = 100, offset = 0, assetType = '') {
      const data = await request('/api/meta/tickers/list', { limit, offset, asset_type: assetType });
      return { total: num(data?.total) ?? 0, items: data?.item || data?.items || [], timestamp: data?.timestamp ?? null };
    }
  };
}
