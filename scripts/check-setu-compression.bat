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
Write-Host "SETU Project 7 | $server | Nginx compression check"
Write-Host 'Verify the SSH host key against your trusted PuTTY record before accepting it.'
$user = (Read-Host 'SSH username [root]').Trim()
if (!$user) { $user = 'root' }
if ($user -notmatch '^[a-zA-Z_][a-zA-Z0-9_.-]*$') { throw 'Invalid SSH username' }
$remote = @'
exec python3 -c '
import sys, http.client, json, getpass, gzip, warnings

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
    sizes = []
    for requested in ("identity", "gzip"):
        conn = http.client.HTTPConnection("127.0.0.1", 80, timeout=60)
        conn.request("GET", "/api/projects/7/schedule", headers={
            "Host":"45.118.181.42", "X-Project-Id":"7",
            "Authorization":"Bearer " + token, "Accept-Encoding":requested})
        r = conn.getresponse()
        encoding = r.getheader("Content-Encoding", "identity").lower()
        print("Requested:", requested, "| HTTP", r.status, "| Encoding:", encoding)
        if r.status != 200:
            sys.exit("Schedule unavailable. Check project access, route and Nginx.")
        if "application/json" not in r.getheader("Content-Type", "").lower():
            sys.exit("Expected JSON, received a different response.")
        body = r.read()
        conn.close()
        if encoding not in ("identity", "gzip") or (requested == "identity" and encoding != "identity"):
            sys.exit("Unexpected encoding. Cannot compare.")
        json.loads(gzip.decompress(body) if encoding == "gzip" else body)
        sizes.append(len(body))
        print("Response body:", len(body), "bytes")
    if encoding == "gzip":
        print("RESULT: Gzip verified. Body size reduction: %.1f%%" % (100 * (1 - sizes[1] / sizes[0])))
    else:
        print("RESULT: Gzip not applied to this schedule response.")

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
