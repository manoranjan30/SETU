import http from 'k6/http';
import { sleep, check, fail } from 'k6';
import exec from 'k6/execution';
import { Trend, Rate, Counter } from 'k6/metrics';
import { buildApiUrl, getRequiredEnv } from '../lib/env.js';

const project = getRequiredEnv('PROJECT_ID');
const preflight = __ENV.CAPACITY_PREFLIGHT === 'true';
const profile = __ENV.CAPACITY_PROFILE || 'mixed';
const vus = Number(__ENV.CAPACITY_VUS || 5);
const duration = Number(__ENV.CAPACITY_SECONDS || 180);
const month = new Date().toISOString().slice(0, 7);
const routes = [
  ['dashboard', 'executive', '/dashboard/executive/enterprise', 3],
  ['dashboard', 'project-dashboard', '/dashboard/executive/project/' + project, 3],
  ['projects', 'eps-tree', '/eps/' + project + '/tree', 3],
  ['planning', 'planning-stats', '/planning/' + project + '/stats', 3],
  ['planning', 'schedule-tree', '/planning/' + project + '/schedule-tree', 2],
  ['planning', 'gap-analysis', '/planning/' + project + '/gap-analysis', 1],
  ['planning', 'tower-progress', '/planning/' + project + '/tower-progress', 2],
  ['progress', 'burn-rate', '/progress/stats/' + project, 2],
  ['progress', 'insights', '/progress/insights/' + project, 2],
  ['quality', 'quality-summary', '/quality/' + project + '/summary', 3],
  ['quality', 'concrete-grades', '/quality/' + project + '/concrete-grades', 1],
  ['ehs', 'ehs-summary', '/ehs/' + project + '/summary', 3],
  ['snag', 'snag-analytics', '/snag/' + project + '/analytics', 2],
  ['design', 'drawing-categories', '/design/categories', 1],
  ['templates', 'wbs-templates', '/wbs/templates', 1],
  ['templates', 'workdoc-templates', '/workdoc/templates', 1],
];
if (profile === 'mixed') {
  routes.push(
    ['planning', 'project-schedule', '/projects/' + project + '/schedule', 1],
    ['planning', 'planning-matrix', '/planning/' + project + '/matrix', 1],
    ['progress', 'pending-progress', '/execution/' + project + '/approvals/pending', 1],
    ['quality', 'rfi-list', '/quality/inspections?projectId=' + project + '&limit=25', 3],
    ['quality', 'activity-lists', '/quality/activity-lists?projectId=' + project, 1],
    ['quality', 'rfi-approval-dashboard', '/quality/inspections/approval-dashboard?projectId=' + project, 1],
    ['snag', 'snag-units', '/snag/' + project + '/units', 2],
    ['ehs', 'machinery', '/ehs/' + project + '/machinery', 1],
    ['ehs', 'legal', '/ehs/' + project + '/legal', 1],
    ['ehs', 'vehicle', '/ehs/' + project + '/vehicles', 1],
    ['ehs', 'competency', '/ehs/' + project + '/competencies', 1],
    ['ehs', 'labor-stats', '/ehs/' + project + '/labor-stats?month=' + month, 1],
    ['design', 'drawing-register', '/design/' + project + '/register?limit=25', 2],
    ['workdoc', 'work-orders', '/workdoc/' + project + '/work-orders', 1],
    ['boq', 'project-boq', '/boq/project/' + project, 1],
    ['finishing', 'finishing-board', '/finishing/' + project, 1],
  );
}
const scopedRoutes = routes.filter(r => !__ENV.CAPACITY_MODULES || __ENV.CAPACITY_MODULES.split(',').includes(r[0]));
if (!scopedRoutes.length || !['mixed', 'cache'].includes(profile)) throw new Error('Invalid workload profile or modules');
const weighted = [];
for (const route of scopedRoutes) for (let i = 0; i < route[3]; i++) weighted.push(route);
const latency = new Trend('api_duration', true);
const failed = new Rate('api_failed');
const requests = new Counter('api_requests');
const serverErrors = new Rate('api_server_error');
const thresholds = {
  api_duration: preflight ? ['p(95)>=0'] : ['p(95)<2000', 'p(99)<5000', { threshold: 'p(95)<10000', abortOnFail: true, delayAbortEval: '30s' }],
  api_failed: preflight ? ['rate==0'] : ['rate<0.01', { threshold: 'rate<0.10', abortOnFail: true, delayAbortEval: '20s' }],
  api_requests: ['count>0'],
};
for (const route of scopedRoutes) {
  thresholds['api_duration{endpoint:' + route[1] + '}'] = ['p(95)>=0'];
  thresholds['api_failed{endpoint:' + route[1] + '}'] = ['rate<=1'];
  thresholds['api_requests{endpoint:' + route[1] + '}'] = ['count>=0'];
}
export const options = {
  scenarios: { capacity: preflight
    ? { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '10m' }
    : { executor: 'constant-vus', vus, duration: duration + 's', gracefulStop: '15s' } },
  thresholds,
  discardResponseBodies: true,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  systemTags: ['status', 'method', 'name', 'scenario', 'expected_response', 'error_code'],
  setupTimeout: '2m',
};

