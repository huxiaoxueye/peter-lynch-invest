import { SCREEN, TTL, ST_RE } from './config.mjs';
import { num, round, fmtDate, pctChange } from './util.mjs';
import { toThsCode, epochToDate } from './sources/hithink.mjs';

const LAYER_DEFS = [
  { key: 'L0', name: '股票池' },
  { key: 'L1', name: '硬过滤' },
  { key: 'L2', name: '财务补齐' },
  { key: 'L3', name: '粗评排序' },
  { key: 'L4', name: '深度诊断' },
  { key: 'L5', name: '输出 Top' }
];
const LAYER_RANGE = { L0: [3, 25], L1: [27, 30], L2: [32, 55], L3: [56, 60], L4: [62, 95], L5: [96, 100] };

function nowIso() { return new Date().toISOString(); }
function pct(a, b) { return b > 0 ? Math.max(0, Math.min(100, (a / b) * 100)) : 0; }
function numParam(v, def, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}
function marketCapYi(cap, market) { return cap === null ? null : round(cap / (market === 'HK' ? 1e8 : 1e8), 2); }

// 同花顺快照时间戳（Asia/Shanghai 毫秒）交付日期工具：上年同期日期 yyyy-mm-dd → (yyyy-1)-mm-dd
function shiftYearDate(d) {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? (Number(m[1]) - 1) + '-' + m[2] + '-' + m[3] : null;
}

// 由同花顺批量利润表（季度累计口径）派生 L2 粗筛字段：
// 营收同比 / 归母净利同比取最近一期与上年同期（同为年初至今累计值），毛利率 =（营业收入-营业成本）/营业收入。
export function deriveL2FromThsIncome(rows) {
  const list = (rows || []).slice().sort((a, b) => (num(b?.period_end_ms) ?? 0) - (num(a?.period_end_ms) ?? 0));
  const latest = list[0];
  if (!latest) return null;
  const latestDate = num(latest.period_end_ms) !== null ? epochToDate(latest.period_end_ms) : null;
  const byDate = new Map();
  for (const r of list) { const d = epochToDate(r.period_end_ms); if (d) byDate.set(d, r); }
  const fp = String(latest.fiscal_period || '').toUpperCase();
  const fy = num(latest.fiscal_year);
  const prev = (latestDate ? byDate.get(shiftYearDate(latestDate)) : null)
    || list.find((r) => r !== latest && String(r.fiscal_period || '').toUpperCase() === fp && fy !== null && num(r.fiscal_year) === fy - 1)
    || null;
  const gRevRaw = prev ? pctChange(num(latest.operating_income), num(prev.operating_income)) : null;
  const gNpRaw = prev ? pctChange(num(latest.parent_holder_net_profit), num(prev.parent_holder_net_profit)) : null;
  const oi = num(latest.operating_income), oc = num(latest.operating_costs);
  const gm = oi !== null && oi > 0 && oc !== null ? round(((oi - oc) / oi) * 100, 2) : null;
  return {
    reportDate: latestDate,
    prevFound: !!prev,
    gRev: gRevRaw === null ? null : round(gRevRaw, 2),
    gNp: gNpRaw === null ? null : round(gNpRaw, 2),
    grossMargin: gm
  };
}

export function normalizeScreenParams(market, input = {}) {
  const defMin = market === 'HK' ? SCREEN.l1MarketCapMinHK / 1e8 : SCREEN.l1MarketCapMinA / 1e8;
  const minMarketCapYi = Number.isFinite(Number(input.minMarketCapYi)) ? Math.max(0, Number(input.minMarketCapYi)) : defMin;
  const l3TopN = numParam(input.l3TopN, SCREEN.l3TopN, 5, 200);
  const l4Limit = numParam(input.l4Limit, Math.min(SCREEN.l3TopN, l3TopN), 0, 100);
  const l5TopN = numParam(input.l5TopN, SCREEN.l5TopN, 1, 100);
  return {
    minMarketCapYi,
    l3TopN,
    l4Limit: Math.min(l4Limit, l3TopN),
    l5TopN: Math.min(l5TopN, Math.max(1, l4Limit || l5TopN)),
    forceRefreshL0L3: !!input.forceRefreshL0L3,
    forceDiagnose: !!input.forceDiagnose
  };
}

function baseJob(market, params) {
  const ts = nowIso();
  return {
    id: market + '-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 46656).toString(36).padStart(3, '0'),
    market, status: 'queued', layer: 'L0',
    params, progress: { percent: 0, label: '排队中', current: 0, total: 0, remaining: 0 },
    layers: LAYER_DEFS.map((l) => ({ key: l.key, name: l.name, status: 'pending', startedAt: null, finishedAt: null, durationMs: null, input: null, output: null, note: '', progress: { current: 0, total: 0 } })),
    funnel: {}, l0l3: null, l4: null, l5: null, result: null, notes: [], error: null,
    startedAt: ts, updatedAt: ts, finishedAt: null
  };
}

function getLayer(job, key) { return job.layers.find((l) => l.key === key); }

function progress(job, layerKey, current, total, label) {
  const [lo, hi] = LAYER_RANGE[layerKey];
  const frac = total > 0 ? Math.min(1, current / total) : 0;
  job.layer = layerKey;
  job.progress = {
    percent: Math.round(lo + (hi - lo) * frac),
    label: label || (layerKey + ' 进行中'),
    current, total, remaining: Math.max(0, total - current)
  };
  const l = getLayer(job, layerKey);
  if (l) l.progress = { current, total };
}

function startLayer(job, key) {
  const l = getLayer(job, key);
  if (l) { l.status = 'running'; l.startedAt = nowIso(); }
  job.layer = key;
}
function finishLayer(job, key, { input, output, note } = {}) {
  const l = getLayer(job, key);
  if (!l) return;
  l.status = 'done'; l.finishedAt = nowIso();
  l.durationMs = l.startedAt ? (new Date(l.finishedAt).getTime() - new Date(l.startedAt).getTime()) : null;
  if (input !== undefined) l.input = input;
  if (output !== undefined) l.output = output;
  if (note !== undefined) l.note = note;
}

