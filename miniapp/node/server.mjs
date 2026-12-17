import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { APP, SOURCE_NOTES, SCREEN } from './lib/config.mjs';
import { createStore } from './lib/store.mjs';
import { createChannel } from './lib/channel.mjs';
import { createTdxSource } from './lib/sources/tdx.mjs';
import { createEastmoneySource } from './lib/sources/eastmoney.mjs';
import { createTencentSource } from './lib/sources/tencent.mjs';
import { createSinaSource } from './lib/sources/sina.mjs';
import { createHithinkSource, HITHINK_ENV_KEY } from './lib/sources/hithink.mjs';
import { fetchFxHkdCny } from './lib/sources/fx.mjs';
import { fetchJson } from './lib/http.mjs';
import { createDiagnoseService, DiagnoseError } from './lib/diagnose.mjs';
import { createScreenerService } from './lib/screener.mjs';
import { probeTdx, probeWind, probeTushare } from './lib/sources/probes.mjs';
import { addDays, fmtDate } from './lib/util.mjs';

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/charts.js': ['charts.js', 'text/javascript; charset=utf-8']
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('请求体不是有效 JSON')); }
    });
    req.on('error', reject);
  });
}

function summarizeLogs(logs) {
  const out = {};
  for (const l of logs || []) {
    const k = l.source || 'unknown';
    if (!out[k]) out[k] = { source: k, total: 0, ok: 0, fail: 0, last: null, lastOkAt: null, lastFailAt: null, lastError: null, avgDurationMs: null, _durSum: 0, _durN: 0 };
    const s = out[k];
    s.total += 1;
    if (l.ok) { s.ok += 1; s.lastOkAt = l.ts; } else { s.fail += 1; s.lastFailAt = l.ts; s.lastError = l.error || null; }
    if (typeof l.durationMs === 'number') { s._durSum += l.durationMs; s._durN += 1; }
    s.last = l;
  }
  for (const s of Object.values(out)) { s.avgDurationMs = s._durN ? Math.round(s._durSum / s._durN) : null; delete s._durSum; delete s._durN; }
  return out;
}