export function setup() {
  const users = __ENV.K6_USERS_JSON ? JSON.parse(__ENV.K6_USERS_JSON) :
    [{ username: getRequiredEnv('K6_USERNAME'), password: getRequiredEnv('K6_PASSWORD') }];
  if (!Array.isArray(users) || !users.length) fail('No test accounts configured');
  const tokens = users.map((user, index) => {
    const r = http.post(buildApiUrl('/auth/login'), JSON.stringify({ username: user.username, password: user.password }),
      { headers: { 'Content-Type': 'application/json' }, responseType: 'text', timeout: '20s', redirects: 0, tags: { name: 'login' } });
    let token;
    try { token = r.json('access_token'); } catch (_) {}
    if (r.status < 200 || r.status >= 300 || !token) fail('Login failed or OTP required for test account ' + (index + 1) + ' (HTTP ' + r.status + ')');
    return token;
  });
  return { tokens };
}

function read(route, token) {
  const tags = { endpoint: route[1], module: route[0] };
  const validateShape = preflight && ['project-schedule', 'work-orders'].includes(route[1]);
  const r = http.get(buildApiUrl(route[2]), {
    headers: { Authorization: 'Bearer ' + token, 'X-Project-Id': project, Accept: 'application/json' },
    timeout: '15s', redirects: 0, tags: { endpoint: route[1], module: route[0], name: route[1] },
    responseType: validateShape ? 'text' : 'none',
  });
  let ok = r.status >= 200 && r.status < 300 && /json/i.test(r.headers['Content-Type'] || '');
  if (ok && validateShape) {
    try {
      const body = r.json();
      const hasId = row => row && Number.isSafeInteger(row.id) && row.id > 0;
      if (route[1] === 'project-schedule') {
        ok = Array.isArray(body.activities) && body.activities.every(hasId) &&
          Array.isArray(body.relationships) && body.relationships.every(edge =>
            hasId(edge) && hasId(edge.predecessor) && hasId(edge.successor));
      } else {
        ok = Array.isArray(body) && body.every(order =>
          hasId(order) && Array.isArray(order.items) && order.items.every(hasId));
      }
    } catch (_) { ok = false; }
    if (!ok) console.warn(route[1] + ': invalid response structure; verify relationship/item IDs before load testing');
  }
  latency.add(r.timings.duration, tags);
  failed.add(!ok, tags);
  requests.add(1, tags);
  serverErrors.add(r.status === 0 || r.status >= 500, tags);
  check(r, { [route[1] + ' JSON 2xx']: () => ok });
  if (!ok && (preflight || Math.random() < 0.02)) console.warn(route[1] + ': HTTP ' + r.status);
  return ok;
}
export default function (data) {
  if (preflight) {
    let ok = true;
    for (const token of data.tokens) for (const route of scopedRoutes) if (!read(route, token)) ok = false;
    if (!ok) fail('Preflight failed; check endpoint status and permissions');
    return;
  }
  // One navigation action per iteration, with user think time rather than a tight loop.
  const token = data.tokens[(exec.vu.idInTest - 1) % data.tokens.length];
  if (exec.vu.iterationInScenario === 0) sleep(Math.random() * 5);
  read(weighted[Math.floor(Math.random() * weighted.length)], token);
  sleep(2 + Math.random() * 4);
}
export function handleSummary(data) {
  return { [getRequiredEnv('CAPACITY_SUMMARY')]: JSON.stringify(data, null, 2),
    stdout: JSON.stringify({ requests: (data.metrics.api_requests || {}).values, latency: (data.metrics.api_duration || {}).values, failed: (data.metrics.api_failed || {}).values }, null, 2) + '\n' };
}
