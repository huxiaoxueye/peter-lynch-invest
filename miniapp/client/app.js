(function () {
  'use strict';
  var LS_KEY = 'peterLynchView.v1';
  var state = {
    tab: 'diagnose',
    diagInput: '',
    diagRefresh: false,
    lastResult: null,
    screen: { market: 'A', jobId: null, pollTimer: null, job: null, result: null, sortKey: 'total', sortDir: -1, filterCategory: '', filterText: '', showAll: false },
    sources: null,
    sourcesLoaded: false,
    health: null
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; });
  }
  function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
  function fmt(v, d) { return isNum(v) ? v.toFixed(d == null ? 2 : d) : '数据源不提供'; }
  function fmtAmount(v, digits) {
    if (!isNum(v)) return '数据源不提供';
    var a = Math.abs(v), d = digits == null ? 2 : digits;
    if (a >= 1e8) return (v / 1e8).toFixed(d) + ' 亿';
    if (a >= 1e4) return (v / 1e4).toFixed(d) + ' 万';
    return v.toFixed(d);
  }
  function fmtTime(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    function p(n) { return String(n).padStart(2, '0'); }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function showError(id, msg) { var el = $(id); if (!el) return; if (msg) { el.textContent = msg; el.hidden = false; } else { el.hidden = true; el.textContent = ''; } }
  function setStatus(id, msg) { var el = $(id); if (el) el.textContent = msg || ''; }

  async function api(path, opts) {
    var res = await fetch(path, opts || {});
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || !data || data.ok === false) {
      var err = (data && data.error) || {};
      var msg = err.message || ('请求失败（HTTP ' + res.status + '）');
      if (err.stage) msg = '[' + err.stage + '] ' + msg;
      var ex = new Error(msg); ex.code = err.code; ex.stage = err.stage;
      throw ex;
    }
    return data;
  }

  function saveView() {
    try {
      var v = state.screen;
      localStorage.setItem(LS_KEY, JSON.stringify({
        tab: state.tab, diagInput: $('diag-input') ? $('diag-input').value : state.diagInput, diagRefresh: $('diag-refresh') ? $('diag-refresh').checked : false,
        screen: { market: v.market, jobId: v.jobId, params: readScreenParams(), sortKey: v.sortKey, sortDir: v.sortDir, showAll: v.showAll }
      }));
    } catch (e) { /* ignore */ }
  }
  function loadView() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { return null; }
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') saveView(); });

  // ---------------- Tabs ----------------
  function switchTab(name) {
    state.tab = name;
    ['diagnose', 'screen', 'sources'].forEach(function (t) {
      var panel = $('tab-' + t), btn = $('tabbtn-' + t);
      var on = t === name;
      panel.hidden = !on; btn.classList.toggle('active', on); btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (name === 'sources' && !state.sourcesLoaded) loadSources();
    if (name === 'screen' && state.screen.jobId && !state.screen.result && !state.screen.pollTimer) refreshScreenJob();
    saveView();
  }
  ['diagnose', 'screen', 'sources'].forEach(function (t) {
    $('tabbtn-' + t).addEventListener('click', function () { switchTab(t); });
  });

  // ---------------- Diagnose ----------------
  function gaugeColorText(total) { return isNum(total) ? total.toFixed(1) : '—'; }
  function moneyUnit(r, preferQuote) {
    if (r && r.market === 'HK') {
      if (preferQuote) return ' 港元';
      return (r.metrics && r.metrics.currency === 'HKD') ? ' 港元' : ' 元';
    }
    return ' 元';
  }
  function metricValueHtml(key, v, kind, naMap, r) {
    var missing = v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v));
    if (missing) {
      var reason = naMap && naMap[key] ? naMap[key] : '数据源不提供';
      return '<span class="na">数据源不提供</span><span class="src-tag">原因：' + esc(reason) + '</span>';
    }
    if (kind === 'amount') return esc(fmtAmount(v, 2));
    if (kind === 'pct') return esc(Number(v).toFixed(2) + '%');
    if (kind === 'pp') return esc(Number(v).toFixed(2) + ' pp');
    if (kind === 'x') return esc(Number(v).toFixed(2) + ' 倍');
    if (kind === 'price') return esc(Number(v).toFixed(2) + moneyUnit(r, true));
    if (kind === 'marketCap') return esc(fmtAmount(v, 2) + (r && r.market === 'HK' ? '港元' : '元'));
    if (kind === 'yuan') return esc(Number(v).toFixed(2) + moneyUnit(r, false));
    if (kind === 'shares') return esc((v / 1e8).toFixed(2) + ' 亿股');
    if (kind === 'years') return esc(Number(v).toFixed(0) + ' 年');
    if (kind === 'days') return esc(Number(v).toFixed(0) + ' 天');
    if (kind === 'int') return esc(String(Math.round(v)));
    return esc(String(v));
  }
  var METRIC_GROUPS = [
    { title: '估值与市值', items: [
      ['price', '股价', 'price', 'quote'], ['marketCap', '总市值', 'marketCap', 'valuation'], ['shares', '总股本', 'shares', 'shares'],
      ['pe', 'PE（TTM）', 'x', 'valuation'], ['pb', 'PB（MRQ）', 'x', 'valuation'], ['ps', 'PS（TTM）', 'x', 'valuation'], ['pcf', 'PCF（TTM，经营现金流）', 'x', 'valuation'],
      ['div_yield', '股息率', 'pct', 'dividends'], ['peg', 'PEG', 'x', 'valuation'], ['np_ttm', '净利润（TTM，按市值/PE 推算）', 'amount', 'valuation']
    ]},
    { title: '5 年估值分位（自算）', items: [
      ['pe_pct', 'PE 分位', 'pct', 'percentiles'], ['pb_pct', 'PB 分位', 'pct', 'percentiles'], ['ps_pct', 'PS 分位', 'pct', 'percentiles'], ['pcf_pct', 'PCF 分位', 'pct', 'percentiles'], ['div_pct', '股息率分位', 'pct', 'percentiles']
    ]},
    { title: '成长与盈利', items: [
      ['g_rev', '营业收入同比（最新期）', 'pct', 'financials'], ['g_np', '归母净利润同比（最新期）', 'pct', 'financials'],
      ['g_rev_3y', '营业收入 CAGR（近年）', 'pct', 'financials'], ['g_np_3y', '归母净利润 CAGR（近年）', 'pct', 'financials'],
      ['roe', 'ROE（加权）', 'pct', 'roe'], ['roe_3y_mean', '近 3 年平均 ROE', 'pct', 'roe'], ['gross_margin', '销售毛利率', 'pct', 'financials'], ['gross_margin_prev', '上年同期毛利率', 'pct', 'financials'], ['gross_margin_change', '毛利率变化', 'pp', 'financials']
    ]},
    { title: '财务健康与资产质量', items: [
      ['debt', '资产负债率', 'pct', 'financials'], ['debt_prev', '上年同期资产负债率', 'pct', 'financials'], ['current', '流动比率', 'x', 'financials'],
      ['ocf', '经营活动现金流净额（最新期）', 'amount', 'financials'], ['ocf_np', '现金流质量（经营现金流/归母净利）', 'x', 'financials'],
      ['cash', '货币资金', 'amount', 'financials'], ['inv', '存货', 'amount', 'financials'], ['ar', '应收票据及应收账款', 'amount', 'financials'],
      ['inv_g', '存货同比', 'pct', 'financials'], ['inv_gap', '存货同比 − 营收同比', 'pp', 'financials'], ['ar_g', '应收同比', 'pct', 'financials'], ['ar_gap', '应收同比 − 营收同比', 'pp', 'financials'],
      ['cash_to_liab', '货币资金 / 负债合计', 'x', 'financials'], ['bps', '每股净资产 BPS', 'yuan', 'financials'], ['bps_price', 'BPS / 股价', 'x', 'financials'],
      ['fixed', '固定资产', 'amount', 'financials'], ['lte', '长期股权投资', 'amount', 'financials'], ['ire', '投资性房地产', 'amount', 'financials']
    ]},
    { title: '回报与分红', items: [
      ['payout_ratio', '股利支付率', 'pct', 'dividends'], ['dividend_years', '近 5 年派息年数', 'years', 'dividends'], ['shares_growth_3y', '近 3 年股本变化', 'pct', 'shares'], ['days_since_report', '最新报告期距今天数', 'days', 'notice']
    ]}
  ];

  function renderDiagnose(r) {
    var m = r.metrics || {}, meta = r.meta || {}, ex = r.explanation || {};
    var cat = (r.classification && r.classification.category) || {};
    var vetoed = !!(r.classification && r.classification.r0Triggered);
    var sc = r.score || {}, sig = r.signals || {};
    var total = sc.total, health = sc.health || {};
    var isUnclassified = cat.key === 'UNCLASSIFIED';
    var conclusion = sc.conclusion || (vetoed ? '直接否决（R0）' : (isUnclassified ? '未分类 · 仅显示健康分' : '—'));
    var concClass = !isNum(total) ? 'c-na' : (total >= 75 ? 'c-key' : (total >= 60 ? 'c-watch' : (total >= 45 ? 'c-wait' : 'c-avoid')));
    var naMap = meta.na || {};
    var srcMap = meta.sources || {};
    var fetchedAt = r.generatedAt || '';
    var html = '';

    // Header card
    html += '<div class="card">';
    html += '<div class="result-head"><div>';
    html += '<div class="result-title"><h2>' + esc(r.name || m.name) + '</h2><span class="mono">' + esc(r.displayCode || m.displayCode || '') + '</span>';
    html += '<span class="badge blue">' + (r.market === 'HK' ? '港股' : 'A 股') + '</span>';
    if (cat.name) html += '<span class="class-badge">' + esc(cat.name) + (cat.rule ? ' · ' + esc(cat.rule) : '') + '</span>';
    if (r.cached) html += '<span class="badge grey">缓存命中</span>';
    html += '</div>';
    html += '<div class="result-sub"><span>数据日期：' + esc(m.asOf || '—') + '</span><span>报告期：' + esc(m.latest_report_date || '—') + '</span><span>取数耗时：' + (r.cached ? '0（缓存）' : ((r.durationMs || 0) / 1000).toFixed(1) + ' 秒') + '</span><span>生成时间：' + esc(fmtTime(fetchedAt)) + '</span></div>';
    if (r.resolvedFromName) html += '<div class="result-sub"><span>由名称检索解析为 ' + esc(r.displayCode || '') + '</span></div>';
    if (vetoed && r.classification.veto && r.classification.veto.triggered) {
      html += '<div class="veto-box" role="alert"><strong>R0 直接否决（不评分、不给结论、不生成买卖信号）</strong><ul>';
      r.classification.veto.triggered.forEach(function (v) { html += '<li>' + esc(v.code) + ' ' + esc(v.label) + '：' + esc(v.evidence) + '</li>'; });
      html += '</ul></div>';
    }
    if (isUnclassified) html += '<div class="alert info" style="margin-top:10px;margin-bottom:0">未命中 R1–R6 任一分类：仅显示财务健康分，不计算总分、不给出结论、不生成买卖信号。</div>';
    var hits = cat.hits || [];
    if (hits.length) html += '<div class="result-sub" style="display:block"><span>分类依据：' + esc(hits.join('；')) + '</span></div>';
    if (cat.note) html += '<div class="result-sub" style="display:block"><span>' + esc(cat.note) + '</span></div>';
    html += '</div>';
    html += '<div class="score-box"><div class="score-gauge" id="gauge-box"></div><div class="score-meta">';
    html += '<div class="conclusion ' + concClass + '">' + esc(conclusion) + '</div>';
    if (isNum(total)) html += '<div class="score-total">总分 <strong>' + total.toFixed(1) + '</strong> / 100' + (sc.conclusionBand ? ' · ' + esc(sc.conclusionBand) : '') + '</div>';
    else html += '<div class="score-total">总分 <strong>—</strong>（' + (vetoed ? 'R0 否决' : (isUnclassified ? '未分类' : '缺失')) + '）</div>';
    if (isNum(health.score)) html += '<div class="kv"><b>健康分 ' + health.score.toFixed(1) + ' / 100</b>财务健康 H1–H5（N/A 重归一化）</div>';
    if (!vetoed && !isUnclassified) html += '<div class="kv"><b>' + (sig.buy && sig.buy.triggered ? '已触发买入信号' : '买入信号未触发') + ' · ' + (sig.sell && sig.sell.triggered ? '已触发卖出信号' : '卖出信号未触发') + '</b></div>';
    html += '</div></div></div>';

    // Radar + percentiles
    html += '<div class="grid-2"><div class="card"><div class="section-title"><h3>五维评分雷达</h3><span class="hint">0–100 · 按可得项重归一化</span></div><div class="chart-wrap" id="radar-box"></div></div>';
    html += '<div class="card"><div class="section-title"><h3>5 年估值分位</h3><span class="hint">自算 · 亏损/负值日剔除</span></div><div class="chart-wrap" id="pct-box"></div></div></div>';

    // Income chart + health
    html += '<div class="grid-2"><div class="card"><div class="section-title"><h3>近 6 期营收、归母净利与经营现金流</h3><span class="hint">' + (r.market === 'HK' ? '报表币种：' + esc(m.currency || '') : '人民币') + '</span></div><div class="chart-wrap" id="inc-box"></div></div>';
    html += '<div class="card"><div class="section-title"><h3>财务健康分项（H1–H5）</h3><span class="hint">健康分 ' + (isNum(health.score) ? health.score.toFixed(1) : '—') + '</span></div><div class="chart-wrap" id="health-box"></div></div></div>';

    // Signals
    html += '<div class="card"><div class="section-title"><h3>买卖信号</h3></div>';
    if (!sig.applicable) {
      html += '<p class="hint">' + (vetoed ? 'R0 直接否决，不适用买卖信号。' : '未分类公司不生成买卖信号。') + '</p>';
    } else {
      html += '<div class="signal-grid">';
      [['buy', '买入信号'], ['sell', '卖出信号']].forEach(function (pair) {
        var k = pair[0], obj = sig[k] || {}, conds = obj.conditions || [];
        var cls = obj.triggered ? (k === 'buy' ? ' triggered-buy' : ' triggered-sell') : '';
        html += '<div class="signal-card' + cls + '"><div class="signal-head"><span>' + pair[1] + '</span><span class="badge ' + (obj.triggered ? (k === 'buy' ? 'green' : 'red') : 'grey') + '">' + (obj.triggered ? '已触发' : '未触发') + '</span></div>';
        html += '<div class="hint">' + esc(obj.summary || '') + '</div>';
        if (conds.length) {
          html += '<ul class="cond-list">';
          conds.forEach(function (c) {
            var mark = c.met ? '<span class="met">✓</span>' : '<span class="unmet">✗</span>';
            html += '<li>' + mark + '<span><strong>' + esc(c.code) + '</strong> ' + esc(c.label) + '：' + esc(c.actual == null ? '数据源不提供' : c.actual) + (c.threshold ? '（阈值 ' + esc(c.threshold) + '）' : '') + '</span></li>';
          });
          html += '</ul>';
        }
        html += '</div>';
      });
      html += '</div>';
    }
    html += '</div>';

    // Explanation
    html += '<div class="card"><div class="section-title"><h3>可解释文本</h3><span class="hint">' + esc(ex.thresholdNote || '阈值未经回测校准') + '</span></div>';
    if (ex.fullText) html += '<div class="explain-box" tabindex="0">' + esc(ex.fullText) + '</div>';
    var risks = ex.risks || [];
    if (risks.length) {
      html += '<div class="metric-group-title">风险提示</div><ul class="risk-list">';
      risks.forEach(function (x) { html += '<li>' + esc(x) + '</li>'; });
      html += '</ul>';
    }
    html += '</div>';

    // Metrics detail
    html += '<div class="card"><div class="section-title"><h3>指标明细</h3><span class="hint">缺失字段显式显示“数据源不提供”；每项标注数据源与取数时间</span></div>';
    METRIC_GROUPS.forEach(function (g) {
      html += '<div class="metric-group-title">' + esc(g.title) + '</div><div class="table-scroll"><table class="data"><thead><tr><th>指标</th><th>数值</th><th>数据源与取数时间</th></tr></thead><tbody>';
      g.items.forEach(function (it) {
        var key = it[0], label = it[1], kind = it[2], srcKey = it[3];
        var src = srcMap[srcKey] || (srcKey === 'roe' ? srcMap.financials : null) || '见数据源说明';
        html += '<tr><td>' + esc(label) + '</td><td>' + metricValueHtml(key, m[key], kind, naMap, r) + '</td><td><span class="src-tag">来源：' + esc(src) + ' · 取数：' + esc(fmtTime(fetchedAt)) + '</span></td></tr>';
      });
      html += '</tbody></table></div>';
    });
    if (meta.na && Object.keys(meta.na).length) {
      html += '<div class="metric-group-title">缺失字段（N/A）说明</div><table class="data"><tbody>';
      Object.keys(meta.na).forEach(function (k) { html += '<tr><td class="mono">' + esc(k) + '</td><td>' + esc(meta.na[k]) + '</td></tr>'; });
      html += '</tbody></table>';
    }
    html += '</div>';

    // Sources & warnings & footer note
    html += '<div class="card"><div class="section-title"><h3>数据源与时间戳</h3></div><table class="data"><tbody>';
    Object.keys(srcMap).forEach(function (k) { html += '<tr><td class="mono">' + esc(k) + '</td><td>' + esc(srcMap[k]) + '</td></tr>'; });
    html += '</tbody></table>';
    if (ex.timestampText) html += '<p class="small-note">' + esc(ex.timestampText) + '</p>';
    if (r.warnings && r.warnings.length) {
      html += '<div class="metric-group-title">取数告警</div><ul class="risk-list">';
      r.warnings.forEach(function (w) { html += '<li>' + esc(w) + '</li>'; });
      html += '</ul>';
    }
    html += '<p class="small-note"><strong>阈值未经回测校准。</strong>' + esc(ex.disclaimer || '') + '</p></div>';

    var host = $('diag-result');
    host.innerHTML = html;

    // charts
    if (window.PLCharts) {
      window.PLCharts.renderGauge($('gauge-box'), isNum(total) ? total : (isNum(health.score) && (vetoed || isUnclassified) ? health.score : null), vetoed ? 'R0 否决 · 不评分' : (isUnclassified ? '未分类 · 不评分' : '总分'));
      window.PLCharts.renderRadar($('radar-box'), sc.radar || null);
      window.PLCharts.renderPercentileBars($('pct-box'), [
        { label: 'PE 分位', value: m.pe_pct }, { label: 'PB 分位', value: m.pb_pct }, { label: 'PS 分位', value: m.ps_pct },
        { label: 'PCF 分位', value: m.pcf_pct }, { label: '股息率分位', value: m.div_pct }
      ]);
      window.PLCharts.renderIncBars($('inc-box'), m.inc_series || []);
      window.PLCharts.renderHealthBars($('health-box'), health.items || []);
    }
  }

  async function runDiagnose(input, refresh) {
    input = String(input || '').trim();
    if (!input) { showError('diag-error', '请输入证券代码或名称'); return; }
    state.diagInput = input;
    state.diagRefresh = !!refresh;
    showError('diag-error', '');
    var btn = $('diag-submit'); btn.disabled = true;
    setStatus('diag-status', '正在诊断 ' + input + '：取数并计算中（首次约 10–30 秒，命中 7 天缓存则立即返回）…');
    try {
      var data = await api('/api/diagnose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: input, refresh: !!refresh }) });
      state.lastResult = data.result;
      renderDiagnose(data.result);
      setStatus('diag-status', '完成：' + data.result.name + '（' + (data.result.cached ? '命中缓存' : '耗时 ' + ((data.result.durationMs || 0) / 1000).toFixed(1) + ' 秒') + '）');
      saveView();
      $('diag-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      showError('diag-error', '诊断失败：' + (e.message || String(e)));
      setStatus('diag-status', '');
    } finally { btn.disabled = false; }
  }

  $('diag-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    runDiagnose($('diag-input').value, $('diag-refresh').checked);
  });
  document.querySelectorAll('[data-sample]').forEach(function (b) {
    b.addEventListener('click', function () { $('diag-input').value = b.getAttribute('data-sample'); $('diag-refresh').checked = false; runDiagnose(b.getAttribute('data-sample'), false); });
  });
  $('diag-input').addEventListener('input', saveView);

  // ---------------- Screen ----------------
  function readScreenParams() {
    return {
      minMarketCapYi: Number($('sc-mincap').value),
      l3TopN: Number($('sc-l3').value), l4Limit: Number($('sc-l4').value), l5TopN: Number($('sc-l5').value),
      forceRefreshL0L3: $('sc-refresh').checked, forceDiagnose: $('sc-force').checked
    };
  }
  function setScreenMarket(market, keepParams) {
    state.screen.market = market;
    document.querySelectorAll('.seg-btn').forEach(function (b) {
      var on = b.getAttribute('data-market') === market;
      b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (!keepParams) {
      $('sc-mincap').value = market === 'HK' ? '3' : '5';
      $('sc-l3').value = '50'; $('sc-l4').value = '50'; $('sc-l5').value = '30';
    }
    saveView();
  }
  document.querySelectorAll('.seg-btn').forEach(function (b) {
    b.addEventListener('click', function () { setScreenMarket(b.getAttribute('data-market'), false); });
  });

  function stopPolling() { if (state.screen.pollTimer) { clearTimeout(state.screen.pollTimer); state.screen.pollTimer = null; } }
  function schedulePoll() {
    stopPolling();
    state.screen.pollTimer = setTimeout(function () { state.screen.pollTimer = null; refreshScreenJob(); }, 1500);
  }
  function statusBadge(status) {
    var map = { queued: ['blue', '排队中'], running: ['blue', '运行中'], completed: ['green', '已完成'], failed: ['red', '失败'], cancelled: ['amber', '已取消'], interrupted: ['amber', '已中断（可续跑）'], paused: ['amber', '已暂停（可续跑）'] };
    var m = map[status] || ['grey', status || '未知'];
    return '<span class="badge ' + m[0] + '">' + esc(m[1]) + '</span>';
  }
  function layerStatusText(s) { return ({ pending: '待执行', running: '进行中', done: '完成', failed: '失败', skipped: '跳过' })[s] || s; }

  function renderScreenProgress(job) {
    var host = $('screen-progress');
    if (!job) { host.innerHTML = '<p class="hint">尚未开始筛选。设置参数后点击“开始筛选”；全市场筛选通常需要数分钟到数十分钟，可随时取消并在之后断点续跑。</p>'; return; }
    var st = job.status, p = job.progress || {};
    var running = st === 'running' || st === 'queued';
    var resumable = st === 'cancelled' || st === 'failed' || st === 'interrupted' || st === 'paused';
    var fillCls = st === 'completed' ? ' done' : (st === 'failed' ? ' fail' : '');
    var h = '<div class="progress-head"><div><strong>筛选任务</strong> <span class="mono">' + esc(job.id) + '</span> ' + (job.market === 'HK' ? '<span class="badge">港股主板</span>' : '<span class="badge">A 股</span>') + ' ' + statusBadge(st) + '</div>';
    h += '<div class="progress-label">' + esc(p.label || '') + '</div></div>';
    h += '<div class="progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + (p.percent || 0) + '"><div class="progress-fill' + fillCls + '" style="width:' + (p.percent || 0) + '%"></div></div>';
    h += '<div class="progress-sub">进度 ' + (p.percent || 0) + '%' + (p.total ? ' · 当前层 ' + (p.current || 0) + '/' + p.total + ' · 剩余 ' + (p.remaining || 0) : '') + ' · 最近更新 ' + esc(fmtTime(job.updatedAt)) + '</div>';
    h += '<ul class="layers">';
    (job.layers || []).forEach(function (l) {
      h += '<li class="' + esc(l.status) + '"><span class="ly-name">' + esc(l.key) + ' ' + esc(l.name) + '</span><span class="ly-meta">' + layerStatusText(l.status) + (l.durationMs != null ? ' · ' + (l.durationMs / 1000).toFixed(1) + 's' : '') + '</span>';
      if (l.input != null || l.output != null) h += '<span class="ly-meta">' + (l.input != null ? l.input : '—') + ' → ' + (l.output != null ? l.output : '—') + '</span>';
      if (l.key === 'L4' && l.progress && l.progress.total) h += '<span class="ly-meta">' + l.progress.current + '/' + l.progress.total + '</span>';
      h += '</li>';
    });
    h += '</ul>';
    var f = job.funnel || {};
    h += '<div class="funnel-cards">';
    [['L0', '股票池'], ['L1', '硬过滤'], ['L2', '财务补齐'], ['L3', '粗评 Top'], ['L4', '深度诊断'], ['L5', '输出 Top']].forEach(function (pair) {
      var k = pair[0], v = '—';
      if (k === 'L0' && f.L0) v = f.L0.count;
      else if (k === 'L1' && f.L1) v = f.L1.count;
      else if (k === 'L2' && f.L2) v = f.L2.matched;
      else if (k === 'L3' && f.L3) v = f.L3.count;
      else if (k === 'L4' && f.L4) v = (f.L4.ok || 0) + '/' + (f.L4.total || 0);
      else if (k === 'L5' && f.L5) v = f.L5.count;
      h += '<div class="funnel-card"><b>' + esc(String(v)) + '</b><span>' + esc(k + ' ' + pair[1]) + '</span></div>';
    });
    h += '</div>';
    var notes = [];
    if (f.L0 && f.L0.note) notes.push('L0：' + f.L0.note + (f.L0.splitRequests ? '（自动拆分 ' + f.L0.splitRequests + ' 次' + (f.L0.capped100 ? '，命中 100 行截断' : '') + '）' : '（未触发 100 行截断；分页正常）'));
    if (f.L1 && f.L1.note) notes.push('L1：' + f.L1.note + (f.L1.removed ? ' 剔除明细：' + JSON.stringify(f.L1.removed) : ''));
    if (f.L2 && f.L2.note) notes.push('L2：' + f.L2.note);
    if (f.L3 && f.L3.note) notes.push('L3：' + f.L3.note);
    if (f.L4 && f.L4.total != null) notes.push('L4：完成 ' + f.L4.done + '/' + f.L4.total + '，可评分 ' + (f.L4.ok || 0) + '，R0 否决 ' + (f.L4.vetoed || 0) + '，失败 ' + (f.L4.errors || 0));
    if (f.L5 && f.L5.note) notes.push('L5：' + f.L5.note);
    if (job.l0l3At) notes.push('L0–L3 生成时间：' + fmtTime(job.l0l3At) + '（缓存 24 小时）');
    (job.notes || []).slice(-4).forEach(function (n) { notes.push('备注：' + n); });
    if (notes.length) h += '<div class="layer-notes">' + notes.map(function (n) { return '<div>' + esc(n) + '</div>'; }).join('') + '</div>';
    if (job.error) h += '<div class="alert" style="margin-top:10px;margin-bottom:0">' + esc(job.error.stage ? '[' + job.error.stage + '] ' : '') + esc(job.error.message || '') + '</div>';
    h += '<div class="toolbar" style="margin-top:12px;margin-bottom:0">';
    if (running) h += '<button type="button" class="btn danger small" data-screen-action="cancel">取消任务</button>';
    if (resumable) h += '<button type="button" class="btn primary small" data-screen-action="resume">断点续跑</button>';
    h += '<button type="button" class="btn small" data-screen-action="refresh">刷新状态</button>';
    if (st === 'completed') h += '<button type="button" class="btn small" data-screen-action="result">刷新结果</button>';
    h += '<span class="hint">任务状态持续落盘，页面隐藏或服务重启后可从已完成处续跑。</span></div>';
    host.innerHTML = h;
  }

  async function refreshScreenJob() {
    var id = state.screen.jobId;
    if (!id) return;
    try {
      var data = await api('/api/screen/status?id=' + encodeURIComponent(id));
      var job = data.job;
      if (!job) { setStatus('screen-error', ''); return; }
      state.screen.job = job;
      renderScreenProgress(job);
      if (job.status === 'completed') {
        await loadScreenResult(id);
      } else if (job.status === 'running' || job.status === 'queued') {
        schedulePoll();
      } else if (job.status === 'failed' || job.status === 'cancelled' || job.status === 'interrupted') {
        await loadScreenResult(id);
      }
    } catch (e) {
      showError('screen-error', '获取任务状态失败：' + (e.message || e));
    }
  }

  async function loadScreenResult(id) {
    try {
      var data = await api('/api/screen/result?id=' + encodeURIComponent(id));
      state.screen.result = data.job;
      state.lastScreenJob = data.job;
      renderScreenResult(data.job);
    } catch (e) {
      showError('screen-error', '获取筛选结果失败：' + (e.message || e));
    }
  }

  function sortRows(rows) {
    var key = state.screen.sortKey, dir = state.screen.sortDir;
    return rows.slice().sort(function (a, b) {
      var va = a[key], vb = b[key];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va).localeCompare(String(vb)) * dir;
    });
  }

  function renderScreenResult(job) {
    var host = $('screen-result');
    if (!job) { host.innerHTML = ''; return; }
    if (!job.result) {
      host.innerHTML = '<div class="empty-state">尚无 L5 结果。' + (job.status === 'cancelled' || job.status === 'failed' || job.status === 'interrupted' ? '任务尚未完成，可点击“断点续跑”继续。' : '筛选完成后将在此显示 Top 结果。') + '</div>';
      return;
    }
    var res = job.result;
    var all = res.l4 || [];
    var cats = {};
    all.forEach(function (x) { if (x.categoryName) cats[x.categoryName] = true; });
    var html = '<div class="section-title"><h3>' + (job.market === 'HK' ? '港股' : 'A 股') + '筛选结果 · Top ' + (res.top || []).length + '</h3><span class="hint">生成时间 ' + esc(fmtTime(res.generatedAt)) + ' · 阈值未经回测校准</span></div>';
    html += '<p class="small-note">漏斗：' + ['L0 ' + (res.counts.l0 == null ? '—' : res.counts.l0), 'L1 ' + (res.counts.l1 == null ? '—' : res.counts.l1), 'L2 匹配 ' + (res.counts.l2 == null ? '—' : res.counts.l2), 'L3 Top ' + (res.counts.l3 == null ? '—' : res.counts.l3), 'L4 完成 ' + res.counts.l4, '可评分 ' + res.counts.l4Eligible, 'L5 Top ' + res.counts.l5].join(' → ') + '。筛选分数仅用于排序，结论以完整诊断（L4）为准。</p>';
    html += '<div class="toolbar"><label>分类筛选 <select id="scr-filter-cat"><option value="">全部</option>';
    Object.keys(cats).forEach(function (c) { html += '<option value="' + esc(c) + '"' + (state.screen.filterCategory === c ? ' selected' : '') + '>' + esc(c) + '</option>'; });
    html += '</select></label><label>名称/代码 <input type="search" id="scr-filter-text" value="' + esc(state.screen.filterText) + '" placeholder="过滤代码或名称"></label>';
    html += '<label class="checkbox"><input type="checkbox" id="scr-show-all"' + (state.screen.showAll ? ' checked' : '') + '> 显示全部 L4 标的（含 R0 否决与失败）</label>';
    html += '<span class="hint">点击表头可排序；点击代码/名称进入个股诊断。</span></div>';
    var rows = state.screen.showAll ? all : (res.top || []);
    if (state.screen.filterCategory) rows = rows.filter(function (x) { return x.categoryName === state.screen.filterCategory; });
    if (state.screen.filterText) {
      var q = state.screen.filterText.toLowerCase();
      rows = rows.filter(function (x) { return String(x.code || '').toLowerCase().indexOf(q) >= 0 || String(x.name || '').toLowerCase().indexOf(q) >= 0; });
    }
    rows = sortRows(rows);
    var cols = [
      ['rank', '排名', 'num'], ['code', '代码 / 名称', ''], ['categoryName', '分类', ''], ['total', '总分', 'num'], ['conclusion', '结论', ''], ['health', '健康分', 'num'],
      ['pe', 'PE', 'num'], ['pb', 'PB', 'num'], ['divYield', '股息率%', 'num'], ['marketCapYi', '市值(亿)', 'num'], ['coarseScore', '粗筛分', 'num'], ['signal', '信号', ''], ['meta', '诊断', ''],
      ['status', '状态', '']
    ];
    html += '<div class="table-scroll"><table class="data sortable"><thead><tr>';
    cols.forEach(function (c) {
      var sortable = ['rank', 'total', 'health', 'pe', 'pb', 'divYield', 'marketCapYi', 'coarseScore'].indexOf(c[0]) >= 0;
      var arrow = state.screen.sortKey === c[0] ? (state.screen.sortDir > 0 ? ' ▲' : ' ▼') : '';
      html += '<th' + (c[2] ? ' class="num"' : '') + (sortable ? ' data-sort="' + c[0] + '" title="点击排序"' : '') + '>' + esc(c[1]) + arrow + '</th>';
    });
    html += '</tr></thead><tbody>';
    if (!rows.length) html += '<tr><td colspan="' + cols.length + '" class="empty-state">没有符合条件的标的</td></tr>';
    rows.forEach(function (x, idx) {
      var signal = x.status === 'ok' ? (x.buyTriggered ? '<span class="badge green">买入</span>' : '') + (x.sellTriggered ? '<span class="badge red">卖出</span>' : '') + (!x.buyTriggered && !x.sellTriggered ? '<span class="hint">—</span>' : '') : '—';
      html += '<tr>';
      html += '<td class="num">' + (x.rank != null ? x.rank : (idx + 1)) + '</td>';
      html += '<td><button type="button" class="chip" data-diag-code="' + esc(x.code) + '" title="打开个股诊断">' + esc(x.code) + '</button> <span>' + esc(x.name || '') + '</span></td>';
      html += '<td>' + (x.categoryName ? esc(x.categoryName) + '<span class="src-tag">' + esc(x.categoryRule || '') + '</span>' : '<span class="na">—</span>') + '</td>';
      html += '<td class="num"><strong>' + (isNum(x.total) ? x.total.toFixed(1) : '—') + '</strong></td>';
      html += '<td>' + esc(x.conclusion || '—') + '</td>';
      html += '<td class="num">' + (isNum(x.health) ? x.health.toFixed(0) : '—') + '</td>';
      html += '<td class="num">' + (isNum(x.pe) ? x.pe.toFixed(2) : '—') + '</td>';
      html += '<td class="num">' + (isNum(x.pb) ? x.pb.toFixed(2) : '—') + '</td>';
      html += '<td class="num">' + (isNum(x.divYield) ? x.divYield.toFixed(2) : '—') + '</td>';
      html += '<td class="num">' + (isNum(x.marketCapYi) ? x.marketCapYi.toFixed(1) : '—') + '</td>';
      html += '<td class="num">' + (isNum(x.coarseScore) ? x.coarseScore.toFixed(1) : '—') + '</td>';
      html += '<td>' + signal + '</td>';
      html += '<td>' + (x.cached ? '缓存' : (x.durationMs != null ? (x.durationMs / 1000).toFixed(1) + 's' : '—')) + '</td>';
      html += '<td>' + (x.status === 'ok' ? '<span class="badge green">已评分</span>' : (x.status === 'vetoed' ? '<span class="badge red">R0 否决</span><span class="src-tag">' + esc((x.veto || []).join('；')) + '</span>' : '<span class="badge red">失败</span><span class="src-tag">' + esc(x.error || '') + '</span>')) + '</td>';
      html += '</tr>';
    });
    html += '</tbody></table></div>';
    html += '<div class="layers" style="margin-top:10px">';
    (job.layers || []).forEach(function (l) { html += '<li class="' + esc(l.status) + '"><span class="ly-name">' + esc(l.key + ' ' + l.name) + '</span><span class="ly-meta">' + layerStatusText(l.status) + (l.durationMs != null ? ' · ' + (l.durationMs / 1000).toFixed(1) + 's' : '') + '</span></li>'; });
    html += '</div>';
    (res.notes || []).slice(-6).forEach(function (n) { html += '<p class="small-note">备注：' + esc(n) + '</p>'; });
    html += '<p class="small-note"><strong>阈值未经回测校准；本筛选结果不构成投资建议。</strong>粗筛分数仅用于 L3 排序（不含 3 年 CAGR），L4 为完整诊断；点击代码进入单票诊断查看可解释文本与风险提示。</p>';
    host.innerHTML = html;
  }

  $('screen-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    showError('screen-error', '');
    var btn = $('sc-start'); btn.disabled = true;
    try {
      var params = readScreenParams();
      if (!isFinite(params.minMarketCapYi) || params.minMarketCapYi < 0) throw new Error('市值下限无效');
      var data = await api('/api/screen/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ market: state.screen.market, params: params }) });
      state.screen.jobId = data.job.id;
      state.screen.result = null;
      state.screen.job = data.job;
      state.screen.showAll = false; state.screen.filterCategory = ''; state.screen.filterText = '';
      renderScreenProgress(data.job);
      $('screen-result').innerHTML = '';
      saveView();
      schedulePoll();
    } catch (e) {
      showError('screen-error', '启动筛选失败：' + (e.message || e));
    } finally { btn.disabled = false; }
  });

  $('screen-progress').addEventListener('click', async function (ev) {
    var btn = ev.target.closest('[data-screen-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-screen-action');
    var id = state.screen.jobId;
    if (!id) return;
    showError('screen-error', '');
    try {
      if (action === 'cancel') {
        await api('/api/screen/cancel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: id }) });
        stopPolling();
        setTimeout(refreshScreenJob, 600);
      } else if (action === 'resume') {
        await api('/api/screen/resume', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: id }) });
        refreshScreenJob();
      } else if (action === 'refresh') {
        refreshScreenJob();
      } else if (action === 'result') {
        loadScreenResult(id);
      }
    } catch (e) { showError('screen-error', '操作失败：' + (e.message || e)); }
  });

  $('screen-result').addEventListener('click', function (ev) {
    var sortTh = ev.target.closest('th[data-sort]');
    if (sortTh && state.screen.result) {
      var k = sortTh.getAttribute('data-sort');
      if (state.screen.sortKey === k) state.screen.sortDir = -state.screen.sortDir; else { state.screen.sortKey = k; state.screen.sortDir = -1; }
      renderScreenResult(state.screen.result); saveView(); return;
    }
    var codeBtn = ev.target.closest('[data-diag-code]');
    if (codeBtn) {
      var code = codeBtn.getAttribute('data-diag-code');
      switchTab('diagnose');
      $('diag-input').value = code; $('diag-refresh').checked = false;
      runDiagnose(code, false);
    }
  });
  $('screen-result').addEventListener('change', function (ev) {
    if (ev.target.id === 'scr-filter-cat') { state.screen.filterCategory = ev.target.value; if (state.screen.result) renderScreenResult(state.screen.result); saveView(); }
    if (ev.target.id === 'scr-show-all') { state.screen.showAll = ev.target.checked; if (state.screen.result) renderScreenResult(state.screen.result); saveView(); }
  });
  $('screen-result').addEventListener('input', function (ev) {
    if (ev.target.id === 'scr-filter-text') { state.screen.filterText = ev.target.value; if (state.screen.result) { var pos = ev.target.selectionStart; renderScreenResult(state.screen.result); var el = $('scr-filter-text'); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (e) {} } } saveView(); }
  });

  // ---------------- Sources ----------------
  function sourceState(row) {
    if (row.configured === false) return '<span class="badge red">未配置</span>';
    if (row.probe) return row.probe.ok ? '<span class="badge green">可用</span>' : '<span class="badge red">失败</span>';
    if (row.lastCall) return row.lastCall.ok ? '<span class="badge green">最近成功</span>' : '<span class="badge red">最近失败</span>';
    if (row.configured === true && /公开源/.test(row.role || '')) return '<span class="badge green">公开接口</span>';
    return '<span class="badge grey">未探测</span>';
  }
  function probeButtonId(row) {
    var map = { hithink: 'hithink', tdx: 'tdx', eastmoney_value: 'eastmoney', eastmoney_perf: 'eastmoney_perf', eastmoney_hk_f10: 'eastmoney_hk_f10', tencent_quote: 'tencent_quote', tencent_kline: 'tencent_kline', sina_hk_list: 'sina_hk_list', fx: 'fx', fx_sina: 'fx_sina', wind: 'wind', tushare: 'tushare' };
    return map[row.id] || null;
  }

  function renderSources(data) {
    var ch = data.channel || {}, cache = data.cache || {};
    var rows = data.rows || [];
    var hit = rows.find(function (r) { return r.id === 'hithink'; }) || {};
    var top = '<div class="source-top-grid">';
    top += '<div class="card stat-card"><h3>取数通道</h3><div class="stat-big">' + (ch.direct && ch.direct.available ? '直连可用' : 'CLI 回退') + '</div>';
    top += '<div class="stat-line">直连：' + (ch.direct && ch.direct.disabled ? '已禁用（超时/未授权）' : '优先尝试 context.connector') + ' · 直连调用 ' + ((ch.direct && ch.direct.calls) || 0) + ' 次 · 失败 ' + ((ch.direct && ch.direct.failures) || 0) + '</div>';
    top += '<div class="stat-line">CLI：调用 ' + ((ch.cli && ch.cli.calls) || 0) + ' 次 · 并发上限 ' + (ch.concurrencyLimit || 2) + '</div>';
    if (ch.direct && ch.direct.lastError) top += '<div class="stat-line">直连最近错误：' + esc(String(ch.direct.lastError).slice(0, 160)) + '</div>';
    if (ch.cli && ch.cli.launch && ch.cli.launch.cmdPath) top += '<div class="stat-line">CLI 启动器已解析（mcode-tools）</div>';
    top += '</div>';
    top += '<div class="card stat-card"><h3>同花顺官方金融数据 REST（A 股主源）</h3><div class="stat-big">' + (hit.configured ? 'Key 已配置' : '缺少 API Key') + '</div><div class="stat-line">' + esc(hit.configNote || '') + '</div>';
    if (hit.probe) top += '<div class="stat-line">最近探测（' + esc(fmtTime(hit.probe.at)) + '）：' + esc(hit.probe.summary || '') + '</div>';
    top += '<div class="stat-line">接入：' + esc(hit.mode || '') + ' · ' + esc(hit.keyNote || '') + '</div></div>';
    top += '<div class="card stat-card"><h3>缓存与任务</h3><div class="stat-big">诊断缓存 ' + (cache.diagnoseCacheCount || 0) + ' 个</div><div class="stat-line">筛选任务 ' + (cache.screenJobs || 0) + ' 个 · L0–L3 缓存 24 小时 · 诊断缓存 7 天</div>';
    top += '<div class="stat-line">最近任务：' + ((cache.latestJobs || []).slice(0, 3).map(function (j) { return esc(j.id + '（' + j.status + '）'); }).join('、') || '无') + '</div></div>';
    top += '</div>';

    var body = '<div class="card"><div class="section-title"><h3>数据源清单与最近调用</h3><span class="hint">更新时间 ' + esc(fmtTime(data.generatedAt)) + '</span></div><div class="table-scroll"><table class="data"><thead><tr><th>数据源</th><th>角色</th><th>接入方式</th><th>状态</th><th>探测结果</th><th>最近调用</th><th>操作</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      var lc = r.lastCall;
      var pb = probeButtonId(r);
      body += '<tr><td><strong>' + esc(r.name) + '</strong><span class="src-tag">' + esc(r.id) + '</span></td><td>' + esc(r.role || '') + '</td><td>' + esc(r.mode || '') + '</td><td>' + sourceState(r) + (r.configured === false ? '<span class="src-tag">' + esc(r.configNote || '') + '</span>' : '') + '</td>';
      body += '<td>' + (r.probe ? esc(fmtTime(r.probe.at)) + '<span class="src-tag">' + esc(r.probe.summary || '') + '</span>' : '<span class="na">尚未探测</span>') + '</td>';
      body += '<td>' + (lc ? (lc.ok ? '<span class="badge green">成功</span>' : '<span class="badge red">失败</span>') + '<span class="src-tag">' + esc(fmtTime(lc.at)) + ' · ' + (lc.durationMs != null ? lc.durationMs + ' ms' : '—') + (lc.avgDurationMs != null ? ' · 平均 ' + lc.avgDurationMs + ' ms' : '') + ' · 共 ' + lc.okCount + ' 成功 / ' + lc.failCount + ' 失败</span>' + (lc.error && !lc.ok ? '<span class="src-tag log-error">' + esc((lc.error.code || '') + ' ' + (lc.error.message || '')).slice(0, 160) + '</span>' : '') : '<span class="na">暂无调用记录</span>') + '</td>';
      body += '<td>' + (pb ? '<button type="button" class="btn small" data-probe="' + esc(pb) + '">探测</button>' : '<span class="na">—</span>') + '</td></tr>';
    });
    body += '</tbody></table></div>';
    body += '<div class="layer-notes"><div>说明：同花顺官方公开 REST 目前只有最新估值快照（无历史估值序列），A 股 5 年估值分位仍用东方财富日频估值自算；通达信负责港股三大报表、A 股独有科目（存货/固定资产/长期股权投资/投资性房地产/流动负债/归母权益/应收票据及应收账款/股本/分红）与名称检索。</div>';
    body += '<div>Wind 为备选增强（当前积分不足时不阻塞）；Tushare 目录可见、实测 3 个接口调用均被 provider 拒绝（latency_ms=0），未在 manifest 声明、未启用；同花顺 iFinD 插件仅作备选单票补字段，不参与批量与主链路。</div></div></div>';

    if (data.importedSnapshot) {
      var s = data.importedSnapshot;
      body += '<div class="card"><div class="section-title"><h3>已导入快照</h3></div><div class="snapshot-box">导出时间：' + esc(fmtTime(s.exportedAt)) + ' · 导入时间：' + esc(fmtTime(s.importedAt)) + ' · 版本：' + esc(s.version || '—') + ' · 摘要：' + esc(JSON.stringify(s.summary || {})) + '</div></div>';
    }

    body += '<div class="card"><div class="section-title"><h3>最近调用日志</h3><span class="hint">最多保留 120 条，展示最近 20 条</span></div><div class="table-scroll"><table class="data"><thead><tr><th>时间</th><th>来源</th><th>动作</th><th>通道</th><th>结果</th><th>耗时</th><th>错误</th></tr></thead><tbody>';
    var logs = (data.logs || []).slice(0, 20);
    if (!logs.length) body += '<tr><td colspan="7" class="empty-state">暂无调用日志；执行一次诊断或探测后生成。</td></tr>';
    logs.forEach(function (l) {
      body += '<tr><td>' + esc(fmtTime(l.ts)) + '</td><td class="mono">' + esc(l.source || '') + '</td><td>' + esc(l.action || l.tool || '') + '</td><td>' + esc(l.channel || '—') + '</td><td>' + (l.ok ? '<span class="badge green">成功</span>' : '<span class="badge red">失败</span>') + '</td><td class="num">' + (l.durationMs != null ? l.durationMs + ' ms' : '—') + '</td><td>' + (l.error ? '<span class="log-error">' + esc((l.error.code || '') + ' ' + (l.error.message || '')).slice(0, 200) + '</span>' : '—') + '</td></tr>';
    });
    body += '</tbody></table></div></div>';
    body += '<div class="card"><p class="small-note"><strong>阈值未经回测校准；本系统不构成投资建议。</strong>数据来自第三方接口与数据插件，可能存在延迟、错误或口径差异；缓存时间与最近调用耗时见上表。</p></div>';

    $('source-top').innerHTML = top;
    $('source-body').innerHTML = body;
  }

  async function loadSources() {
    showError('source-error', '');
    try {
      var data = await api('/api/sources/status');
      state.sources = data; state.sourcesLoaded = true;
      renderSources(data);
    } catch (e) { showError('source-error', '加载数据源状态失败：' + (e.message || e)); }
  }

  $('src-refresh').addEventListener('click', loadSources);
  $('source-body').addEventListener('click', async function (ev) {
    var btn = ev.target.closest('[data-probe]');
    if (!btn) return;
    var src = btn.getAttribute('data-probe');
    btn.disabled = true;
    $('src-action-msg').textContent = '正在探测 ' + src + '…';
    try {
      var data = await api('/api/sources/probe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: src }) });
      $('src-action-msg').textContent = '探测完成：' + (data.probe.summary || src);
      await loadSources();
    } catch (e) { showError('source-error', '探测失败：' + (e.message || e)); }
    finally { btn.disabled = false; }
  });
  $('src-probe-core').addEventListener('click', async function () {
    var btn = $('src-probe-core'); btn.disabled = true;
    var list = ['hithink', 'tdx', 'eastmoney', 'eastmoney_perf', 'eastmoney_hk_f10', 'tencent_quote', 'tencent_kline', 'sina_hk_list', 'fx'];
    try {
      for (var i = 0; i < list.length; i += 1) {
        $('src-action-msg').textContent = '探测 ' + (i + 1) + '/' + list.length + '：' + list[i] + '…';
        try { await api('/api/sources/probe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: list[i] }) }); } catch (e) { /* 单个失败继续 */ }
      }
      $('src-action-msg').textContent = '核心源探测完成';
      await loadSources();
    } finally { btn.disabled = false; }
  });
  $('src-export').addEventListener('click', async function () {
    try {
      var res = await fetch('/api/status/export');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var blob = await res.blob();
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = 'peter-lynch-source-status-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      $('src-action-msg').textContent = '已导出状态快照';
    } catch (e) { showError('source-error', '导出失败：' + (e.message || e)); }
  });
  $('src-import-file').addEventListener('change', async function (ev) {
    var f = ev.target.files && ev.target.files[0];
    if (!f) return;
    showError('source-error', '');
    try {
      var text = await f.text();
      var snap = JSON.parse(text);
      var data = await api('/api/status/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ snapshot: snap }) });
      $('src-action-msg').textContent = '已导入快照（' + fmtTime(data.importedAt) + '）';
      await loadSources();
    } catch (e) { showError('source-error', '导入失败：' + (e.message || e)); }
    finally { ev.target.value = ''; }
  });

  // ---------------- Init ----------------
  async function init() {
    var v = loadView();
    if (v) {
      if (v.diagInput) $('diag-input').value = v.diagInput;
      if (v.diagRefresh) $('diag-refresh').checked = true;
      if (v.screen) {
        state.screen.jobId = v.screen.jobId || null;
        state.screen.sortKey = v.screen.sortKey || 'total'; state.screen.sortDir = v.screen.sortDir || -1;
        state.screen.showAll = !!v.screen.showAll;
        setScreenMarket(v.screen.market === 'HK' ? 'HK' : 'A', true);
        if (v.screen.params) {
          if (isFinite(v.screen.params.minMarketCapYi)) $('sc-mincap').value = v.screen.params.minMarketCapYi;
          if (isFinite(v.screen.params.l3TopN)) $('sc-l3').value = v.screen.params.l3TopN;
          if (isFinite(v.screen.params.l4Limit)) $('sc-l4').value = v.screen.params.l4Limit;
          if (isFinite(v.screen.params.l5TopN)) $('sc-l5').value = v.screen.params.l5TopN;
          $('sc-refresh').checked = !!v.screen.params.forceRefreshL0L3;
          $('sc-force').checked = !!v.screen.params.forceDiagnose;
        }
      }
      if (v.tab) switchTab(v.tab);
    } else {
      renderScreenProgress(null);
    }
    try {
      var h = await api('/api/health');
      state.health = h;
      if (h.app && h.app.thresholdNote) $('threshold-badge').textContent = h.app.thresholdNote;
      if (h.screenDefaults) {
        if (!$('sc-mincap').value) $('sc-mincap').value = state.screen.market === 'HK' ? h.screenDefaults.minCapHKYi : h.screenDefaults.minCapAYi;
      }
    } catch (e) { /* 健康检查失败不阻塞页面 */ }
    if (state.screen.jobId) refreshScreenJob(); else if (state.tab === 'screen') renderScreenProgress(null);
    if (state.tab === 'sources') loadSources();
    // 恢复上次诊断：命中缓存立即回显
    if (state.tab === 'diagnose' && state.diagInput && !state.lastResult) {
      runDiagnose(state.diagInput, false).catch(function () {});
    }
  }
  init();
})();
