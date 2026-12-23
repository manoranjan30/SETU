# SETU concurrent capacity test

This is a separate read-workload benchmark for the Redis/PostgreSQL expansion. It does not call approval, upload, AI, synchronization, or progress-write endpoints. Authentication can create normal login/audit records. It uses fixed concurrent VUs rather than the older 300-VU mixed ramp. A virtual user is a simulated active session, not necessarily a distinct account.

## 1. Start server metrics in PuTTY

For full diagnostics (recommended after the API optimization), run:

```bash
cd /opt/setu/app/SETU
git pull origin master
bash load-tests/k6/scripts/collect-server-performance.sh 10 240
```

Start the Windows test once the collector starts. Press Ctrl+C in PuTTY when the test finishes. It creates one private `tar.gz` archive under `/root/setu-load-test-reports` when run as root. It includes the CSV compatible with the existing report merger, health snapshots, host counters, database wait/transaction statistics, Redis memory/command/latency statistics and structured backend performance logs. Raw application logs, SQL text, Redis keys and credentials are deliberately excluded. Error/warning counts are included. PostgreSQL statement timing snapshots are optional if pg_stat_statements is already enabled. No configuration changes or service restarts are needed. The second argument is a safety time limit in minutes. The simpler sampler below remains available.

After committing/pushing the new files, pull them on the server. Do not rebuild SETU for this test. Use a dedicated test window, since load testing can slow real users.

```bash
cd /opt/setu/app/SETU
git pull origin master
umask 077
bash load-tests/k6/scripts/capacity-server-metrics.sh 10 | tee /root/setu-capacity-metrics.csv
```

Keep PuTTY running until the Windows test ends; press Ctrl+C to stop the sampler. The file contains UTC timestamps, host CPU, IO wait, available-memory-based utilization, swap, app/PostgreSQL/Redis CPU and memory, database sessions/waits/temp bytes/deadlocks, cache counters and container restart count. The sampler performs read-only health/SQL queries and adds minor overhead. Alternatively enter the SSH target in the Windows launcher if key login works; automatic sampling uses that same script. No root password is stored or passed to the Windows runner.

## 2. Start from Windows

Double-click `run-concurrent-capacity.bat` in this directory. It uses the bundled k6 binary if present, or the installed one. Node.js is required for reporting. Enter your authorized test account and password locally, preferably over HTTPS; do not send credentials in chat. Choose:

| Setting | First run |
| --- | --- |
| Project ID | 7 (or another populated project accessible to the test account) |
| Workload | mixed |
| Start VUs | 5 |
| End VUs | 100 |
| Step VUs | 5 |
| Seconds per step | 180 |
| SSH | blank if manually sampling in PuTTY |

Type RUN to start. Preflight checks every selected API with each supplied test account. If any returns a non-JSON or non-2xx response, it stops; correct the account/project/module selection before running again. Login is once per configured account per step, outside timed API metrics. Randomized requests use 2–6 seconds think time. Every step is separately timed; steps include a 20-second recovery interval. A full passing run takes about 67 minutes plus preflight and setup.

Profiles: **mixed** includes cached summaries, planning schedule/matrix, BOQ, RFI lists/approval dashboard, snag units, EHS registers, drawing register, WO and finishing board. **cache** targets cache-eligible reads and is diagnostic only, not an overall capacity measure.

The launcher stops escalation at the first failed step (p95 >= 2 seconds, p99 >= 5 seconds, >=1% API failures, health failure, detected restart or resource guard when server samples are available). k6 also aborts severe API error/latency conditions during a step. Press Ctrl+C to stop earlier; completed step files are retained.

## 3. Analyze results

Open the timestamped folder under `reports/concurrent-...`:

- `report.md`: highest consecutive passing VUs, first failure, provisional 80% planning target and step table.
- `steps.csv`: per-step API latency, request rate, errors, Redis hit/miss counters, CPU/RAM and connections when sampled.
- `endpoints.csv`: latency and failure rate by endpoint and VU count; zero requests means the endpoint was not sampled in that step.
- `results.json`, per-step raw summaries, health snapshots and logs.

For manual sampling, download `/root/setu-capacity-metrics.csv` using WinSCP or another approved transfer method. In Windows PowerShell from this directory, join the UTC samples to each step:

```powershell
node scripts/run-concurrent-capacity.cjs --merge-metrics "reports/concurrent-YOUR-RUN" "C:\Users\omano\Downloads\setu-capacity-metrics.csv"
```

Replace the run folder and downloaded CSV path with the real ones. Manual metrics cannot stop the test in real time; watch PuTTY during the test. Missing resource data is not assumed to be zero.

## 4. Progress toward 500 VUs

If 100 VUs passes with headroom, run 100–200 by 25 VUs, then 200–500 by 25 or 50 VUs, only with approval and adequate generator capacity. Use 300 seconds per step for higher load. Retest the highest passing step for 30–60 minutes. Do not infer 500-user capacity from a cache-only run or a passing 100-user result. A single account cannot test multi-user authorization or independent vendor queues. For broad role coverage, separate tests using representative accounts and module selections are required. Write and offline sync capacity require isolated test data and a separate workload.

Use identical project data, accounts, profile, durations and thresholds for configuration comparisons. The existing cache-hit counters include other traffic. To compare Redis on/off, use an isolated environment or approved maintenance window, not an unattended production configuration change.

## 5. Advanced runner

The Node runner accepts environment variables and runs on Windows/Linux with Node 18+ and k6 installed. Set credentials securely in the current process, not a committed file. Required: BASE_URL, PROJECT_ID, K6_USERNAME/K6_PASSWORD (or K6_USERS_JSON array of username/password objects), CAPACITY_CONFIRM=RUN. Optional: CAPACITY_K6, CAPACITY_PROFILE, CAPACITY_START, CAPACITY_END, CAPACITY_STEP, CAPACITY_SECONDS, CAPACITY_COOLDOWN, CAPACITY_SSH, CAPACITY_MODULES (comma-separated module names). Run `node scripts/run-concurrent-capacity.cjs`. Do not run generator on the SETU VM when estimating real capacity.

See [k6 constant VUs](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-vus/) and [thresholds](https://grafana.com/docs/k6/latest/using-k6/thresholds/).
