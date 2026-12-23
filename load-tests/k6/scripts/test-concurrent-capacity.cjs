// Local-only smoke test. Never sends requests to staging.
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const k6 = process.env.CAPACITY_K6 || path.join(root, 'tools', 'k6', 'current', 'k6.exe');
let hits = 0;
let deny = false;
let requests = 0;
const started = Date.now();
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/health') return res.end(JSON.stringify({
    status: 'ok', checks: { database: 'ok' }, uptimeSeconds: (Date.now() - started) / 1000,
    cache: { hits, misses: 0, errors: 0, invalidations: 0 },
  }));
  if (req.url === '/api/auth/login' && req.method === 'POST') return res.end('{"access_token":"mock-token"}');
  if (req.method !== 'GET' || req.headers.authorization !== 'Bearer mock-token') {
    res.statusCode = 403;
    return res.end('{}');
  }
  requests++;
  if (deny) res.statusCode = 403;
  else hits++;
  res.end('{}');
});
async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const runOnce = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'run-concurrent-capacity.cjs')], {
      env: { ...process.env, BASE_URL: 'http://127.0.0.1:' + server.address().port,
        PROJECT_ID: '7', K6_USERNAME: 'mock', K6_PASSWORD: 'mock', K6_USERS_JSON: '',
        CAPACITY_K6: k6, CAPACITY_CONFIRM: 'RUN', CAPACITY_START: '1', CAPACITY_END: '1',
        CAPACITY_STEP: '1', CAPACITY_SECONDS: '30', CAPACITY_COOLDOWN: '5',
        CAPACITY_PROFILE: 'cache', CAPACITY_MODULES: 'dashboard', CAPACITY_SSH: '' },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', d => { output += d; process.stdout.write(d); });
    child.on('error', reject);
    child.on('close', code => {
      const dir = /^Reports: (.+)$/m.exec(output)?.[1].trim();
      resolve({ code, dir });
    });
  });
  try {
    const good = await runOnce();
    assert.equal(good.code, 0);
    const report = JSON.parse(fs.readFileSync(path.join(good.dir, 'results.json'), 'utf8'));
    assert.equal(report.steps.length, 1);
    assert.equal(report.steps[0].status, 'PASS');
    assert.equal(report.steps[0].cacheHitPct, 100);
    assert.equal(report.steps[0].hostCpuAvg, null);
    assert.ok(report.endpoints.length > 0);
    deny = true;
    const before = requests;
    const bad = await runOnce();
    assert.notEqual(bad.code, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(bad.dir, 'results.json'), 'utf8')).steps.length, 0);
    assert.equal(requests - before, 2);
    console.log('Local capacity smoke checks passed.');
  } finally {
    server.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; server.close(); });
