import { SourceError } from '../http.mjs';
import { extractJsonFromText } from '../util.mjs';

export const TDX_TOOL = 'connector__tdx-finance__tdx_api_data';
export const TDX_LOOKUP_TOOL = 'connector__tdx-finance__tdx_lookup_stock';

function normalizeValue(value) {
  let v = value;
  if (typeof v === 'string') {
    v = extractJsonFromText(v);
  }
  if (Array.isArray(v)) {
    // 有时 CLI 返回 [{type:'text',text:'...'}]
    if (v[0] && typeof v[0].text === 'string') v = extractJsonFromText(v[0].text);
  }
  return v;
}

export function createTdxSource(channel) {
  async function callApi(entry, extra = {}, action = entry) {
    const args = { entry, ...extra };
    const res = await channel.invoke({ source: 'tdx', toolName: TDX_TOOL, args, action });
    const value = normalizeValue(res.value);
    if (!value || typeof value !== 'object') {
      throw new SourceError('通达信返回无法解析', { code: 'TDX_PARSE', source: 'tdx' });
    }
    if (value.ok === false) {
      throw new SourceError('通达信请求失败: ' + (value.message || value.error || 'ok=false'), { code: 'TDX_FAILED', source: 'tdx' });
    }
    const tables = value?.response?.transformed?.tables;
    if (!Array.isArray(tables) || !tables.length) {
      throw new SourceError('通达信返回缺少数据表', { code: 'TDX_NO_TABLE', source: 'tdx' });
    }
    const named = {};
    for (const t of tables) {
      const name = t.name || t.resultSetKey || t.title || 'table';
      named[name] = t.rows || [];
    }
    return { rows: tables[0].rows || [], tables: named, meta: { entry, channel: res.channel, durationMs: res.durationMs } };
  }
  return {
    callApi,
    balanceA: (code) => callApi('TdxShareCW.ph_agf10_cw_zcfzb', { code }, 'tdx_balance_a'),
    incomeA: (code) => callApi('TdxShareCW.ph_agf10_cw_lyb', { fixedTag: '00101', code }, 'tdx_income_a'),
    cashflowA: (code) => callApi('TdxShareCW.ph_agf10_cw_xjllb', { fixedTag: '00101', code }, 'tdx_cashflow_a'),
    dividendA: (code) => callApi('TdxSharePCCW.tdxf10_gg_fhrz', { fixedTag: 'pxmz', code }, 'tdx_dividend_a'),
    sharesA: (code) => callApi('TdxSharePCCW.tdxf10_gg_gbjg', { fixedTag: 'gbjg', code }, 'tdx_shares_a'),
    hkIncome: (code) => callApi('TdxSharePCCW.skef10_hk_cwfx', { fixedTag: '1', code }, 'tdx_hk_income'),
    hkBalance: (code) => callApi('TdxSharePCCW.skef10_hk_cwfx', { fixedTag: '2', code }, 'tdx_hk_balance'),
    hkCashflow: (code) => callApi('TdxSharePCCW.skef10_hk_cwfx', { fixedTag: '3', code }, 'tdx_hk_cashflow'),
    async lookup(query, range = 'AG') {
      const res = await channel.invoke({ source: 'tdx', toolName: TDX_LOOKUP_TOOL, args: { query, range }, action: 'tdx_lookup_stock' });
      let value = res.value;
      if (typeof value === 'string') { try { value = extractJsonFromText(value); } catch {} }
      // 在返回对象中递归查找 retrieved_entities 数组
      const found = [];
      const stack = [value];
      while (stack.length) {
        const cur = stack.pop();
        if (!cur || typeof cur !== 'object') continue;
        if (Array.isArray(cur.retrieved_entities)) { found.push(...cur.retrieved_entities); continue; }
        for (const v of Object.values(cur)) {
          if (typeof v === 'string' && v.includes('retrieved_entities')) {
            try { stack.push(extractJsonFromText(v)); } catch {}
          } else if (v && typeof v === 'object') stack.push(v);
        }
      }
      return found;
    }
  };
}
