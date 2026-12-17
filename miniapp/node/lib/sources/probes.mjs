import { extractJsonFromText, num } from '../util.mjs';

function firstText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((x) => x?.text || '').join('\n');
  if (value && typeof value.text === 'string') return value.text;
  return '';
}

export async function probeTdx(channel, tdx) {
  const t0 = Date.now();
  try {
    const r = await tdx.balanceA('600519');
    return { ok: true, source: 'tdx', summary: '通达信 tdx_api_data 可用；资产负债表示例 600519 返回 ' + r.rows.length + ' 期', rows: r.rows.length, durationMs: Date.now() - t0, channel: r.meta.channel, error: null };
  } catch (e) {
    return { ok: false, source: 'tdx', summary: '通达信调用失败：' + (e?.message || String(e)), durationMs: Date.now() - t0, error: { code: e?.code, message: e?.message } };
  }
}

export async function probeWind(channel) {
  const t0 = Date.now();
  const toolName = 'connector__wind-mcp__market_call_tool';
  const args = { toolName: 'stock_get_company_valuation', arguments: JSON.stringify({ windCode: '600519.SH' }) };
  try {
    const r = await channel.invoke({ source: 'wind', toolName, args, action: 'wind_valuation_probe' });
    const text = firstText(r.value);
    if (/积分|余额不足|quota|额度/i.test(text)) {
      return { ok: false, source: 'wind', summary: 'Wind 可用但额度不足：' + text.slice(0, 160), durationMs: Date.now() - t0, error: { code: 'QUOTA_OR_PERMISSION', message: text.slice(0, 300) } };
    }
    let parsed = r.value;
    if (typeof parsed === 'string') { try { parsed = extractJsonFromText(parsed); } catch {} }
    if (Array.isArray(parsed) && parsed[0]?.text) { try { parsed = JSON.parse(parsed[0].text); } catch {} }
    return { ok: true, source: 'wind', summary: 'Wind 估值接口可用（返回结构化数据）', durationMs: Date.now() - t0, channel: r.channel, parsedKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed).slice(0, 8) : [] };
  } catch (e) {
    return { ok: false, source: 'wind', summary: 'Wind 调用失败：' + (e?.message || String(e)).slice(0, 240), durationMs: Date.now() - t0, error: { code: e?.code, message: e?.message } };
  }
}

export async function probeTushare(channel) {
  const t0 = Date.now();
  const toolName = 'connector__tushare__daily_basic';
  const args = { ts_code: '600519.SH', trade_date: '20261215' };
  try {
    const r = await channel.invoke({ source: 'tushare', toolName, args, action: 'tushare_daily_basic_probe' });
    const text = firstText(r.value);
    if (/connector_tool_error|rejected|error/i.test(text)) {
      return { ok: false, source: 'tushare', summary: 'Tushare 调用被 provider 拒绝：' + text.slice(0, 180), durationMs: Date.now() - t0, channel: r.channel, error: { code: 'PROVIDER_REJECTED', message: text.slice(0, 300) } };
    }
    let parsed = r.value;
    if (typeof parsed === 'string') { try { parsed = extractJsonFromText(parsed); } catch {} }
    const rows = parsed?.data ?? parsed?.result?.data ?? null;
    return { ok: true, source: 'tushare', summary: 'Tushare 调用成功' + (Array.isArray(rows) ? '，返回 ' + rows.length + ' 行' : ''), durationMs: Date.now() - t0, channel: r.channel };
  } catch (e) {
    return { ok: false, source: 'tushare', summary: 'Tushare 调用失败：' + (e?.message || String(e)).slice(0, 240), durationMs: Date.now() - t0, error: { code: e?.code, message: e?.message } };
  }
}
