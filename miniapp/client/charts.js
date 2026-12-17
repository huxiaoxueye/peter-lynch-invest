(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; });
  }
  function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
  function fmt(v, d) { return isNum(v) ? v.toFixed(d == null ? 2 : d) : '数据源不提供'; }
  function el(tag, attrs, children) {
    var node = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]); });
    if (children) (Array.isArray(children) ? children : [children]).forEach(function (c) {
      if (c == null) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }
  function clear(host) { while (host.firstChild) host.removeChild(host.firstChild); }
  function empty(host, text) { clear(host); var d = document.createElement('div'); d.className = 'chart-empty'; d.textContent = text || '数据源不提供'; host.appendChild(d); }

  function scoreColor(score) {
    if (!isNum(score)) return '#8a96a5';
    if (score >= 75) return '#157a55';
    if (score >= 60) return '#1f5fbf';
    if (score >= 45) return '#9a6700';
    return '#b42318';
  }

  function renderGauge(host, score, caption) {
    clear(host);
    if (!isNum(score)) { empty(host, caption || '不计算总分'); return; }
    var size = 132, r = 52, cx = 66, cy = 66, c = 2 * Math.PI * r;
    var pct = Math.max(0, Math.min(100, score)) / 100;
    var svg = el('svg', { viewBox: '0 0 ' + size + ' ' + size, width: size, height: size, role: 'img', 'aria-label': '总分 ' + score.toFixed(1) + ' / 100' });
    svg.appendChild(el('circle', { cx: cx, cy: cy, r: r, fill: 'none', stroke: '#e6ebf1', 'stroke-width': 11 }));
    svg.appendChild(el('circle', { cx: cx, cy: cy, r: r, fill: 'none', stroke: scoreColor(score), 'stroke-width': 11, 'stroke-linecap': 'round', 'stroke-dasharray': (c * pct).toFixed(2) + ' ' + c.toFixed(2), transform: 'rotate(-90 ' + cx + ' ' + cy + ')' }));
    svg.appendChild(el('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', 'font-size': 28, 'font-weight': 700, fill: '#1b2430' }, score.toFixed(1)));
    svg.appendChild(el('text', { x: cx, y: cy + 21, 'text-anchor': 'middle', 'font-size': 11, fill: '#5f6b7a' }, '总分 / 100'));
    host.appendChild(svg);
  }

  function renderRadar(host, radar) {
    clear(host);
    if (!radar || typeof radar !== 'object') { empty(host); return; }
    var defs = [
      ['valuation', '估值'], ['category', '分类'], ['health', '健康'], ['cashQuality', '现金流质量'], ['debtSafety', '负债安全']
    ];
    var keys = defs.map(function (d) { return d[0]; });
    if (!keys.some(function (k) { return isNum(radar[k]); })) { empty(host); return; }
    var W = 320, H = 250, cx = 160, cy = 122, R = 82;
    var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, role: 'img', 'aria-label': '五维雷达图' });
    function pt(i, frac) {
      var ang = -Math.PI / 2 + (i * 2 * Math.PI / defs.length);
      return [cx + Math.cos(ang) * R * frac, cy + Math.sin(ang) * R * frac];
    }
    [0.2, 0.4, 0.6, 0.8, 1].forEach(function (f) {
      var pts = defs.map(function (_, i) { return pt(i, f).map(function (n) { return n.toFixed(1); }).join(','); }).join(' ');
      svg.appendChild(el('polygon', { points: pts, fill: 'none', stroke: f === 1 ? '#c3ccd6' : '#e5e9ee', 'stroke-width': 1 }));
    });
    defs.forEach(function (d, i) {
      var p = pt(i, 1);
      svg.appendChild(el('line', { x1: cx, y1: cy, x2: p[0].toFixed(1), y2: p[1].toFixed(1), stroke: '#dfe4ea', 'stroke-width': 1 }));
      var lp = pt(i, 1.22);
      var label = d[1] + (isNum(radar[d[0]]) ? ' ' + Math.round(radar[d[0]]) : ' —');
      svg.appendChild(el('text', { x: lp[0].toFixed(1), y: (lp[1] + 4).toFixed(1), 'text-anchor': lp[0] > cx + 4 ? 'start' : (lp[0] < cx - 4 ? 'end' : 'middle'), 'font-size': 11.5, fill: '#3c4857' }, label));
    });
    var dataPts = defs.map(function (d, i) { var v = isNum(radar[d[0]]) ? Math.max(0, Math.min(100, radar[d[0]])) : 0; return pt(i, v / 100); });
    svg.appendChild(el('polygon', { points: dataPts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' '), fill: 'rgba(31,95,191,0.18)', stroke: '#1f5fbf', 'stroke-width': 2 }));
    dataPts.forEach(function (p, i) {
      if (!isNum(radar[defs[i][0]])) return;
      svg.appendChild(el('circle', { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 3, fill: '#1f5fbf' }));
    });
    host.appendChild(svg);
  }

  function renderPercentileBars(host, items) {
    clear(host);
    var rows = items || [];
    var W = 480, rowH = 34, H = rows.length * rowH + 24, L = 78, R = 432;
    var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', style: 'max-width:560px', role: 'img', 'aria-label': '5 年估值分位' });
    for (var t = 0; t <= 100; t += 20) {
      var x = L + (R - L) * t / 100;
      svg.appendChild(el('line', { x1: x, y1: 14, x2: x, y2: 14 + rows.length * rowH, stroke: '#e5e9ee', 'stroke-width': 1 }));
      svg.appendChild(el('text', { x: x, y: 10, 'text-anchor': 'middle', 'font-size': 10, fill: '#8a96a5' }, t + '%'));
    }
    rows.forEach(function (it, idx) {
      var y = 20 + idx * rowH;
      svg.appendChild(el('text', { x: 0, y: y + 17, 'font-size': 12.5, fill: '#1b2430' }, it.label));
      svg.appendChild(el('rect', { x: L, y: y + 6, width: R - L, height: 14, rx: 3, fill: '#eef1f4' }));
      if (isNum(it.value)) {
        var v = Math.max(0, Math.min(100, it.value));
        var w = Math.max(2, (R - L) * v / 100);
        var color = v <= 30 ? '#157a55' : (v <= 60 ? '#1f5fbf' : (v <= 80 ? '#9a6700' : '#b42318'));
        svg.appendChild(el('rect', { x: L, y: y + 6, width: w, height: 14, rx: 3, fill: color }));
        svg.appendChild(el('text', { x: R + 8, y: y + 17, 'font-size': 12, 'font-weight': 600, fill: '#1b2430' }, v.toFixed(1) + '%'));
      } else {
        svg.appendChild(el('line', { x1: L, y1: y + 13, x2: R, y2: y + 13, stroke: '#b8c2cc', 'stroke-width': 1, 'stroke-dasharray': '4 4' }));
        svg.appendChild(el('text', { x: R + 8, y: y + 17, 'font-size': 11.5, fill: '#8a96a5' }, '数据源不提供'));
      }
    });
    host.appendChild(svg);
  }

  function renderIncBars(host, series) {
    clear(host);
    var data = (series || []).filter(function (x) { return x && (isNum(x.revenue) || isNum(x.netProfit) || isNum(x.ocf)); });
    if (!data.length) { empty(host); return; }
    var W = 560, H = 270, L = 58, R = 548, T = 18, B = 228;
    var vals = [];
    data.forEach(function (x) { [x.revenue, x.netProfit, x.ocf].forEach(function (v) { if (isNum(v)) vals.push(Math.abs(v)); }); });
    var maxV = Math.max.apply(null, vals);
    if (!maxV || !isFinite(maxV)) { empty(host); return; }
    var mag = Math.pow(10, Math.floor(Math.log10(maxV)));
    var top = Math.ceil(maxV / (mag / 2)) * (mag / 2);
    var step = top / 4;
    var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', style: 'max-width:640px', role: 'img', 'aria-label': '近 6 期营收、归母净利与经营现金流' });
    for (var g = 0; g <= 4; g += 1) {
      var val = step * g, y = B - (B - T) * (g / 4);
      svg.appendChild(el('line', { x1: L, y1: y, x2: R, y2: y, stroke: '#e5e9ee', 'stroke-width': 1 }));
      svg.appendChild(el('text', { x: L - 6, y: y + 3, 'text-anchor': 'end', 'font-size': 10, fill: '#8a96a5' }, (val / 1e8).toFixed(val >= 1e10 ? 0 : 1) + '亿'));
    }
    var groupW = (R - L) / data.length;
    var barW = Math.min(14, (groupW - 16) / 3);
    var colors = { revenue: '#1f5fbf', netProfit: '#157a55', ocf: '#c98a00' };
    data.forEach(function (d, i) {
      var gx = L + groupW * i + groupW / 2;
      var seriesKeys = ['revenue', 'netProfit', 'ocf'];
      seriesKeys.forEach(function (k, j) {
        var v = d[k];
        var bx = gx + (j - 1.5) * (barW + 3);
        if (isNum(v)) {
          var h = Math.max(1, (B - T) * Math.abs(v) / top);
          var rect = el('rect', { x: bx.toFixed(1), y: (B - h).toFixed(1), width: barW.toFixed(1), height: h.toFixed(1), rx: 1.5, fill: colors[k] });
          var names = { revenue: '营业总收入', netProfit: '归母净利润', ocf: '经营活动现金流净额' };
          rect.appendChild(el('title', null, (d.label || d.date || '') + ' ' + names[k] + ' ' + (v / 1e8).toFixed(2) + ' 亿'));
          svg.appendChild(rect);
        } else {
          svg.appendChild(el('text', { x: bx.toFixed(1), y: B - 3, 'font-size': 9, fill: '#b0bac6' }, 'NA'));
        }
      });
      var lab = String(d.label || d.date || '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(lab)) {
        var mm = lab.slice(5, 7);
        lab = lab.slice(0, 4) + (mm === '03' ? 'Q1' : mm === '06' ? '中报' : mm === '09' ? 'Q3' : '年报');
      }
      svg.appendChild(el('text', { x: gx.toFixed(1), y: B + 16, 'text-anchor': 'middle', 'font-size': 10.5, fill: '#5f6b7a' }, lab));
    });
    svg.appendChild(el('line', { x1: L, y1: B, x2: R, y2: B, stroke: '#b8c2cc', 'stroke-width': 1 }));
    host.appendChild(svg);
    var legend = document.createElement('div');
    legend.className = 'chart-legend';
    legend.innerHTML = '<span><i class="legend-dot" style="background:#1f5fbf"></i>营业总收入</span><span><i class="legend-dot" style="background:#157a55"></i>归母净利润</span><span><i class="legend-dot" style="background:#c98a00"></i>经营活动现金流净额</span><span>单位：亿（报表币种，按报告期累计口径）</span>';
    host.appendChild(legend);
  }

  function renderHealthBars(host, items) {
    clear(host);
    var rows = items || [];
    if (!rows.length) { empty(host); return; }
    var W = 480, rowH = 32, H = rows.length * rowH + 8, L = 128, R = 372;
    var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', style: 'max-width:560px', role: 'img', 'aria-label': '财务健康分项' });
    rows.forEach(function (it, i) {
      var y = 6 + i * rowH;
      svg.appendChild(el('text', { x: 0, y: y + 15, 'font-size': 12, fill: '#1b2430' }, it.label || it.key));
      svg.appendChild(el('rect', { x: L, y: y + 4, width: R - L, height: 13, rx: 3, fill: '#eef1f4' }));
      if (it.available && isNum(it.points)) {
        var frac = it.max ? Math.max(0, Math.min(1, it.points / it.max)) : 0;
        var w = Math.max(frac > 0 ? 2 : 0, (R - L) * frac);
        var col = frac >= 0.75 ? '#157a55' : (frac >= 0.5 ? '#1f5fbf' : (frac > 0 ? '#9a6700' : '#b42318'));
        svg.appendChild(el('rect', { x: L, y: y + 4, width: w.toFixed(1), height: 13, rx: 3, fill: col }));
        svg.appendChild(el('text', { x: R + 8, y: y + 15, 'font-size': 11.5, fill: '#1b2430' }, it.points + '/' + it.max + (it.bandLabel ? ' · ' + it.bandLabel : '')));
      } else {
        svg.appendChild(el('line', { x1: L, y1: y + 10, x2: R, y2: y + 10, stroke: '#b8c2cc', 'stroke-dasharray': '4 4' }));
        svg.appendChild(el('text', { x: R + 8, y: y + 15, 'font-size': 11, fill: '#8a96a5' }, '数据源不提供'));
      }
    });
    host.appendChild(svg);
  }

  window.PLCharts = { renderGauge: renderGauge, renderRadar: renderRadar, renderPercentileBars: renderPercentileBars, renderIncBars: renderIncBars, renderHealthBars: renderHealthBars };
})();
