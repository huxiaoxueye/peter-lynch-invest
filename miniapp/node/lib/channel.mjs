import { spawn } from 'node:child_process';
import { readdir, stat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { CONCURRENCY, TIMEOUTS } from './config.mjs';
import { createLimiter, decodeHostValue, extractJsonFromText, sleep } from './util.mjs';

export class ChannelError extends Error {
  constructor(message, { code = 'CHANNEL_ERROR', source = '', retryable = false, detail = '' } = {}) {
    super(message);
    this.name = 'ChannelError';
    this.code = code;
    this.source = source;
    this.retryable = retryable;
    this.detail = detail;
  }
}

const QUOTA_RE = /积分|余额不足|quota|额度|权限|免费试用|entitlement|credit/i;
const AUTH_RE = /未授权|unauthorized|forbidden|授权|登录|token/i;

function classifyError(text = '') {
  const t = String(text);
  if (QUOTA_RE.test(t)) return { code: 'QUOTA_OR_PERMISSION', retryable: false };
  if (AUTH_RE.test(t)) return { code: 'AUTH', retryable: false };
  if (/timeout|timed out|ETIMEDOUT/i.test(t)) return { code: 'TIMEOUT', retryable: true };
  if (/connector_tool_error|provider rejected/i.test(t)) return { code: 'PROVIDER_REJECTED', retryable: false };
  if (/ECONN|ENOTFOUND|EAI_AGAIN|socket|network/i.test(t)) return { code: 'NETWORK', retryable: true };
  return { code: 'PROVIDER_ERROR', retryable: false };
}

function providerOf(source) {
  switch (source) {
    case 'tdx': return 'tdx-finance';
    case 'wind': return 'wind-mcp';
    case 'tushare': return 'tushare';
    case 'ths': return 'thsifind';
    default: return source;
  }
}
function baseName(toolName) {
  const i = toolName.lastIndexOf('__');
  return i >= 0 ? toolName.slice(i + 2) : toolName;
}

async function resolveLauncher() {
  const home = homedir();
  const binDir = join(home, '.minimax', 'bin', 'hosts');
  const candidates = [];
  try {
    const hosts = await readdir(binDir);
    for (const h of hosts) {
      for (const variant of ['mcode-tools-cn.cmd', 'mcode-tools.cmd']) {
        const p = join(binDir, h, variant);
        try { const s = await stat(p); candidates.push({ p, m: s.mtimeMs, variant }); } catch {}
      }
    }
  } catch {}
  candidates.sort((a, b) => b.m - a.m);
  for (const c of candidates) {
    try {
      const cmd = await readFile(c.p, 'utf8');
      const lastLine = cmd.split(/\r?\n/).filter((l) => l.includes('cli.mjs')).pop();
      if (!lastLine) continue;
      const quoted = [...lastLine.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      if (quoted.length < 2) continue;
      const env = {};
      for (const line of cmd.split(/\r?\n/)) {
        const m = line.match(/^set "([A-Z0-9_]+)=(.*)"$/);
        if (m) env[m[1]] = m[2];
      }
      return { cmdPath: c.p, exe: quoted[0], cli: quoted[1], env };
    } catch {}
  }
  // 回退到默认安装位置
  const exe = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'MiniMax Code', 'MiniMax Code.exe');
  const cli = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'MiniMax Code', 'resources', 'resources', 'mcode-tools', 'cli.mjs');
  return { cmdPath: null, exe, cli, env: { MCODE_REGION: 'cn', MCODE_CONFIG_DIR: join(home, '.minimax', 'integrations', 'mcode-tools', 'cn'), MCODE_AUTH_PROVIDER: 'shared-broker' } };
}

