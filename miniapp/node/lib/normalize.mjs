// 代码归一与输入解析
export function parseCodeInput(rawInput) {
  const raw = String(rawInput ?? '').trim();
  if (!raw) throw new Error('请输入股票代码或名称');
  let s = raw.toUpperCase().replace(/\s+/g, '');
  // 带后缀：600519.SH / 0700.HK / 00700.HK
  let suffix = '';
  const dot = s.match(/^(\d{4,6})\.(SH|SZ|BJ|HK)$/);
  if (dot) { s = dot[1]; suffix = dot[2]; }
  // 前缀：SH600519 / HK00700 / sh600519
  const pre = s.match(/^(SH|SZ|BJ|HK)(\d{4,6})$/);
  if (pre) { suffix = pre[1]; s = pre[2]; }
  if (/^\d{6}$/.test(s)) {
    if (suffix === 'HK') throw new Error('6 位代码不能作为港股代码');
    const isBJ = /^(8|4|92)/.test(s);
    const ex = suffix && suffix !== 'HK' ? suffix : (isBJ ? 'BJ' : (/^(60|68|9)/.test(s) ? 'SH' : 'SZ'));
    if (isBJ && suffix && suffix !== 'BJ') throw new Error('北交所代码与后缀不匹配');
    if (!/^(60|68|00|30|8|4|92)/.test(s)) throw new Error('无法识别的 A 股代码：' + raw);
    return { market: 'A', code: s, exchange: ex, displayCode: s + '.' + ex, sourceInput: raw, fromName: false };
  }
  if (/^\d{4,5}$/.test(s) || (/^\d{4,6}$/.test(s) && suffix === 'HK')) {
    const code = s.padStart(5, '0');
    return { market: 'HK', code, exchange: 'HK', displayCode: code + '.HK', sourceInput: raw, fromName: false };
  }
  return { market: null, code: null, exchange: null, displayCode: null, sourceInput: raw, fromName: true };
}

export function normalizeEntity(entity, fallbackMarket = null) {
  const rawCode = String(entity?.entity_code ?? entity?.code ?? '').replace(/\D/g, '');
  const setcode = String(entity?.entity_setcode ?? entity?.market ?? '').toUpperCase();
  if (/^\d{6}$/.test(rawCode)) {
    const isBJ = /^(8|4|92)/.test(rawCode);
    const ex = /^(SH|SZ|BJ)/.test(setcode) ? setcode.slice(0, 2) : (isBJ ? 'BJ' : (/^(60|68|9)/.test(rawCode) ? 'SH' : 'SZ'));
    return { market: 'A', code: rawCode, exchange: ex, displayCode: rawCode + '.' + ex };
  }
  if (/^\d{1,5}$/.test(rawCode)) {
    const code = rawCode.padStart(5, '0');
    return { market: 'HK', code, exchange: 'HK', displayCode: code + '.HK' };
  }
  return null;
}

export function windStyleHK(code5) { return String(code5).replace(/^0+(?=\d{4})/, '') + '.HK'; }