// ---------------- 粗筛评分（仅用于 L3 排序，不作为结论） ----------------
const COMPONENTS = {
  pe: { weight: 20, bands: [[10, 1], [15, 0.8], [20, 0.6], [30, 0.35], [50, 0.15]] },
  pb: { weight: 12, bands: [[1, 1], [2, 0.75], [3, 0.5], [5, 0.25]] },
  gNp: { weight: 18, bands: [[30, 1], [15, 0.75], [0, 0.5], [-15, 0.25]] },
  roe: { weight: 15, bands: [[18, 1], [12, 0.75], [8, 0.45], [3, 0.2]] },
  divYield: { weight: 15, bands: [[5, 1], [3.5, 0.8], [2.5, 0.6], [1.5, 0.35], [0.01, 0.1]] },
  grossMargin: { weight: 10, bands: [[50, 1], [35, 0.75], [20, 0.5], [10, 0.25]] }
};
function bandScore(v, bands, dir = 'high') {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  if (dir === 'low') {
    for (const [threshold, score] of bands) if (v <= threshold) return score;
    return 0;
  }
  for (const [threshold, score] of bands) if (v >= threshold) return score;
  return 0;
}
export function coarseScore(c) {
  const comp = { pe: c.pe, pb: c.pb, gNp: c.gNp, roe: c.roe, divYield: c.divYield, grossMargin: c.grossMargin };
  let sumW = 0, sum = 0;
  const missing = [];
  for (const [k, def] of Object.entries(COMPONENTS)) {
    const s = bandScore(comp[k], def.bands, (k === 'pe' || k === 'pb') ? 'low' : 'high');
    if (s === null) { missing.push(k); continue; }
    sumW += def.weight; sum += def.weight * s;
  }
  const score = sumW > 0 ? round((sum / sumW) * 100, 1) : null;
  return { coarseScore: score, coarsePartial: missing.length > 0, coarseMissing: missing, coarseNote: '粗筛分数，CAGR 待深度诊断确认' };
}

