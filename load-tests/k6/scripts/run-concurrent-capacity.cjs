const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const env = process.env;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const num = (name, fallback, min, max) => {
  const n = Number(env[name] || fallback);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(name + ' must be between ' + min + ' and ' + max);
  return n;
};
const finite = n => typeof n === 'number' && Number.isFinite(n);
const round = n => finite(n) ? Math.round(n * 100) / 100 : null;
function metric(summary, name, value) {
  const result = summary?.metrics?.[name]?.values?.[value];
  return finite(result) ? result : null;
}
function delta(a, b, key) {
  const before = a?.cache?.[key], after = b?.cache?.[key];
  return finite(before) && finite(after) && after >= before ? after - before : null;
}
function csv(rows) {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]);
  const cell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  return keys.map(cell).join(',') + '\n' + rows.map(r => keys.map(k => cell(r[k])).join(',')).join('\n') + '\n';
}
function readSamples(file) {
  if (!fs.existsSync(file)) return [];
  const [header, ...lines] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const keys = header.split(',');
  return lines.map(l => l.split(',')).filter(v => v.length === keys.length && Number.isFinite(Date.parse(v[0])))
    .map(v => Object.fromEntries(keys.map((k, i) => [k, i === 0 ? v[i] : v[i] !== '' && Number.isFinite(Number(v[i])) ? Number(v[i]) : null])));
}
function summarizeSamples(samples, start, end) {
  const rows = samples.filter(r => Date.parse(r.utc) >= Date.parse(start) && Date.parse(r.utc) <= Date.parse(end));
  const max = k => { const vals = rows.map(r => r[k]).filter(finite); return vals.length ? round(Math.max(...vals)) : null; };
  const avg = k => { const vals = rows.map(r => r[k]).filter(finite); return vals.length ? round(vals.reduce((a,b) => a+b,0)/vals.length) : null; };
  const change = k => {
    const vals = rows.map(r => r[k]).filter(finite);
    return vals.length > 1 && vals[vals.length - 1] >= vals[0] ? vals[vals.length - 1] - vals[0] : null;
  };
  return { samples: rows.length, hostCpuAvg: avg('host_cpu_pct'), hostCpuMax: max('host_cpu_pct'),
    ioWaitMax: max('io_wait_pct'), ramMax: max('ram_used_pct'), swapMaxMiB: max('swap_used_mib'),
    appCpuMax: max('app_cpu_pct'), appRamMaxMiB: max('app_ram_mib'), dbCpuMax: max('db_cpu_pct'),
    dbRamMaxMiB: max('db_ram_mib'), redisCpuMax: max('redis_cpu_pct'), redisRamMaxMiB: max('redis_ram_mib'),
    dbConnectionsMax: max('db_connections'), dbWaitingMax: max('db_waiting'),
    dbTempBytesDelta: change('db_temp_bytes'), dbDeadlocksDelta: change('db_deadlocks'),
    observedRestarts: change('app_restarts'), restartMax: max('app_restarts'),
    eventLoopP95PeakMs: max('event_loop_p95_ms'), eventLoopP99PeakMs: max('event_loop_p99_ms'),
    eventLoopMaxMs: max('event_loop_max_ms'), eventLoopUtilAvg: avg('event_loop_util_pct'),
    poolPeakWaiting: max('pool_peak_waiting'), poolPeakBusy: max('pool_peak_busy'),
    requestsInFlightPeak: max('peak_requests_in_flight') };
}
function endpoints(summary, vus) {
  return Object.keys(summary?.metrics || {}).filter(k => k.startsWith('api_duration{endpoint:')).map(k => {
    const endpoint = k.slice('api_duration{endpoint:'.length, -1);
    const failure = metric(summary, 'api_failed{endpoint:' + endpoint + '}', 'rate');
    return { vus, endpoint, requests: metric(summary, 'api_requests{endpoint:' + endpoint + '}', 'count'),
      p95Ms: metric(summary, k, 'p(95)'), p99Ms: metric(summary, k, 'p(99)'),
      failurePct: failure == null ? null : round(failure * 100) };
  });
}
function report(dir, results, endpointRows, meta) {
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ ...meta, steps: results, endpoints: endpointRows }, null, 2));
  fs.writeFileSync(path.join(dir, 'steps.csv'), csv(results));
  fs.writeFileSync(path.join(dir, 'endpoints.csv'), csv(endpointRows));
  const passing = [];
  for (const row of results) {
    if (row.status !== 'PASS') break;
    passing.push(row);
  }
  const last = passing.length ? passing[passing.length - 1].vus : null;
  const firstFail = results.find(r => r.status !== 'PASS');
  const fmt = n => n == null ? 'n/a' : n;
  const lines = ['# SETU Concurrent Capacity Report', '',
    'Profile: ' + meta.profile + ' | Project: ' + meta.project + ' | Accounts: ' + meta.accountCount,
    'Generated: ' + new Date().toISOString(), '',
    'Highest tested passing VUs: ' + (last ?? 'none'),
    'First non-passing step: ' + (firstFail ? firstFail.vus + ' VUs (' + firstFail.status + ')' : 'not reached'),
    'Provisional planning target (80% of highest pass): ' + (last == null ? 'undetermined' : Math.floor(last * 0.8)) + ' VUs.',
    '', 'Pass: p95 < 2 s, p99 < 5 s, failures < 1%, health checks OK, no observed restart. Resource guard: average host CPU < 85%, peak RAM < 90% when samples exist.',
    'Read-only workload; not a certification of write concurrency, browser performance, or unique simultaneous accounts. If no failure is reached, maximum capacity is unknown.',
    'Server metrics: ' + (meta.metrics || 'not collected') + '. Missing samples are not treated as zero. Capacity without complete server samples is provisional.',
    '', '| VUs | Requests | req/s | p95 ms | p99 ms | Fail % | Cache hit % | Host CPU avg % | RAM max % | DB connections max | Status |',
    '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
    ...results.map(r => '| ' + [r.vus,r.requests,r.reqRate,r.p95Ms,r.p99Ms,r.failurePct,r.cacheHitPct,r.hostCpuAvg,r.ramMax,r.dbConnectionsMax,r.status].map(v => fmt(typeof v === 'number' ? round(v) : v)).join(' | ') + ' |'),
    '', 'Per-endpoint latency and failures: endpoints.csv. Raw k6 summaries, health snapshots and server sample CSV are included.',
    'Cache counters include all server traffic during each interval, not just k6 requests. Container CPU can exceed 100% on multi-core hosts.',
    'Compare identical profiles, accounts, project data and durations for before/after comparisons. Retest the highest passing step for 30-60 minutes before sizing.'];
  fs.writeFileSync(path.join(dir, 'report.md'), lines.join('\n') + '\n');
}
async function health(base) {
  try {
    const r = await fetch(base + '/api/health', { signal: AbortSignal.timeout(5000), redirect: 'error' });
    const data = await r.json();
    return { ok: r.ok && data.status === 'ok' && data.checks?.database === 'ok', timestamp: data.timestamp,
      uptimeSeconds: data.uptimeSeconds, latencyMs: data.latencyMs, cache: data.cache, performance: data.performance };
  } catch { return { ok: false }; }
}
function runK6(k6, dir, variables) {
  return new Promise((resolve, reject) => {
    const log = fs.createWriteStream(path.join(dir, 'k6.log'));
    const child = spawn(k6, ['run', '--no-color', '--quiet', path.join(root, 'scenarios', 'concurrent-capacity.js')], {
      cwd: dir, env: { ...env, ...variables }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    activeChild = child;
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log.write(data); process.stdout.write(data); });
    child.once('error', error => { log.end(); activeChild = null; reject(error); });
    child.once('close', code => { log.end(); activeChild = null; resolve(code ?? 130); });
  });
}
let activeChild, sampler, interrupted = false;
function stop() {
  interrupted = true;
  activeChild?.kill();
  sampler?.kill();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
async function main() {
  // Report-only mode joins manually collected PuTTY metrics by UTC step boundaries.
  if (process.argv[2] === '--merge-metrics') {
    const dir = path.resolve(process.argv[3]);
    const source = path.resolve(process.argv[4]);
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
    const samples = readSamples(source);
    if (!samples.length) throw new Error('No valid server samples found');
    fs.copyFileSync(source, path.join(dir, 'server-metrics-imported.csv'));
    for (const r of data.steps) {
      Object.assign(r, summarizeSamples(samples, r.startedAt, r.endedAt));
      if (r.status === 'PASS' && r.observedRestarts > 0) r.status = 'SERVER_UNHEALTHY';
      else if (r.status === 'PASS' && (r.hostCpuAvg >= 85 || r.ramMax >= 90)) r.status = 'RESOURCE_LIMIT';
    }
    report(dir, data.steps, data.endpoints, { ...data, steps: undefined, endpoints: undefined, metrics: 'manual UTC samples' });
    console.log('Updated report: ' + path.join(dir, 'report.md'));
    return;
  }
  const base = String(env.BASE_URL || '').replace(/\/+$/, '');
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('BASE_URL must be an HTTP(S) root URL without credentials or /api');
  if (!/^\d+$/.test(env.PROJECT_ID || '') || Number(env.PROJECT_ID) < 1) throw new Error('Set a valid PROJECT_ID');
  if (!env.K6_USERS_JSON && (!env.K6_USERNAME || !env.K6_PASSWORD)) throw new Error('Test credentials required');
  const start = num('CAPACITY_START', 5, 1, 500), end = num('CAPACITY_END', 100, start, 500);
  const step = num('CAPACITY_STEP', 5, 1, 500), seconds = num('CAPACITY_SECONDS', 180, 30, 7200);
  const cooldown = num('CAPACITY_COOLDOWN', 20, 5, 300);
  if (env.CAPACITY_CONFIRM !== 'RUN') throw new Error('Set CAPACITY_CONFIRM=RUN only in an approved test window.');
  const profile = env.CAPACITY_PROFILE || 'mixed';
  if (!['mixed', 'cache'].includes(profile)) throw new Error('CAPACITY_PROFILE must be mixed or cache');
  const k6 = env.CAPACITY_K6 || 'k6';
  const version = spawnSync(k6, ['version'], { encoding: 'utf8', windowsHide: true });
  if (version.status !== 0) throw new Error('k6 is not available: ' + k6);
  const dir = path.join(root, 'reports', 'concurrent-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid);
  fs.mkdirSync(dir, { recursive: true });
  const meta = { profile, project: env.PROJECT_ID, accountCount: env.K6_USERS_JSON ? JSON.parse(env.K6_USERS_JSON).length : 1,
    start, end, step, seconds, cooldown, modules: env.CAPACITY_MODULES || 'all', generator: { platform: os.platform(), cpus: os.cpus().length, ramBytes: os.totalmem() }, metrics: 'not collected' };
  const results = [], endpointRows = [];
  const sampleFile = path.join(dir, 'server-metrics.csv');
  console.log('Reports: ' + dir);
  const initial = await health(base);
  fs.writeFileSync(path.join(dir, 'initial-health.json'), JSON.stringify(initial, null, 2));
  if (!initial.ok) throw new Error('Initial API health check failed; no load started.');
  if (env.CAPACITY_SSH) {
    const ssh = env.CAPACITY_SSH_EXE || 'ssh';
    const target = env.CAPACITY_SSH;
    if (!/^[\w.-]+@[\w.-]+$/.test(target)) throw new Error('SSH target must be user@host');
    const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=10', target];
    const probe = spawnSync(ssh, [...args, 'true'], { timeout: 10000, windowsHide: true });
    if (probe.status === 0) {
      const fd = fs.openSync(sampleFile, 'w'), err = fs.openSync(path.join(dir, 'sampler-errors.log'), 'w');
      sampler = spawn(ssh, [...args, 'bash -s -- 10'], { stdio: ['pipe', fd, err], windowsHide: true });
      fs.closeSync(fd); fs.closeSync(err);
      sampler.on('error', () => console.warn('SSH sampler could not start'));
      sampler.stdin.on('error', () => {});
      sampler.stdin.end(fs.readFileSync(path.join(__dirname, 'capacity-server-metrics.sh'), 'utf8').replace(/\r\n/g, '\n'));
      meta.metrics = 'SSH samples';
    } else console.warn('SSH key login unavailable; collect metrics in PuTTY and merge later.');
  }
  try {
    const pre = path.join(dir, 'preflight');
    fs.mkdirSync(pre);
    const preSummary = path.join(pre, 'summary.json');
    const preExit = await runK6(k6, pre, { CAPACITY_PREFLIGHT: 'true', CAPACITY_SUMMARY: preSummary });
    if (preExit !== 0 || !fs.existsSync(preSummary) || metric(JSON.parse(fs.readFileSync(preSummary,'utf8')), 'api_failed', 'rate') !== 0) throw new Error('Preflight failed. See preflight/k6.log. No load steps started.');
    await sleep(cooldown * 1000);
    const levels = [];
    for (let v = start; v <= end; v += step) levels.push(v);
    if (levels[levels.length - 1] !== end) levels.push(end);
    for (const vus of levels) {
      if (interrupted) break;
      const stepDir = path.join(dir, 'vus-' + String(vus).padStart(3, '0'));
      fs.mkdirSync(stepDir);
      const before = await health(base);
      if (!before.ok) throw new Error('Server unhealthy before ' + vus + ' VUs; stopped.');
      const startedAt = new Date().toISOString(), summaryPath = path.join(stepDir, 'summary.json');
      console.log('\n=== ' + vus + ' concurrent VUs / ' + seconds + ' seconds ===');
      const code = await runK6(k6, stepDir, { CAPACITY_PREFLIGHT: 'false', CAPACITY_SUMMARY: summaryPath, CAPACITY_VUS: String(vus), CAPACITY_SECONDS: String(seconds) });
      const endedAt = new Date().toISOString();
      const after = await health(base);
      const summary = fs.existsSync(summaryPath) ? JSON.parse(fs.readFileSync(summaryPath,'utf8')) : null;
      const hits = delta(before, after, 'hits'), misses = delta(before, after, 'misses');
      const restart = finite(before.uptimeSeconds) && finite(after.uptimeSeconds) &&
        after.uptimeSeconds + 5 < before.uptimeSeconds + (Date.parse(endedAt) - Date.parse(startedAt)) / 1000;
      const failure = metric(summary, 'api_failed', 'rate');
      const row = { vus, startedAt, endedAt, exitCode: code, requests: metric(summary, 'api_requests', 'count'),
        reqRate: metric(summary, 'api_requests', 'rate'), p95Ms: metric(summary, 'api_duration', 'p(95)'),
        p99Ms: metric(summary, 'api_duration', 'p(99)'), failurePct: failure == null ? null : round(failure * 100),
        cacheHits: hits, cacheMisses: misses, cacheHitPct: hits != null && misses != null && hits + misses > 0 ? round(100 * hits / (hits + misses)) : null,
        cacheErrors: delta(before, after, 'errors'), cacheInvalidations: delta(before, after, 'invalidations'),
        cacheTimeouts: delta(before, after, 'timeouts'), coalescedReads: delta(before, after, 'coalesced'),
        oversizedCacheValues: delta(before, after, 'oversized'),
        serverErrorPct: metric(summary, 'api_server_error', 'rate') == null ? null : round(100 * metric(summary, 'api_server_error', 'rate')),
        healthOk: after.ok, appRestartObserved: restart, ...summarizeSamples(readSamples(sampleFile), startedAt, endedAt),
        status: 'PASS' };
      if (interrupted) row.status = 'INTERRUPTED';
      else if (!after.ok || restart || row.observedRestarts > 0) row.status = 'SERVER_UNHEALTHY';
      else if (!summary || !row.requests || code !== 0 || row.p95Ms == null || row.p99Ms == null || failure == null ||
        row.p95Ms >= 2000 || row.p99Ms >= 5000 || failure >= 0.01) row.status = 'FAIL';
      else if (row.hostCpuAvg >= 85 || row.ramMax >= 90) row.status = 'RESOURCE_LIMIT';
      results.push(row);
      endpointRows.push(...endpoints(summary, vus));
      fs.writeFileSync(path.join(stepDir, 'health.json'), JSON.stringify({ before, after }, null, 2));
      report(dir, results, endpointRows, meta);
      console.log(row.status + ': p95=' + row.p95Ms + 'ms, failures=' + row.failurePct + '%, req/s=' + row.reqRate);
      if (row.status !== 'PASS' || interrupted) break;
      if (vus !== end) await sleep(cooldown * 1000);
    }
  } finally {
    sampler?.kill();
    report(dir, results, endpointRows, meta);
    console.log('Report: ' + path.join(dir, 'report.md'));
  }
  if (interrupted || results.length === 0 || results.some(r => r.status !== 'PASS')) process.exitCode = 1;
}
main().catch(e => { sampler?.kill(); console.error(e.message); process.exitCode = 1; });