export async function start(context) {
  const dataDir = context.dataDir;
  const store = createStore(dataDir);
  await store.ensureBaseDirs();
  const channel = createChannel({ context, dataDir, store });
  const hithink = createHithinkSource();
  const sources = {
    tdx: createTdxSource(channel),
    eastmoney: createEastmoneySource(),
    tencent: createTencentSource(),
    sina: createSinaSource(),
    hithink
  };
  const diagnoseSvc = createDiagnoseService({ store, ...sources });
  const screener = createScreenerService({ store, diagnoseSvc, eastmoney: sources.eastmoney, tencent: sources.tencent, sina: sources.sina, hithink: sources.hithink });
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const probeRunning = new Map();

  async function runProbe(source) {
    const key = String(source || '').trim();
    const t0 = Date.now();
    if (probeRunning.has(key)) return probeRunning.get(key);
    const p = (async () => {
      let r;
      try {
        if (key === 'tdx') r = await probeTdx(channel, sources.tdx);
        else if (key === 'wind') r = await probeWind(channel);
        else if (key === 'tushare') r = await probeTushare(channel);
        else if (key === 'hithink') {
          const pong = await hithink.ping();
          r = { ok: !!pong.ok, source: 'hithink', status: pong.status, summary: pong.summary, durationMs: Date.now() - t0, error: pong.error || null, sample: pong.sample || null, keyConfigured: await hithink.hasKey() };
        } else if (key === 'eastmoney') {
          const v = await sources.eastmoney.valueLatest('600519');
          r = { ok: !!v, source: 'eastmoney', summary: v ? '东方财富 RPT_VALUEANALYSIS_DET 可用（600519 最新交易日 ' + fmtDate(v.TRADE_DATE) + '，PE_TTM ' + v.PE_TTM + '）' : '东方财富返回空', durationMs: Date.now() - t0 };
        } else if (key === 'eastmoney_history') {
          const today = fmtDate(new Date());
          const rows = await sources.eastmoney.valueHistory('600519', fmtDate(addDays(new Date(), -400)), today);
          r = { ok: rows.length > 0, source: 'eastmoney_history', summary: '东方财富 5 年日频估值接口可用（近 400 天返回 ' + rows.length + ' 行）', durationMs: Date.now() - t0 };
        } else if (key === 'eastmoney_perf') {
          const rows = await sources.eastmoney.performance('600519');
          r = { ok: rows.length > 0, source: 'eastmoney_perf', summary: '东方财富业绩报表可用（600519 返回 ' + rows.length + ' 期）', durationMs: Date.now() - t0 };
        } else if (key === 'eastmoney_hk_f10') {
          const rows = await sources.eastmoney.hkF10('00700');
          r = { ok: rows.length > 0, source: 'eastmoney_hk_f10', summary: '东方财富港股 F10 可用（00700 返回 ' + rows.length + ' 期）', durationMs: Date.now() - t0 };
        } else if (key === 'tencent_quote') {
          const q = await sources.tencent.quote('A', '600519');
          r = { ok: !!q, source: 'tencent_quote', summary: q ? '腾讯行情可用（600519 最新价 ' + q.price + '，PE ' + q.pe + '）' : '腾讯行情返回空', durationMs: Date.now() - t0 };
        } else if (key === 'tencent_kline') {
          const today = fmtDate(new Date());
          const rows = await sources.tencent.hkKline('00700', fmtDate(addDays(new Date(), -30)), today);
          r = { ok: rows.length > 0, source: 'tencent_kline', summary: '腾讯港股未复权日线可用（00700 近 30 天 ' + rows.length + ' 根）', durationMs: Date.now() - t0 };
        } else if (key === 'sina_hk_list') {
          const j = await fetchJson('https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHKStockData?page=1&num=2&sort=symbol&asc=1&node=qbgg_hk&_s_r_a=page', { source: 'sina_hk_list', headers: { Referer: 'https://finance.sina.com.cn/' }, timeoutMs: 12000, retries: 1 });
          const ok = Array.isArray(j) && j.length > 0;
          r = { ok, source: 'sina_hk_list', summary: ok ? '新浪港股股票池接口可用（示例 ' + j[0].symbol + ' ' + j[0].name + '）' : '新浪港股股票池返回空', durationMs: Date.now() - t0 };
        } else if (key === 'fx') {
          const today = fmtDate(new Date());
          const rows = await fetchFxHkdCny(fmtDate(addDays(new Date(), -10)), today);
          r = { ok: rows.length > 0, source: 'fx', summary: 'Frankfurter HKD/CNY 汇率可用（近 10 天 ' + rows.length + ' 条）', durationMs: Date.now() - t0 };
        } else if (key === 'fx_sina') {
          const rows = await sources.sina.fxHistory();
          r = { ok: rows.length > 0, source: 'fx_sina', summary: '新浪外汇 fx_shkdcny 备用可用（' + rows.length + ' 条）', durationMs: Date.now() - t0 };
        } else {
          r = { ok: false, source: key, summary: '未知数据源：' + key, durationMs: Date.now() - t0 };
        }
      } catch (e) {
        r = { ok: false, source: key, summary: '探测失败：' + (e?.message || String(e)).slice(0, 260), durationMs: Date.now() - t0, error: { code: e?.code || 'PROBE_FAILED', message: (e?.message || String(e)).slice(0, 240) } };
      }
      r.at = new Date().toISOString();
      try { await store.updateProbe(key, r); } catch { /* ignore */ }
      if (key !== 'tdx' && key !== 'wind' && key !== 'tushare') {
        await store.recordCall({ ts: r.at, source: key, action: 'probe', tool: key, ok: !!r.ok, channel: 'http', durationMs: r.durationMs || 0, bytes: 0, error: r.ok ? null : (r.error || { code: 'PROBE_FAILED', message: (r.summary || '').slice(0, 200) }) }).catch(() => {});
      }
      return r;
    })();
    probeRunning.set(key, p);
    try { return await p; } finally { probeRunning.delete(key); }
  }

  async function sourceStatusPayload() {
    const st = await store.loadStatus();
    const summary = summarizeLogs(st.logs || []);
    const cache = await store.cacheStats();
    let hithinkKey = false;
    try { hithinkKey = await hithink.hasKey(); } catch { hithinkKey = false; }
    const rows = [
      { id: 'hithink', name: '同花顺官方金融数据 REST', role: '主源 · A 股单票与筛选批量（行情/估值/财报/指标）', mode: 'Node HTTP · fuyao.aicubes.cn', configured: hithinkKey, configNote: hithinkKey ? '已检测到 ' + HITHINK_ENV_KEY : '未配置 ' + HITHINK_ENV_KEY + '（缺少 API Key，当前 A 股自动回退通达信+公开源）', keyNote: 'Key 仅在服务端读取，不写入日志/前端' },
      { id: 'tdx', name: '通达信 tdx-finance', role: '主源 · 港股三大报表 / A 股独有科目 / 名称检索', mode: 'context.connector 直连 → mcode-tools CLI 回退', configured: null },
      { id: 'eastmoney_value', name: '东方财富 A 股估值快照/历史', role: '公开源 · A 股估值与 5 年日频分位', mode: 'HTTP datacenter-web.eastmoney.com', configured: true },
      { id: 'eastmoney_perf', name: '东方财富 A 股业绩报表', role: '公开源 · A 股 ROE/增速批量补齐', mode: 'HTTP datacenter-web.eastmoney.com', configured: true },
      { id: 'eastmoney_hk_f10', name: '东方财富港股 F10', role: '公开源 · 港股 EPS_TTM/BPS/ROE/分红', mode: 'HTTP datacenter.eastmoney.com', configured: true },
      { id: 'tencent_quote', name: '腾讯行情', role: '公开源 · A/港股实时与批量行情、港股 PE/PB/市值/股息率', mode: 'HTTP qt.gtimg.cn', configured: true },
      { id: 'tencent_kline', name: '腾讯港股历史日线（未复权）', role: '公开源 · 港股 5 年估值分位价格序列', mode: 'HTTP web.ifzq.gtimg.cn', configured: true },
      { id: 'sina_hk_list', name: '新浪港股股票池', role: '公开源 · 港股全量列表（主板过滤）', mode: 'HTTP vip.stock.finance.sina.com.cn', configured: true },
      { id: 'fx', name: 'Frankfurter HKD/CNY', role: '公开源 · 港股人民币报表币种折算与分位', mode: 'HTTP api.frankfurter.app', configured: true },
      { id: 'fx_sina', name: '新浪外汇 fx_shkdcny', role: '公开源 · 汇率备用', mode: 'HTTP vip.stock.finance.sina.com.cn', configured: true },
      { id: 'wind', name: 'Wind Alice', role: '备选增强（积分不足时不阻塞）', mode: 'Connector wind-mcp', configured: true },
      { id: 'tushare', name: 'Tushare', role: '候选（目录可见，实测调用被 provider 拒绝，未启用）', mode: 'Connector tushare（未在 manifest 声明）', configured: null },
      { id: 'thsifind', name: '同花顺 iFinD 插件', role: '备选单票补字段（免费试用额度不可查；当前未接入批量/主链路）', mode: 'Connector thsifind（未在 manifest 声明）', configured: null }
    ].map((row) => {
      const ids = row.id === 'eastmoney_value' ? ['eastmoney_value', 'eastmoney_history'] : [row.id];
      let last = null;
      for (const id of ids) { const s = summary[id]; if (s && (!last || String(s.last?.ts) > String(last.last?.ts))) last = s; }
      const probeId = row.id === 'eastmoney_value' ? 'eastmoney' : row.id;
      return {
        ...row,
        note: SOURCE_NOTES[row.id] || '',
        lastCall: last ? { at: last.last?.ts || null, ok: last.last?.ok ?? null, durationMs: last.last?.durationMs ?? null, error: last.last?.error || null, okCount: last.ok, failCount: last.fail, avgDurationMs: last.avgDurationMs, lastOkAt: last.lastOkAt, lastFailAt: last.lastFailAt } : null,
        probe: st.probes?.[probeId] || (row.id === 'eastmoney_value' ? st.probes?.eastmoney : null) || null
      };
    });
    return {
      ok: true, generatedAt: new Date().toISOString(),
      channel: channel.status(),
      cache,
      rows,
      logs: (st.logs || []).slice(-40).reverse(),
      probes: st.probes || {},
      importedSnapshot: st.importedSnapshot ? { exportedAt: st.importedSnapshot.exportedAt || null, importedAt: st.importedSnapshot.importedAt || null, app: st.importedSnapshot.app || null, version: st.importedSnapshot.version || null, summary: st.importedSnapshot.summary || null, status: st.importedSnapshot.status || null } : null,
      notes: { thresholdNote: APP.thresholdNote, cacheNote: APP.cacheNote, hithinkKeyEnv: HITHINK_ENV_KEY }
    };
  }

  async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const p = url.pathname;
    if (method === 'GET' && p === '/api/health') {
      const [cache, latest] = await Promise.all([store.cacheStats(), store.latestJob()]);
      return sendJson(res, 200, {
        ok: true, app: { name: APP.name, version: APP.version, thresholdNote: APP.thresholdNote, disclaimer: APP.disclaimer, cacheNote: APP.cacheNote },
        channel: channel.status(), cache,
        latestJob: latest ? { id: latest.id, market: latest.market, status: latest.status, layer: latest.layer, updatedAt: latest.updatedAt } : null,
        screenDefaults: { l3TopN: SCREEN.l3TopN, l4Limit: SCREEN.l3TopN, l5TopN: SCREEN.l5TopN, minCapAYi: SCREEN.l1MarketCapMinA / 1e8, minCapHKYi: SCREEN.l1MarketCapMinHK / 1e8 }
      });
    }
    if (method === 'POST' && p === '/api/diagnose') {
      const body = await readBody(req);
      const input = String(body.input ?? '').trim();
      if (!input) return sendJson(res, 400, { ok: false, error: { code: 'EMPTY_INPUT', message: '请输入 A 股 6 位代码、港股 4–5 位代码或证券简称' } });
      if (input.length > 40) return sendJson(res, 400, { ok: false, error: { code: 'BAD_INPUT', message: '输入过长' } });
      try {
        const r = await diagnoseSvc.diagnose(input, { force: !!body.refresh, refresh: !!body.refresh });
        return sendJson(res, 200, { ok: true, result: r });
      } catch (e) {
        const status = e instanceof DiagnoseError ? 502 : 500;
        return sendJson(res, status, { ok: false, error: { code: e?.code || 'DIAGNOSE_FAILED', stage: e?.stage || null, message: e?.message || String(e) } });
      }
    }
    if (method === 'POST' && p === '/api/screen/start') {
      const body = await readBody(req);
      const market = String(body.market || 'A').toUpperCase();
      if (market !== 'A' && market !== 'HK') return sendJson(res, 400, { ok: false, error: { code: 'BAD_MARKET', message: 'market 必须为 A 或 HK' } });
      const job = await screener.startJob(market, body.params || {});
      return sendJson(res, 200, { ok: true, job });
    }
    if (method === 'POST' && p === '/api/screen/resume') {
      const body = await readBody(req);
      if (!body.id) return sendJson(res, 400, { ok: false, error: { code: 'MISSING_ID', message: '缺少任务 id' } });
      try { return sendJson(res, 200, { ok: true, ...(await screener.resumeJob(String(body.id))) }); }
      catch (e) { return sendJson(res, 404, { ok: false, error: { code: 'JOB_NOT_FOUND', message: e.message } }); }
    }
    if (method === 'POST' && p === '/api/screen/cancel') {
      const body = await readBody(req);
      if (!body.id) return sendJson(res, 400, { ok: false, error: { code: 'MISSING_ID', message: '缺少任务 id' } });
      try { return sendJson(res, 200, { ok: true, ...(await screener.cancelJob(String(body.id))) }); }
      catch (e) { return sendJson(res, 404, { ok: false, error: { code: 'JOB_NOT_FOUND', message: e.message } }); }
    }
    if (method === 'GET' && p === '/api/screen/status') {
      const id = url.searchParams.get('id');
      const job = await screener.getStatus(id || undefined);
      if (!job) return sendJson(res, 200, { ok: true, job: null });
      return sendJson(res, 200, { ok: true, job });
    }
    if (method === 'GET' && p === '/api/screen/result') {
      const id = url.searchParams.get('id');
      if (!id) return sendJson(res, 400, { ok: false, error: { code: 'MISSING_ID', message: '缺少任务 id' } });
      const result = await screener.getResult(id);
      if (!result) return sendJson(res, 404, { ok: false, error: { code: 'JOB_NOT_FOUND', message: '任务不存在' } });
      return sendJson(res, 200, { ok: true, job: result });
    }
    if (method === 'GET' && p === '/api/screen/jobs') {
      return sendJson(res, 200, { ok: true, jobs: await screener.listJobs() });
    }
    if (method === 'GET' && p === '/api/sources/status') {
      return sendJson(res, 200, await sourceStatusPayload());
    }
    if (method === 'POST' && p === '/api/sources/probe') {
      const body = await readBody(req);
      const r = await runProbe(body.source);
      return sendJson(res, 200, { ok: true, probe: r });
    }
    if (method === 'GET' && p === '/api/status/export') {
      const [st, jobs, cache, status] = await Promise.all([store.loadStatus(), screener.listJobs(), store.cacheStats(), sourceStatusPayload()]);
      const snapshot = {
        app: 'peter-lynch-invest', version: APP.version, exportedAt: new Date().toISOString(),
        summary: { logs: (st.logs || []).length, probes: Object.keys(st.probes || {}).length, jobs: jobs.length, diagnoseCacheCount: cache.diagnoseCacheCount },
        status: { ...status, logs: (st.logs || []).slice(-120).reverse() },
        jobs: jobs.slice(0, 20)
      };
      const body = JSON.stringify(snapshot, null, 2);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': 'attachment; filename="peter-lynch-source-status-' + fmtDate(new Date()) + '.json"' });
      return res.end(body);
    }
    if (method === 'POST' && p === '/api/status/import') {
      const body = await readBody(req, 4 * 1024 * 1024);
      const snap = body.snapshot || body;
      if (!snap || typeof snap !== 'object' || snap.app !== 'peter-lynch-invest') return sendJson(res, 400, { ok: false, error: { code: 'BAD_SNAPSHOT', message: '快照格式无效（缺少 app=peter-lynch-invest）' } });
      const imported = { ...snap, importedAt: new Date().toISOString() };
      await store.saveImportedSnapshot(imported);
      return sendJson(res, 200, { ok: true, importedAt: imported.importedAt, summary: imported.summary || null });
    }
    return sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '接口不存在：' + p } });
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://miniapp.local');
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      const entry = STATIC_FILES[url.pathname];
      if ((req.method === 'GET' || req.method === 'HEAD') && entry) {
        const data = await readFile(join(clientDir, entry[0]));
        res.writeHead(200, { 'content-type': entry[1], 'cache-control': 'no-store', 'content-length': data.length });
        res.end(req.method === 'HEAD' ? undefined : data);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (e) {
      try { sendJson(res, 500, { ok: false, error: { code: e?.code || 'INTERNAL_ERROR', message: e?.message || String(e) } }); } catch { /* ignore */ }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, () => { server.off('error', reject); resolve(); });
  });
  if (context.logger?.info) context.logger.info('miniapp.runtime.listening');
  let disposed = false;
  const dispose = () => new Promise((resolve, reject) => {
    if (disposed) return resolve();
    disposed = true;
    try { server.closeIdleConnections?.(); } catch { /* ignore */ }
    server.close((e) => (e ? reject(e) : resolve()));
  });
  if (context.signal) context.signal.addEventListener('abort', () => { void dispose().catch(() => {}); }, { once: true });

  return { dispose };
}

export default { start };
