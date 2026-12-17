import { sleep, extractJsonFromText } from './util.mjs';
import { TIMEOUTS } from './config.mjs';

export class SourceError extends Error {
  constructor(message, { code = 'SOURCE_ERROR', source = '', retryable = false, detail = '' } = {}) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
    this.source = source;
    this.retryable = retryable;
    this.detail = detail;
  }
}

export async function fetchText(url, { headers = {}, timeoutMs = TIMEOUTS.httpMs, retries = TIMEOUTS.httpRetries, source = 'http', encoding = 'utf-8', binary = false } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', ...headers }, signal: ac.signal });
      clearTimeout(timer);
      if (!res.ok) {
        const retryable = res.status >= 500 || res.status === 429;
        if (retryable && attempt < retries) { await sleep(700 * (attempt + 1)); continue; }
        throw new SourceError('HTTP ' + res.status + ' ' + url.slice(0, 120), { code: 'HTTP_' + res.status, source, retryable });
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const text = new TextDecoder(encoding).decode(buf);
      return { text, buf, status: res.status };
    } catch (e) {
      clearTimeout(timer);
      if (e instanceof SourceError) { if (e.retryable && attempt < retries) { await sleep(700 * (attempt + 1)); continue; } throw e; }
      lastErr = e;
      if (attempt < retries) { await sleep(700 * (attempt + 1)); continue; }
    }
  }
  throw new SourceError('网络请求失败: ' + (lastErr?.message || 'timeout'), { code: 'NETWORK', source, retryable: true });
}

export async function fetchJson(url, opts = {}) {
  const { text } = await fetchText(url, opts);
  try { return extractJsonFromText(text); }
  catch (e) { throw new SourceError('返回不是有效 JSON: ' + (text || '').slice(0, 100), { code: 'BAD_JSON', source: opts.source || 'http', retryable: false }); }
}