export function createChannel({ context, dataDir, store }) {
  const limit = createLimiter(CONCURRENCY.connector);
  const state = {
    directDisabled: false,
    directFailures: 0,
    directLastError: null,
    directLastSuccessAt: null,
    directCalls: 0,
    cliCalls: 0,
    launcher: null,
    launcherLoaded: false,
    log: []
  };
  let argsSeq = 0;

  async function getLauncher() {
    if (!state.launcherLoaded) {
      state.launcher = await resolveLauncher();
      state.launcherLoaded = true;
    }
    return state.launcher;
  }

  function log(entry) {
    state.log.push(entry);
    if (state.log.length > 200) state.log.shift();
  }

  async function tryDirect(provider, toolName, args) {
    if (state.directDisabled || !context?.connector) return null;
    const base = baseName(toolName);
    const withTimeout = (p, ms) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new ChannelError('直连等待超时（授权未确认）', { code: 'DIRECT_TIMEOUT', source: 'direct' })), ms);
      Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
    });
    try {
      const list = await withTimeout(context.connector.list({}), 3500);
      const tool = (list?.tools || []).find((t) => t.provider === provider && (t.name === base || baseName(t.name) === base));
      if (!tool) {
        state.directDisabled = true;
        state.directLastError = '工具清单中未找到 ' + provider + '/' + base;
        return null;
      }
      const callResult = await withTimeout(context.connector.call(tool.toolRef, args), TIMEOUTS.directMs);
      state.directCalls += 1;
      state.directLastSuccessAt = new Date().toISOString();
      const decoded = decodeHostValue(callResult?.value);
      let value = decoded;
      if (typeof decoded === 'string') {
        try { value = extractJsonFromText(decoded); } catch { value = decoded; }
      }
      return { value, invocationId: callResult?.invocationId };
    } catch (e) {
      state.directFailures += 1;
      state.directLastError = (e?.code || '') + ' ' + (e?.message || String(e));
      // 直连超时/无授权：本进程生命周期内不再尝试，直接走 CLI 通道
      state.directDisabled = true;
      return null;
    }
  }

  async function runCli(toolName, args) {
    const launcher = await getLauncher();
    const argsPath = join(dataDir, 'tmp', 'args-' + process.pid + '-' + (++argsSeq) + '.json');
    await writeFile(argsPath, JSON.stringify(args), 'utf8');
    const env = { ...process.env };
    for (const k of ['MAVIS_ACCESS_TOKEN','MAVIS_DATA_DIR','MINIMAX_DATA_DIR','MAVIS_PORT','MAVIS_PROFILE','IS_SANDBOX','MCODE_API_BASE_URL','MCODE_AUTH_BASE_URL','MCODE_CLIENT_ID','MCODE_SCOPE','MCODE_EXTRA_HEADERS']) delete env[k];
    for (const k of Object.keys(env)) if (k.startsWith('__MAVIS_PARENT_') || k.startsWith('__MAVIS_RUNTIME_') || k.startsWith('AGENTARCHON_') || k.startsWith('AGENT_ARCHON_')) delete env[k];
    Object.assign(env, launcher.env || {});
    env.ELECTRON_RUN_AS_NODE = '1';
    const runOnce = (timeoutMs) => new Promise((resolve) => {
      let out = '', err = '';
      let child;
      try {
        child = spawn(launcher.exe, [launcher.cli, 'connector', 'call', toolName, '--args-file', argsPath], { env, windowsHide: true });
      } catch (e) {
        resolve({ code: -1, out: '', err: String(e), spawnError: true });
        return;
      }
      const timer = setTimeout(() => { try { child.kill(); } catch {} resolve({ code: -2, out, err: err + ' [timeout]', timeout: true }); }, timeoutMs);
      child.stdout.on('data', (d) => { out += d.toString('utf8'); });
      child.stderr.on('data', (d) => { err += d.toString('utf8'); });
      child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: err + String(e), spawnError: true }); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    });
    let result;
    for (let attempt = 0; attempt <= TIMEOUTS.cliRetries; attempt += 1) {
      result = await runOnce(TIMEOUTS.cliMs);
      const errText = (result.err || '') + ' ' + (result.out || '');
      const cls = classifyError(errText);
      const retryable = result.timeout || result.spawnError || cls.retryable || ((result.code !== 0) && !cls.code.startsWith('QUOTA') && cls.code !== 'AUTH' && cls.code !== 'PROVIDER_REJECTED');
      if (result.code === 0 && !/connector_tool_error/i.test(errText)) break;
      if (!retryable || attempt >= TIMEOUTS.cliRetries) break;
      const wait = TIMEOUTS.cliBackoffMs[Math.min(attempt, TIMEOUTS.cliBackoffMs.length - 1)];
      await sleep(wait);
    }
    const combined = (result.out || '') + ' ' + (result.err || '');
    if (result.code !== 0 || /connector_tool_error/i.test(combined)) {
      const cls = classifyError(combined);
      const msg = (result.err || result.out || 'mcode-tools CLI 调用失败').replace(/\s+/g, ' ').trim().slice(0, 500);
      throw new ChannelError(msg, { code: cls.code, source: 'cli', retryable: cls.retryable, detail: 'exit=' + result.code });
    }
    let text = (result.out || '').replace(/^\uFEFF/, '').trim();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      try { parsed = extractJsonFromText(text); } catch { parsed = text; }
    }
    let value = decodeHostValue(parsed);
    if (typeof value === 'string') {
      try { value = extractJsonFromText(value); } catch { /* keep string */ }
    }
    return { value, bytes: Buffer.byteLength(result.out || '') };
  }

  async function invoke({ source, toolName, args, action }) {
    const provider = providerOf(source);
    const started = Date.now();
    const entry = { ts: new Date().toISOString(), source, action: action || baseName(toolName), tool: baseName(toolName), ok: false, channel: null, durationMs: 0, bytes: 0, error: null };
    try {
      return await limit(async () => {
        let value, channelUsed;
        const direct = await tryDirect(provider, toolName, args);
        if (direct !== null) {
          value = direct.value; channelUsed = 'direct';
          state.directCalls = state.directCalls; // count already incremented
        } else {
          const cliRes = await runCli(toolName, args);
          value = cliRes.value; channelUsed = 'cli';
          state.cliCalls += 1;
          entry.bytes = cliRes.bytes || 0;
        }
        entry.ok = true; entry.channel = channelUsed; entry.durationMs = Date.now() - started;
        log(entry);
        await store.recordCall(entry).catch(() => {});
        return { ok: true, value, channel: channelUsed, durationMs: entry.durationMs };
      });
    } catch (e) {
      entry.ok = false; entry.channel = 'cli'; entry.durationMs = Date.now() - started;
      entry.error = { code: e?.code || 'CHANNEL_ERROR', message: e?.message || String(e) };
      log(entry);
      await store.recordCall(entry).catch(() => {});
      throw e;
    }
  }

  function status() {
    return {
      direct: {
        available: !state.directDisabled,
        disabled: state.directDisabled,
        failures: state.directFailures,
        lastError: state.directLastError,
        lastSuccessAt: state.directLastSuccessAt,
        note: state.directDisabled ? '直连未获授权或超时，已自动切换到 Mini App Node 服务调用本机 mcode-tools CLI' : '优先尝试运行时 context.connector 直连'
      },
      cli: {
        launch: state.launcherLoaded ? { exe: state.launcher?.exe, cli: state.launcher?.cli, cmdPath: state.launcher?.cmdPath } : { note: '首次调用时解析' },
        calls: state.cliCalls,
        available: true
      },
      concurrencyLimit: CONCURRENCY.connector,
      recent: state.log.slice(-12)
    };
  }

  return { invoke, status, tryDirect };
}
