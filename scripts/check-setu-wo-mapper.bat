@echo off
setlocal DisableDelayedExpansion
set "SETU_CHECK=%~f0"
powershell.exe -NoProfile -Command "$s=[IO.File]::ReadAllText($env:SETU_CHECK); & ([scriptblock]::Create(($s -split '(?m)^# SCRIPT\r?$',2)[1]))"
set "RESULT=%ERRORLEVEL%"
echo.
if not "%RESULT%"=="0" echo Check did not complete. Review the message above.
pause
exit /b %RESULT%
# SCRIPT
$ErrorActionPreference = 'Stop'
$plink = Join-Path $env:ProgramFiles 'PuTTY\plink.exe'
if (!(Test-Path -LiteralPath $plink)) { $plink = (Get-Command plink.exe -CommandType Application).Source }
$server = '45.118.181.42'
Write-Host "SETU Project 7 | $server | WO mapper diagnostic"
Write-Host 'Verify the SSH host key against your trusted PuTTY record before accepting it.'
$user = (Read-Host 'SSH username [root]').Trim()
if (!$user) { $user = 'root' }
if ($user -notmatch '^[a-zA-Z_][a-zA-Z0-9_.-]*$') { throw 'Invalid SSH username' }
$remote = @'
exec python3 -c '
import sys, http.client, json, getpass, warnings, subprocess, collections, re

def check():
    if not sys.stdin.isatty():
        sys.exit("Interactive SSH terminal required.")
    warnings.simplefilter("error", getpass.GetPassWarning)
    user = input("SETU username: ").strip()
    password = getpass.getpass("SETU password: ")
    if not user or not password:
        sys.exit("Both SETU credentials are required.")
    api = http.client.HTTPConnection("127.0.0.1", 3000, timeout=30)
    api.request("POST", "/api/auth/login", json.dumps(dict(username=user, password=password, rememberMe=False)), {"Content-Type":"application/json"})
    del password
    response = api.getresponse()
    print("SETU login: HTTP", response.status)
    if response.status not in (200, 201):
        sys.exit("Login failed. Check SETU credentials and account status.")
    data = json.loads(response.read())
    api.close()
    if data.get("challengeId"):
        sys.exit("OTP required. Use an authorized test account that supports password login.")
    token = data.get("access_token")
    if not token:
        sys.exit("No access token returned.")
    def read(endpoint):
        conn = http.client.HTTPConnection("127.0.0.1", 3000, timeout=90)
        conn.request("GET", "/api/planning/7/wo-mapper/ai/" + endpoint,
                     headers={"Authorization":"Bearer " + token, "X-Project-Id":"7"})
        r = conn.getresponse()
        print(endpoint, "HTTP", r.status)
        if r.status != 200:
            sys.exit("Check project access and PLANNING.MATRIX.AI permission.")
        data = json.loads(r.read())
        conn.close()
        return data

    def safe(value):
        return re.sub(r"[\x00-\x1f\x7f-\x9f]", " ", str(value))[:200]

    print("=== SETU 3C DIAGNOSTIC ===")
    for file, marker in [("service", "planning engineer mode"), ("logic", "relatedWork")]:
        path = "/usr/src/app/dist/src/planning/wo-ai-mapping." + file + ".js"
        status = subprocess.run(["docker", "exec", "setu_app", "grep", "-qF", marker, path],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
        print("Deployed", marker, {0:"present", 1:"missing"}.get(status,"unavailable"))
    run = read("block-run") or {}
    print("Latest run:", safe(run.get("scopeLabel")), safe(run.get("state")), safe(run.get("id")))
    print("Run counts:", {k:run.get(k) for k in ("total","recommendations","scopeOnly","noCandidates","noTarget")})
    events = run.get("events", [])
    for event in events:
        if event.get("stage") == "PARENT":
            print(safe(event.get("message")))
    cat = read("catalog")
    queue = {q["workOrderItemId"]:q for q in cat["queue"]}
    candidates = {c["id"]:c for c in cat["candidates"]}
    items = [s for s in cat["sources"] if str(s.get("workOrder")) == "4540021604" and
             str(s["location"].get("tower","")).strip().upper().endswith("3C")]
    print("WO 4540021604 / 3C measurements:", len(items))
    print("Queue:", collections.Counter((queue.get(s["id"]) or {}).get("status","none") for s in items))
    for s in items:
        q = queue.get(s["id"], {})
        if s["id"] == 3540:
            print("Measurement 3540 saved links:", s["existing"], "mapped", s["mapped"], "remaining", s["remaining"])
            print("Activity 2000:", safe(candidates.get(2000, {}).get("path")))
        if q.get("activityId"):
            print("PROPOSAL", s["id"], "activity", q["activityId"], "in catalog", q["activityId"] in candidates,
                  "eligible", s["eligible"], "existing", len(s["existing"]), "mapped", s["mapped"],
                  "remaining", s["remaining"], "status", safe(q["status"]))
    pending = [s for s in items if s["eligible"] and not s["existing"] and not s["mapped"] and
               not queue.get(s["id"], {}).get("activityId")]
    print("Pending", len(pending), "with review options", sum(bool(s.get("reviewOptions")) for s in pending))
    run_ids = {int(m.group(1)) for event in events if event.get("stage") == "PARENT"
               for m in [re.search(r"Measurement (\d+):", event.get("message",""))] if m}
    for s in [item for item in pending if item["id"] in run_ids] or pending[:12]:
        loc = s["location"]
        print("ITEM", s["id"], safe(s["boq"]), "floor", safe(loc.get("floor")), "floor ID", safe(loc.get("floorKey")), "options", s.get("reviewOptions", [])[:5])
        print("Reason:", safe(queue.get(s["id"], {}).get("reason","")))
    towers = {s["location"].get("towerKey") for s in items}
    schedule = [c for c in candidates.values() if c["location"].get("towerKey") in towers]
    print("Schedule activities:",len(schedule),"floor IDs:",collections.Counter(c["location"].get("floorKey") for c in schedule))
    seen = set()
    for c in schedule:
        label = c["path"].split("/")[-1].strip()
        if label in seen or not re.search("paint|clad|dado|floor|pcc|foundation|rail|waterproof|granite|lift|door|shaft|skirt|termite",label,re.I):
            continue
        seen.add(label)
        print("WBS",c["id"],safe(c["name"]),safe(c["path"]),safe(c["location"].get("floorRange") or c["location"].get("floor")))
    print("=== END DIAGNOSTIC ===")

try:
    check()
except (KeyboardInterrupt, EOFError):
    sys.exit("Cancelled.")
except Exception as exc:
    sys.exit("Check failed: " + type(exc).__name__)
'
'@
$tmp = [IO.Path]::GetTempFileName()
try {
    [IO.File]::WriteAllText($tmp, $remote.Replace("`r`n", "`n"), [Text.UTF8Encoding]::new($false))
    & $plink -ssh -t -noagent -l $user $server -m $tmp
    $code = $LASTEXITCODE
} finally {
    Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
}
exit $code
