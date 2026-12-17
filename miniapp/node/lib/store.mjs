import { mkdir, readFile, writeFile, rename, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { TTL } from './config.mjs';

export function createStore(dataDir) {
  const paths = {
    status: join(dataDir, 'status', 'status.json'),
    cacheDir: join(dataDir, 'cache', 'diagnose'),
    screenDir: join(dataDir, 'screen'),
    tmpDir: join(dataDir, 'tmp')
  };
  const ensureDir = async (p) => { await mkdir(p, { recursive: true }); };
  async function readJson(path, fallback) {
    try { const t = await readFile(path, 'utf8'); return JSON.parse(t); } catch { return fallback; }
  }
  async function writeJson(path, obj) {
    await ensureDir(dirname(path));
    const tmp = path + '.' + process.pid + '.' + Date.now() + '.tmp';
    await writeFile(tmp, JSON.stringify(obj, null, 1), 'utf8');
    await rename(tmp, path);
  }
  const state = { status: null };
  async function loadStatus() {
    if (state.status) return state.status;
    const s = await readJson(paths.status, null);
    state.status = s && typeof s === 'object' ? s : { logs: [], probes: {}, importedSnapshot: null, updatedAt: null };
    if (!Array.isArray(state.status.logs)) state.status.logs = [];
    if (!state.status.probes) state.status.probes = {};
    return state.status;
  }
  async function saveStatus() {
    if (!state.status) await loadStatus();
    state.status.updatedAt = new Date().toISOString();
    await writeJson(paths.status, state.status);
  }
  async function recordCall(entry) {
    const st = await loadStatus();
    st.logs.push(entry);
    if (st.logs.length > TTL.statusLogMax) st.logs.splice(0, st.logs.length - TTL.statusLogMax);
    await saveStatus();
  }
  async function updateProbe(source, result) {
    const st = await loadStatus();
    st.probes[source] = { ...result, at: new Date().toISOString() };
    await saveStatus();
  }
  async function readStatusFile() {
    return readFile(paths.status, 'utf8').catch(() => null);
  }
  async function saveImportedSnapshot(snapshot) {
    const st = await loadStatus();
    st.importedSnapshot = snapshot;
    await saveStatus();
    await writeJson(join(dataDir, 'status', 'snapshot-imported.json'), snapshot);
  }
  async function ensureBaseDirs() {
    await ensureDir(join(dataDir, 'status'));
    await ensureDir(paths.cacheDir);
    await ensureDir(paths.screenDir);
    await ensureDir(paths.tmpDir);
  }
  async function getDiagnose(market, code) {
    const p = join(paths.cacheDir, market + '_' + code + '.json');
    const rec = await readJson(p, null);
    if (!rec || !rec.cachedAt) return null;
    const age = Date.now() - new Date(rec.cachedAt).getTime();
    return { ...rec, ageMs: age, expired: age > TTL.diagnoseMs };
  }
  async function setDiagnose(market, code, payload) {
    const p = join(paths.cacheDir, market + '_' + code + '.json');
    const rec = { ...payload, cachedAt: new Date().toISOString() };
    await writeJson(p, rec);
    await pruneDiagnoseCache();
    return rec;
  }
  async function pruneDiagnoseCache() {
    try {
      const files = await readdir(paths.cacheDir);
      const list = [];
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        const s = await stat(join(paths.cacheDir, f));
        list.push({ f, m: s.mtimeMs });
      }
      if (list.length > TTL.diagnoseCacheMax) {
        list.sort((a, b) => a.m - b.m);
        // 仅做文件名清理，保留最近 N 个（不删除用户目录以外文件）
        for (const x of list.slice(0, list.length - TTL.diagnoseCacheMax)) {
          try { await import('node:fs/promises').then((fs) => fs.unlink(join(paths.cacheDir, x.f))); } catch {}
        }
      }
    } catch {}
  }
  async function getJob(id) {
    return readJson(join(paths.screenDir, 'job-' + id + '.json'), null);
  }
  async function saveJob(job) {
    await writeJson(join(paths.screenDir, 'job-' + job.id + '.json'), job);
  }
  async function listJobs() {
    try {
      const files = (await readdir(paths.screenDir)).filter((f) => /^job-.*\.json$/.test(f));
      const jobs = [];
      for (const f of files) {
        const j = await readJson(join(paths.screenDir, f), null);
        if (j && j.id) jobs.push({ id: j.id, market: j.market, status: j.status, layer: j.layer, updatedAt: j.updatedAt, startedAt: j.startedAt, params: j.params });
      }
      jobs.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
      return jobs;
    } catch { return []; }
  }
  async function latestJob(market) {
    const jobs = (await listJobs()).filter((j) => !market || j.market === market);
    if (!jobs.length) return null;
    return getJob(jobs[0].id);
  }
  async function cacheStats() {
    const count = async (dir) => {
      try { return (await readdir(dir)).filter((f) => f.endsWith('.json')).length; } catch { return 0; }
    };
    const jobs = await listJobs();
    return { diagnoseCacheCount: await count(paths.cacheDir), screenJobs: jobs.length, latestJobs: jobs.slice(0, 6) };
  }
  return {
    paths, ensureBaseDirs,
    loadStatus, saveStatus, recordCall, updateProbe, readStatusFile, saveImportedSnapshot,
    getDiagnose, setDiagnose, getJob, saveJob, listJobs, latestJob, cacheStats,
    readJson, writeJson
  };
}