export function createScreenerService({ store, diagnoseSvc, eastmoney, tencent, sina, hithink = null, nowFn = () => new Date() }) {
  const active = new Map(); // id -> { cancelRequested, promise }

  function publicStatus(job) {
    return {
      id: job.id, market: job.market, status: job.status, layer: job.layer, params: job.params,
      progress: job.progress, layers: job.layers, funnel: job.funnel,
      l4: job.l4 ? { done: job.l4.done, total: job.l4.total } : null,
      notes: job.notes, error: job.error,
      startedAt: job.startedAt, updatedAt: job.updatedAt, finishedAt: job.finishedAt
    };
  }

  async function persist(job) {
    job.updatedAt = nowIso();
    await store.saveJob(job);
  }

  async function findFreshL0L3(market, params) {
    try {
      const jobs = await store.listJobs();
      const ttl = TTL.screenL0L3Ms;
      for (const meta of jobs) {
        if (meta.market !== market) continue;
        const j = await store.getJob(meta.id);
        if (!j || !j.l0l3 || !j.l0l3.at) continue;
        if (Date.now() - new Date(j.l0l3.at).getTime() > ttl) continue;
        if (j.params?.minMarketCapYi !== params.minMarketCapYi) continue;
        return j;
      }
    } catch { /* ignore */ }
    return null;
  }

  // ---------------- L0 ----------------
  function mapAValueRow(r) {
    const code = String(r.SECURITY_CODE || '').padStart(6, '0');
    const exchange = /^6/.test(code) ? 'SH' : (/^[03]/.test(code) ? 'SZ' : 'BJ');
    const cap = num(r.TOTAL_MARKET_CAP);
    return {
      market: 'A', code, exchange, displayCode: code + '.' + exchange,
      name: String(r.SECURITY_NAME_ABBR || code), industry: r.BOARD_NAME || null,
      price: num(r.CLOSE_PRICE), marketCap: cap, marketCapYi: marketCapYi(cap, 'A'),
      pe: num(r.PE_TTM), pb: num(r.PB_MRQ), ps: num(r.PS_TTM), pcf: num(r.PCF_OCF_TTM),
      peg: num(r.PEG_CAR), divYield: null, roe: null, gNp: null, gRev: null, grossMargin: null, bps: null
    };
  }

  // A 股 L0：同花顺官方 REST 为主（证券列表名称 + 全市场行情快照分页 + 估值快照每批≤100），
  // 东方财富仅补充同花顺公开 REST 不提供的总市值/行业（并作为同花顺部分失败时的逐字段回退）。
  async function runL0AThs(job) {
    const t0 = Date.now();
    const em = await eastmoney.valueAllForLatestTradeDate(nowFn());
    const emRows = em.rows.map(mapAValueRow).filter((x) => x.code && /^[0-9]{6}$/.test(x.code));
    const codes = emRows.map((x) => x.code);
    const stat = { tickers: 0, pricePages: 0, priceItems: 0, valChunks: 0, valRequests: 0, valSplits: 0, nameMatched: 0, priceMatched: 0, valMatched: 0, timestamp: null, errors: [] };
    const nameByCode = new Map();
    const priceByCode = new Map();
    const valByCode = new Map();
    let persistQueue = Promise.resolve();
    const queuePersist = () => { persistQueue = persistQueue.then(() => persist(job)).catch(() => {}); return persistQueue; };

    // 1) 同花顺 A 股代码表与名称（1 次请求）
    try {
      const tick = await hithink.tickersList(10000, 0, 'a-share');
      stat.tickers = 1;
      for (const t of tick.items || []) {
        const c = String(t.ticker || String(t.thscode || '').split('.')[0]).padStart(6, '0');
        if (/^[0-9]{6}$/.test(c)) nameByCode.set(c, t.name || '');
      }
    } catch (e) { stat.errors.push('代码表：' + (e.message || e).slice(0, 140)); }

    // 2) 同花顺全市场行情快照（limit/offset 分页）
    try {
      const pageLimit = SCREEN.thsPricePageSize || 100;
      let offset = 0, total = 0, guard = 0;
      while (guard < 400) {
        guard += 1;
        const page = await hithink.priceSnapshotPage(pageLimit, offset);
        stat.pricePages += 1;
        const ts = num(page.timestamp);
        if (ts !== null && (stat.timestamp === null || ts > stat.timestamp)) stat.timestamp = ts;
        if (num(page.total) !== null) total = num(page.total);
        const items = page.items || [];
        for (const it of items) {
          const c = String(it.ticker || String(it.thscode || '').split('.')[0]).padStart(6, '0');
          if (/^[0-9]{6}$/.test(c)) priceByCode.set(c, it);
        }
        stat.priceItems += items.length;
        offset += items.length;
        const shownTotal = total || offset;
        progress(job, 'L0', Math.min(offset, shownTotal), Math.max(shownTotal, 1), 'L0 同花顺全市场行情快照 ' + offset + '/' + shownTotal);
        if (guard % 10 === 0) await queuePersist();
        if (!items.length) break;
        if (total && offset >= total) break;
        if (!total && items.length < pageLimit) break;
      }
    } catch (e) { stat.errors.push('行情快照：' + (e.message || e).slice(0, 140)); }

    // 3) 同花顺估值快照（每批 ≤ 100 只，并发 ≤ 2，按批合并）
    let valAbort = false;
    try {
      const chunkSize = SCREEN.thsValChunk || 100;
      const chunks = [];
      for (let i = 0; i < codes.length; i += chunkSize) chunks.push(codes.slice(i, i + chunkSize));
      let done = 0;
      const conc = Math.max(1, Math.min(SCREEN.thsBatchConcurrency || 2, 2));
      const worker = async (wi) => {
        for (let ci = wi; ci < chunks.length && !valAbort; ci += conc) {
          try {
            const r = await hithink.valuations(chunks[ci]);
            stat.valChunks += 1; stat.valRequests += r.chunks || 1; stat.valSplits += r.splits || 0;
            const ts = num(r.timestamp);
            if (ts !== null && (stat.timestamp === null || ts > stat.timestamp)) stat.timestamp = ts;
            for (const [k, v] of r.map) valByCode.set(String(k).split('.')[0], v);
          } catch (e) {
            if (e && (e.code === 'HITHINK_AUTH' || e.code === 'HITHINK_NO_KEY')) valAbort = true;
            if (stat.errors.length < 6) stat.errors.push('估值快照：' + (e.message || e).slice(0, 140));
          } finally {
            done += 1;
            progress(job, 'L0', done, chunks.length, 'L0 同花顺估值快照批次 ' + done + '/' + chunks.length);
            if (done % 8 === 0) await queuePersist();
          }
          if (valAbort) break;
        }
      };
      await Promise.all(Array.from({ length: conc }, (_, i) => worker(i)));
      await persistQueue;
    } catch (e) { stat.errors.push('估值快照：' + (e.message || e).slice(0, 140)); }

    for (const c of codes) {
      if (nameByCode.get(c)) stat.nameMatched += 1;
      if (priceByCode.has(c)) stat.priceMatched += 1;
      if (valByCode.has(c)) stat.valMatched += 1;
    }
    let thsPriceUsed = 0, thsValUsed = 0;
    const pool = emRows.map((row) => {
      const v = valByCode.get(row.code);
      const ps = priceByCode.get(row.code);
      const out = { ...row };
      const nm = nameByCode.get(row.code);
      if (nm) out.name = nm;
      const p = num(ps?.last_price);
      if (p !== null) { out.price = p; thsPriceUsed += 1; }
      if (v) {
        thsValUsed += 1;
        const pe = num(v.pe_ttm), pb = num(v.pb_mrq), psTtm = num(v.ps_ttm), pcf = num(v.pcf_ttm);
        if (pe !== null) out.pe = pe;
        if (pb !== null) out.pb = pb;
        if (psTtm !== null) out.ps = psTtm;
        if (pcf !== null) out.pcf = pcf;
      }
      out.dataSource = v ? 'hithink' : 'eastmoney(fallback)';
      return out;
    });
    const thsActive = stat.valMatched > 0 || stat.priceMatched > 0;
    const tradeDate = stat.timestamp !== null ? epochToDate(stat.timestamp) : em.tradeDate;
    job.funnel.L0 = {
      count: pool.length, tradeDate, pages: em.pages || 0,
      splitRequests: em.splitRequests || 0, capped100: !!em.capped100, truncated: !!em.truncated,
      source: thsActive ? 'hithink+eastmoney(总市值/行业)' : 'eastmoney',
      ths: { tickersCalls: stat.tickers, pricePages: stat.pricePages, priceItems: stat.priceItems, valBatches: stat.valChunks, valRequests: stat.valRequests, valSplits: stat.valSplits, nameMatched: stat.nameMatched, priceMatched: stat.priceMatched, valMatched: stat.valMatched, usedPrice: thsPriceUsed, usedValuation: thsValUsed, timestamp: stat.timestamp, errors: stat.errors.slice(0, 4) },
      note: thsActive
        ? 'A 股主源：同花顺官方金融数据 REST（证券列表 ' + stat.tickers + ' 次 / 全市场行情快照 ' + stat.pricePages + ' 页 / 估值快照 ' + stat.valChunks + ' 批；匹配行情 ' + stat.priceMatched + '/' + pool.length + '、估值 ' + stat.valMatched + '/' + pool.length + '）；总市值与行业取东方财富（同花顺公开 REST 不提供总股本/总市值/行业）' + (stat.errors.length ? '；部分回退：' + stat.errors.join('；') : '')
        : '同花顺未返回数据，回退东方财富 RPT_VALUEANALYSIS_DET 最新交易日全市场估值快照；分页拉取并校验 100 行截断（命中时自动拆分为 100 行/页）'
    };
    finishLayer(job, 'L0', { input: null, output: pool.length, note: 'tradeDate=' + tradeDate + '，同花顺行情匹配 ' + stat.priceMatched + ' / 估值匹配 ' + stat.valMatched + (stat.errors.length ? '，回退：' + stat.errors[0] : '') });
    progress(job, 'L0', 1, 1, 'L0 股票池完成：' + pool.length + ' 只（同花顺主源）');
    try {
      await store.recordCall({ ts: new Date().toISOString(), source: 'hithink', action: 'screen_l0_batch', tool: 'hithink', ok: thsActive, channel: 'http', durationMs: Date.now() - t0, bytes: 0, error: thsActive ? null : { code: 'HITHINK_SCREEN_FALLBACK', message: (stat.errors[0] || '同花顺未返回数据').slice(0, 200) } });
    } catch { /* ignore */ }
    return pool;
  }

  async function runL0(job) {
    startLayer(job, 'L0');
    if (job.market === 'A') {
      let hasKey = false;
      if (hithink) { try { hasKey = await hithink.hasKey(); } catch { hasKey = false; } }
      if (hasKey) return runL0AThs(job);
      const d = await eastmoney.valueAllForLatestTradeDate(nowFn());
      const pool = d.rows.map(mapAValueRow).filter((x) => x.code && /^[0-9]{6}$/.test(x.code));
      job.funnel.L0 = {
        count: pool.length, tradeDate: d.tradeDate, pages: d.pages || 0,
        splitRequests: d.splitRequests || 0, capped100: !!d.capped100, truncated: !!d.truncated,
        source: 'eastmoney',
        note: '同花顺 Key 未配置，回退东方财富 RPT_VALUEANALYSIS_DET 最新交易日全市场估值快照；分页拉取并校验 100 行截断（命中时自动拆分为 100 行/页）。'
      };
      finishLayer(job, 'L0', { input: null, output: pool.length, note: '东方财富回退：tradeDate=' + d.tradeDate + '，截断自动拆分 ' + (d.splitRequests || 0) + ' 次' });
      progress(job, 'L0', 1, 1, 'L0 股票池完成：' + pool.length + ' 只');
      return pool;
    }
    // 港股：新浪列表（主板过滤）+ 腾讯批量行情
    progress(job, 'L0', 0, 1, 'L0 获取港股股票池（新浪）');
    const list = await sina.hkList();
    const main = list.filter((x) => /^0[0-7][0-9]{3}$/.test(x.code));
    job.funnel.L0 = {
      count: 0, totalPool: list.length, mainBoardCount: main.length,
      excludedGemOrOther: list.length - main.length,
      splitRequests: 0, capped100: false,
      note: '新浪港股列表 qbgg_hk 全量，先覆盖主板（过滤 08xxx 创业板及 8/9 开头等非主板代码）；行情/市值/PE/PB/股息率用腾讯批量行情每批 60 只补齐。'
    };
    const pool = [];
    const chunks = Math.ceil(main.length / SCREEN.quoteBatchSize);
    for (let ci = 0; ci < chunks; ci += 1) {
      const slice = main.slice(ci * SCREEN.quoteBatchSize, (ci + 1) * SCREEN.quoteBatchSize);
      try {
        const qm = await tencent.quotes(slice.map((x) => ({ market: 'HK', code: x.code })));
        for (const s of slice) {
          const q = qm.get('HK:' + s.code);
          if (!q) continue;
          const capYi = q.marketCapYi !== null && q.marketCapYi !== undefined ? q.marketCapYi : null;
          pool.push({
            market: 'HK', code: s.code, exchange: 'HK', displayCode: s.code + '.HK',
            name: q.name || s.name, industry: null,
            price: q.price, marketCap: capYi !== null ? capYi * 1e8 : null, marketCapYi: capYi,
            pe: q.pe, pb: q.pb, ps: null, pcf: null, peg: null,
            divYield: q.divYield, roe: null, gNp: null, gRev: null, grossMargin: null, bps: null
          });
        }
      } catch (e) {
        job.notes.push('L0 腾讯行情批次 ' + (ci + 1) + '/' + chunks + ' 失败：' + (e.message || e).slice(0, 160));
      }
      if (ci % 3 === 0 || ci === chunks - 1) {
        progress(job, 'L0', ci + 1, chunks, 'L0 港股行情批量补齐 ' + Math.min((ci + 1) * 60, main.length) + '/' + main.length);
        await persist(job);
      }
    }
    job.funnel.L0.count = pool.length;
    finishLayer(job, 'L0', { input: list.length, output: pool.length, note: '主板 ' + main.length + ' 只，行情有效 ' + pool.length + ' 只' });
    return pool;
  }

  // ---------------- L1 ----------------
  function runL1(job, pool) {
    startLayer(job, 'L1');
    const minCap = job.params.minMarketCapYi * 1e8;
    const reasons = { st: 0, reit: 0, smallCap: 0, peMissing: 0, peNonPositive: 0, pbMissing: 0 };
    const kept = [];
    for (const c of pool) {
      if (ST_RE.test(c.name || '')) { reasons.st += 1; continue; }
      if (c.market === 'HK' && /REIT|房托|合股|房地产投资信托/i.test(c.name || '')) { reasons.reit += 1; continue; }
      if (c.marketCap === null || c.marketCap < minCap) { reasons.smallCap += 1; continue; }
      if (c.pe === null) { reasons.peMissing += 1; continue; }
      if (c.pe <= 0) { reasons.peNonPositive += 1; continue; }
      if (c.pb === null || c.pb <= 0) { reasons.pbMissing += 1; continue; }
      kept.push(c);
    }
    job.funnel.L1 = { count: kept.length, input: pool.length, removed: reasons, minMarketCapYi: job.params.minMarketCapYi, note: '剔除 ST/退市、REIT/合股（港股）、市值低于下限、PE 缺失或≤0、PB 缺失或≤0；资产负债率等否决项在 L4 深度诊断中执行 R0 校验。' };
    finishLayer(job, 'L1', { input: pool.length, output: kept.length, note: '硬过滤后 ' + kept.length + ' 只' });
    progress(job, 'L1', 1, 1, 'L1 硬过滤完成：' + kept.length + ' 只');
    return kept;
  }

  // A 股 L2：同花顺官方 REST 批量利润表为主（每批 ≤10 代码，季度累计口径），
  // 派生营收同比/归母净利同比/毛利率；ROE/BPS 用东方财富业绩报表补充（同花顺指标接口仅单票）。
  async function runL2AThs(job, kept) {
    const t0 = Date.now();
    const chunkSize = Math.min(SCREEN.thsStatementChunk || 10, 10);
    const chunks = [];
    for (let i = 0; i < kept.length; i += chunkSize) chunks.push(kept.slice(i, i + chunkSize));
    const byCode = new Map();
    let okChunks = 0, failChunks = 0, calls = 0, splits = 0, done = 0;
    const errors = [];
    let persistQueue = Promise.resolve();
    const queuePersist = () => { persistQueue = persistQueue.then(() => persist(job)).catch(() => {}); return persistQueue; };
    const conc = Math.max(1, Math.min(SCREEN.thsBatchConcurrency || 2, 2));
    const worker = async (wi) => {
      for (let ci = wi; ci < chunks.length; ci += conc) {
        const chunk = chunks[ci];
        try {
          const r = await hithink.statementBatch('income', chunk.map((c) => toThsCode(c.code, c.exchange)), { period: 'quarterly', limit: 8 });
          okChunks += 1; calls += r.chunks || 1; splits += r.splits || 0;
          for (const g of r.list) {
            const c = String(g.thscode || '').split('.')[0].padStart(6, '0');
            if (g.rows && g.rows.length) byCode.set(c, g.rows);
          }
        } catch (e) {
          failChunks += 1;
          if (errors.length < 3) errors.push((e.message || String(e)).slice(0, 120));
        }
        done += 1;
        progress(job, 'L2', done, chunks.length, 'L2 同花顺批量利润表 ' + done + '/' + chunks.length);
        if (done % 6 === 0) await queuePersist();
      }
    };
    await Promise.all(Array.from({ length: conc }, (_, i) => worker(i)));
    await persistQueue;
    if (okChunks === 0) throw new Error('同花顺批量利润表全部批次失败' + (errors[0] ? '：' + errors[0] : ''));

    let emByCode = new Map();
    let emReportDate = null;
    let emOk = false, emSplit = 0, emCapped = false, emTruncated = false;
    try {
      const d = await eastmoney.performanceAllForLatestReport(nowFn());
      for (const r of d.rows) emByCode.set(String(r.SECURITY_CODE || '').padStart(6, '0'), r);
      emReportDate = d.reportDate || null;
      emSplit = d.splitRequests || 0; emCapped = !!d.capped100; emTruncated = !!d.truncated; emOk = true;
    } catch (e) {
      job.notes.push('L2 ROE/BPS 补充（东方财富业绩报表）失败，ROE/BPS 按缺失重归一化：' + (e.message || e).slice(0, 160));
    }

    let thsMatched = 0, emFallbackMatched = 0, roeMatched = 0;
    for (const c of kept) {
      const derived = deriveL2FromThsIncome(byCode.get(c.code));
      const em = emByCode.get(c.code);
      if (derived) {
        thsMatched += 1;
        if (derived.gRev !== null) c.gRev = derived.gRev;
        if (derived.gNp !== null) c.gNp = derived.gNp;
        if (derived.grossMargin !== null) c.grossMargin = derived.grossMargin;
        if (derived.reportDate) c.reportDate = derived.reportDate;
      }
      if (em) {
        const roe = num(em.WEIGHTAVG_ROE);
        if (roe !== null) { c.roe = roe; roeMatched += 1; }
        const bps = num(em.BPS);
        if (bps !== null) c.bps = bps;
        if (!derived) {
          const ystz = num(em.YSTZ), sjltz = num(em.SJLTZ), xsmll = num(em.XSMLL);
          if (ystz !== null) c.gRev = ystz;
          if (sjltz !== null) c.gNp = sjltz;
          if (xsmll !== null) c.grossMargin = xsmll;
          if (ystz !== null || sjltz !== null || xsmll !== null) emFallbackMatched += 1;
          c.reportDate = fmtDate(em.REPORTDATE) || emReportDate || c.reportDate;
        }
        if (!c.name && em.SECURITY_NAME_ABBR) c.name = em.SECURITY_NAME_ABBR;
      }
    }
    const enriched = kept.filter((c) => c.roe != null || c.gRev != null || c.gNp != null || c.grossMargin != null).length;
    const reportDate = emReportDate || (kept.find((c) => c.reportDate)?.reportDate || null);
    job.funnel.L2 = {
      count: kept.length, matched: enriched, reportDate,
      splitRequests: emSplit, capped100: emCapped, truncated: emTruncated,
      source: 'hithink+eastmoney(ROE/BPS补充)',
      ths: { batches: chunks.length, okBatches: okChunks, failedBatches: failChunks, calls, splits, matched: thsMatched, errors: errors.slice(0, 3) },
      eastmoneySupplement: { fields: 'ROE/BPS（同花顺指标接口仅单票）', ok: emOk, roeMatched, fallbackMatched: emFallbackMatched },
      note: '同花顺官方 REST 批量利润表（income-statements-batch，每批≤10代码，季度累计口径，最近 8 期）补齐营收同比/归母净利同比/毛利率，匹配 ' + thsMatched + '/' + kept.length + '，批次 ' + okChunks + '/' + chunks.length + ' 成功；ROE/BPS 由东方财富业绩报表 RPT_LICO_FN_CPD 补充（同花顺 REST 财务指标接口仅支持单票）' + (failChunks ? '；' + failChunks + ' 个同花顺批次失败，相关标的回退东方财富业绩报表 ' + emFallbackMatched + ' 只' : '')
    };
    finishLayer(job, 'L2', { input: kept.length, output: enriched, note: '同花顺批量利润表匹配 ' + thsMatched + '/' + kept.length + '（' + okChunks + '/' + chunks.length + ' 批成功），ROE 补充 ' + roeMatched + '，东方财富回退 ' + emFallbackMatched });
    try {
      await store.recordCall({ ts: new Date().toISOString(), source: 'hithink', action: 'screen_l2_batch_income', tool: 'hithink', ok: true, channel: 'http', durationMs: Date.now() - t0, bytes: 0, error: failChunks ? { code: 'PARTIAL_BATCH_FAILED', message: failChunks + '/' + chunks.length + ' batches failed' } : null });
    } catch { /* ignore */ }
  }

  // ---------------- L2 ----------------
  async function runL2(job, kept) {
    startLayer(job, 'L2');
    progress(job, 'L2', 0, 1, 'L2 财务补齐');
    if (job.market === 'A') {
      if (!kept.length) {
        job.funnel.L2 = { count: 0, matched: 0, note: 'L1 无剩余标的，跳过 L2 财务补齐。' };
        finishLayer(job, 'L2', { input: 0, output: 0, note: '无标的' });
        progress(job, 'L2', 1, 1, 'L2 财务补齐完成');
        return kept;
      }
      let thsAttempted = false, thsDone = false;
      if (hithink) {
        let hasKey = false;
        try { hasKey = await hithink.hasKey(); } catch { hasKey = false; }
        if (hasKey) {
          thsAttempted = true;
          try { await runL2AThs(job, kept); thsDone = true; }
          catch (e) {
            job.notes.push('L2 同花顺批量利润表不可用，回退东方财富业绩报表：' + (e.message || e).slice(0, 160));
          }
        }
      }
      if (!thsDone) {
        try {
          const d = await eastmoney.performanceAllForLatestReport(nowFn());
          const byCode = new Map();
          for (const r of d.rows) byCode.set(String(r.SECURITY_CODE || '').padStart(6, '0'), r);
          let matched = 0;
          for (const c of kept) {
            const r = byCode.get(c.code);
            if (!r) continue;
            matched += 1;
            c.roe = num(r.WEIGHTAVG_ROE);
            c.gRev = num(r.YSTZ);
            c.gNp = num(r.SJLTZ);
            c.grossMargin = num(r.XSMLL);
            c.bps = num(r.BPS);
            c.reportDate = fmtDate(r.REPORTDATE) || d.reportDate;
            if (!c.name && r.SECURITY_NAME_ABBR) c.name = r.SECURITY_NAME_ABBR;
          }
          job.funnel.L2 = {
            count: kept.length, matched, reportDate: d.reportDate, splitRequests: d.splitRequests || 0, capped100: !!d.capped100, truncated: !!d.truncated,
            source: 'eastmoney',
            note: (thsAttempted ? '同花顺批量利润表不可用，回退' : '同花顺 Key 未配置，回退') + '东方财富 RPT_LICO_FN_CPD 最新报告期（' + d.reportDate + '）全市场业绩报表批量补齐 ROE/营收同比/净利同比/毛利率/BPS；CAGR 仍需 L4 深度诊断。'
          };
          finishLayer(job, 'L2', { input: kept.length, output: matched, note: '东方财富回退：匹配 ' + matched + '/' + kept.length + '，截断自动拆分 ' + (d.splitRequests || 0) + ' 次' });
        } catch (e) {
          job.funnel.L2 = { count: kept.length, matched: 0, note: '东方财富业绩报表批量补齐失败，L2 字段按缺失处理（粗筛仅用行情估值）。' };
          job.notes.push('L2 财务补齐失败：' + (e.message || e).slice(0, 200));
          finishLayer(job, 'L2', { input: kept.length, output: 0, note: '失败：' + (e.message || e).slice(0, 120) });
        }
      }
    } else {
      job.funnel.L2 = { count: kept.length, matched: 0, note: '港股公开批量源无全市场财务接口：L2 仅保留行情/估值指标（PE/PB/股息率/市值），ROE、增长率、毛利率等待 L4 深度诊断通过通达信报表与东方财富港股 F10 补齐。' };
      finishLayer(job, 'L2', { input: kept.length, output: 0, note: '港股 L2 无批量财务，粗筛仅用行情估值指标' });
    }
    for (const c of kept) Object.assign(c, coarseScore(c));
    progress(job, 'L2', 1, 1, 'L2 财务补齐完成');
    return kept;
  }

  // ---------------- L3 ----------------
  function runL3(job, list) {
    startLayer(job, 'L3');
    const sorted = [...list].sort((a, b) => {
      const sa = a.coarseScore ?? -1, sb = b.coarseScore ?? -1;
      if (sb !== sa) return sb - sa;
      return (b.marketCapYi ?? 0) - (a.marketCapYi ?? 0);
    });
    const top = sorted.slice(0, job.params.l3TopN).map((c, i) => ({ ...c, rank: i + 1 }));
    job.l0l3 = { at: nowIso(), market: job.market, l3: top };
    job.funnel.L3 = { count: top.length, input: list.length, topN: job.params.l3TopN, note: '粗筛分数仅用于排序（不含 3 年 CAGR，用最新期净利同比代替；港股缺批量财务字段按可得分项重归一化），不作为结论；Top ' + top.length + ' 进入 L4 深度诊断。' };
    finishLayer(job, 'L3', { input: list.length, output: top.length, note: '粗评排序 → Top ' + top.length + '（粗筛分数，CAGR 待深度诊断确认）' });
    progress(job, 'L3', 1, 1, 'L3 粗评排序完成：Top ' + top.length);
    return top;
  }

  // ---------------- L4 ----------------
  function compactL4(item, r) {
    const cat = r.classification?.category || {};
    const vetoed = !!r.classification?.r0Triggered;
    const total = r.score?.total ?? null;
    const triggered = r.classification?.veto?.triggered || [];
    return {
      code: item.code, displayCode: r.displayCode || item.displayCode, name: r.name || item.name, market: r.market || item.market,
      status: vetoed ? 'vetoed' : 'ok',
      veto: triggered.map((v) => v.code + ' ' + v.label),
      categoryKey: cat.key || null, categoryName: cat.name || null, categoryRule: cat.rule || null,
      total: typeof total === 'number' ? round(total, 1) : null,
      conclusion: r.score?.conclusion || (vetoed ? '直接否决（R0）' : null),
      health: r.score?.health?.score ?? null,
      buyTriggered: r.signals?.buy?.triggered ?? false,
      sellTriggered: r.signals?.sell?.triggered ?? false,
      pe: r.metrics?.pe ?? null, pb: r.metrics?.pb ?? null, ps: r.metrics?.ps ?? null,
      divYield: r.metrics?.div_yield ?? null,
      marketCapYi: r.metrics?.marketCap ? round(r.metrics.marketCap / 1e8, 2) : item.marketCapYi,
      coarseScore: item.coarseScore ?? null,
      cached: !!r.cached, durationMs: r.durationMs ?? null,
      asOf: r.metrics?.asOf || null, latestReportDate: r.metrics?.latest_report_date || null,
      generatedAt: r.generatedAt || null, error: null
    };
  }

  async function runL4(job) {
    startLayer(job, 'L4');
    const list = job.l0l3.l3.slice(0, job.params.l4Limit);
    if (!job.l4 || job.l4.total !== list.length) job.l4 = { total: list.length, done: 0, results: {} };
    job.funnel.L4 = { total: list.length, done: job.l4.done || 0, ok: 0, vetoed: 0, errors: 0 };
    if (!list.length) {
      finishLayer(job, 'L4', { input: 0, output: 0, note: 'l4Limit=0，跳过深度诊断' });
      return;
    }
    for (const item of list) {
      const rt = active.get(job.id);
      if (rt?.cancelRequested) {
        job.status = 'cancelled';
        job.progress = { ...job.progress, label: '已取消：已完成 ' + job.l4.done + '/' + job.l4.total + '，可断点续跑' };
        await persist(job);
        return;
      }
      if (job.l4.results[item.code]) continue;
      const done = Object.keys(job.l4.results).length;
      progress(job, 'L4', done, job.l4.total, 'L4 深度诊断 ' + item.name + '（' + (done + 1) + '/' + job.l4.total + '）');
      await persist(job);
      let summary;
      try {
        const r = await diagnoseSvc.diagnose(item.code, { force: job.params.forceDiagnose });
        summary = compactL4(item, r);
      } catch (e) {
        summary = {
          code: item.code, displayCode: item.displayCode, name: item.name, market: job.market,
          status: 'error', veto: [], categoryKey: null, categoryName: null, categoryRule: null,
          total: null, conclusion: null, health: null, buyTriggered: false, sellTriggered: false,
          pe: item.pe, pb: item.pb, marketCapYi: item.marketCapYi, coarseScore: item.coarseScore ?? null,
          error: (e.message || String(e)).slice(0, 300)
        };
        job.notes.push('L4 ' + item.code + ' 诊断失败：' + (e.message || e).slice(0, 160));
      }
      job.l4.results[item.code] = summary;
      job.l4.done = Object.keys(job.l4.results).length;
      const all = Object.values(job.l4.results);
      job.funnel.L4 = {
        total: job.l4.total, done: job.l4.done,
        ok: all.filter((x) => x.status === 'ok').length,
        vetoed: all.filter((x) => x.status === 'vetoed').length,
        errors: all.filter((x) => x.status === 'error').length
      };
      progress(job, 'L4', job.l4.done, job.l4.total, 'L4 深度诊断完成 ' + job.l4.done + '/' + job.l4.total);
      await persist(job);
    }
    const l = getLayer(job, 'L4');
    if (l) { l.input = job.l4.total; l.output = job.funnel.L4.ok; }
    finishLayer(job, 'L4', { input: job.l4.total, output: job.funnel.L4.ok, note: '完成 ' + job.l4.done + '/' + job.l4.total + '：可评分 ' + job.funnel.L4.ok + '，R0 否决 ' + job.funnel.L4.vetoed + '，失败 ' + job.funnel.L4.errors });
  }

  // ---------------- L5 ----------------
  function runL5(job) {
    startLayer(job, 'L5');
    progress(job, 'L5', 0, 1, 'L5 汇总输出');
    const all = job.l4 ? Object.values(job.l4.results) : [];
    const eligible = all.filter((s) => s.status === 'ok' && typeof s.total === 'number');
    eligible.sort((a, b) => (b.total - a.total) || ((b.marketCapYi ?? 0) - (a.marketCapYi ?? 0)));
    const top = eligible.slice(0, job.params.l5TopN).map((s, i) => ({ ...s, rank: i + 1 }));
    job.l5 = top;
    job.result = {
      generatedAt: nowIso(), market: job.market, params: job.params,
      top, l4: all.sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || ((b.marketCapYi ?? 0) - (a.marketCapYi ?? 0))),
      counts: { l0: job.funnel.L0?.count ?? null, l1: job.funnel.L1?.count ?? null, l2: job.funnel.L2?.matched ?? null, l3: job.l0l3?.l3?.length ?? null, l4: job.l4?.done ?? 0, l4Eligible: eligible.length, l5: top.length },
      funnel: job.funnel, notes: job.notes
    };
    job.funnel.L5 = { count: top.length, eligible: eligible.length, topN: job.params.l5TopN, note: '按总分降序，同分按市值降序；R0 否决与诊断失败标的不进入 Top。' };
    finishLayer(job, 'L5', { input: eligible.length, output: top.length, note: '输出 Top ' + top.length });
    progress(job, 'L5', 1, 1, '完成：输出 Top ' + top.length);
    job.status = 'completed';
    job.finishedAt = nowIso();
  }

  async function runJob(job) {
    try {
      job.status = 'running';
      job.error = null;
      job.progress = { percent: 2, label: '检查 L0–L3 缓存', current: 0, total: 1, remaining: 1 };
      await persist(job);
      if (!job.l0l3) {
        let reused = null;
        if (!job.params.forceRefreshL0L3) reused = await findFreshL0L3(job.market, job.params);
        if (reused) {
          job.l0l3 = reused.l0l3;
          for (const k of ['L0', 'L1', 'L2', 'L3']) {
            const src = getLayer(reused, k);
            const dst = getLayer(job, k);
            if (src && dst) {
              Object.assign(dst, { ...src, status: 'done', note: '命中 24 小时缓存（来源任务 ' + reused.id + '）' + (src.note ? '；' + src.note : '') });
            }
            if (reused.funnel?.[k]) job.funnel[k] = { ...reused.funnel[k], cached: true, cacheSourceJob: reused.id };
          }
          job.notes.push('L0–L3 命中 24 小时缓存（来源任务 ' + reused.id + '），跳过股票池与批量财务请求');
          job.layer = 'L3';
          job.progress = { percent: 60, label: 'L0–L3 命中 24 小时缓存', current: 1, total: 1, remaining: 0 };
          await persist(job);
        } else {
          job.notes.push('L0–L3 启动：数据源状态以 funnel 记录为准');
          const pool = await runL0(job);
          await persist(job);
          const kept = runL1(job, pool);
          await persist(job);
          const enriched = await runL2(job, kept);
          await persist(job);
          runL3(job, enriched);
          await persist(job);
        }
      } else {
        // 断点续跑：L0–L3 已持久化，补全层级状态
        for (const k of ['L0', 'L1', 'L2', 'L3']) { const l = getLayer(job, k); if (l && l.status === 'pending') l.status = 'done'; }
      }
      if (job.params.l4Limit > 0) {
        await runL4(job);
      } else {
        startLayer(job, 'L4');
        finishLayer(job, 'L4', { input: 0, output: 0, note: 'l4Limit=0，按参数跳过 L4' });
      }
      if (job.status === 'cancelled') return;
      runL5(job);
      await persist(job);
    } catch (e) {
      job.status = 'failed';
      job.error = { message: (e.message || String(e)).slice(0, 500), stage: job.layer, at: nowIso() };
      job.progress = { ...job.progress, label: '失败：' + (e.message || e).slice(0, 120) + '（可断点续跑）' };
      const l = getLayer(job, job.layer);
      if (l && l.status === 'running') { l.status = 'failed'; l.finishedAt = nowIso(); l.note = '失败：' + (e.message || e).slice(0, 200); }
      await persist(job).catch(() => {});
    } finally {
      active.delete(job.id);
    }
  }

  function launch(job) {
    if (active.has(job.id)) return active.get(job.id);
    const rt = { cancelRequested: false, promise: null };
    active.set(job.id, rt);
    rt.promise = runJob(job);
    return rt;
  }

  async function startJob(market, inputParams = {}) {
    if (market !== 'A' && market !== 'HK') throw new Error('market 必须为 A 或 HK');
    const params = normalizeScreenParams(market, inputParams);
    const job = baseJob(market, params);
    await persist(job);
    launch(job);
    return publicStatus(job);
  }

  async function resumeJob(id) {
    const job = await store.getJob(id);
    if (!job) throw new Error('任务不存在：' + id);
    if (job.status === 'completed') return { status: publicStatus(job), alreadyCompleted: true };
    const ex = active.get(id);
    if (ex) return { status: publicStatus(job), alreadyRunning: true };
    if (!job.l0l3 || !job.l4) { job.status = 'queued'; job.error = null; }
    else if (job.status === 'failed' && job.layer !== 'L4') {
      // L0–L3 失败时从 L0 重来
      job.l0l3 = null; job.l4 = null; job.l5 = null; job.result = null;
      for (const l of job.layers) { l.status = 'pending'; l.startedAt = null; l.finishedAt = null; l.note = ''; }
      job.error = null;
    } else {
      job.status = 'queued'; job.error = null;
    }
    await persist(job);
    launch(job);
    return { status: publicStatus(job), resumed: true };
  }

  async function cancelJob(id) {
    const ex = active.get(id);
    if (ex) { ex.cancelRequested = true; return { id, cancelling: true }; }
    const job = await store.getJob(id);
    if (!job) throw new Error('任务不存在：' + id);
    if (job.status !== 'completed') { job.status = 'cancelled'; job.progress = { ...job.progress, label: '已取消（可断点续跑）' }; await persist(job); }
    return { id, status: job.status };
  }

  async function getStatus(id) {
    if (id) {
      const job = await store.getJob(id);
      if (!job) return null;
      if (job.status === 'running' && !active.has(id) && Date.now() - new Date(job.updatedAt).getTime() > 15000) {
        job.status = 'paused';
        job.progress = { ...job.progress, label: '任务已中断（服务重启或进程被回收）：已完成 ' + (job.l4?.done || 0) + '/' + (job.l4?.total || 0) + '，可断点续跑' };
        await persist(job);
      }
      return publicStatus(job);
    }
    const latest = await store.latestJob();
    return latest ? publicStatus(latest) : null;
  }

  async function getResult(id) {
    const job = await store.getJob(id);
    if (!job) return null;
    return { id: job.id, market: job.market, status: job.status, layer: job.layer, params: job.params, progress: job.progress, layers: job.layers, funnel: job.funnel, notes: job.notes, error: job.error, startedAt: job.startedAt, finishedAt: job.finishedAt, result: job.result, l5: job.l5, l4Results: job.l4 ? job.l4.results : null, l0l3At: job.l0l3?.at || null };
  }

  async function listJobs() { return store.listJobs(); }

  // 供测试/脚本等待所有运行中任务结束
  async function waitForIdle() {
    const ps = [...active.values()].map((r) => r.promise).filter(Boolean);
    await Promise.allSettled(ps);
  }

  return { startJob, resumeJob, cancelJob, getStatus, getResult, listJobs, waitForIdle, normalizeScreenParams };
}
