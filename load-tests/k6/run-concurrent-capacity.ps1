$ErrorActionPreference = 'Stop'
function Ask($Label, $Default) {
  $answer = Read-Host "$Label [$Default]"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
  return $answer
}
try {
  $env:BASE_URL = Ask 'SETU base URL (prefer HTTPS)' 'http://202.21.35.57'
  $env:PROJECT_ID = Ask 'Project ID' '7'
  $env:CAPACITY_PROFILE = Ask 'Workload (mixed or cache)' 'mixed'
  $env:CAPACITY_START = Ask 'Start VUs' '5'
  $env:CAPACITY_END = Ask 'End VUs' '100'
  $env:CAPACITY_STEP = Ask 'Step VUs' '5'
  $env:CAPACITY_SECONDS = Ask 'Seconds per step' '180'
  $env:K6_USERNAME = Read-Host 'Test account username'
  $secret = Read-Host 'Test account password' -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  try { $env:K6_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  $env:CAPACITY_SSH = Read-Host 'Optional SSH target with key login (blank for manual PuTTY metrics)'
  $ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
  if (Test-Path -LiteralPath $ssh) { $env:CAPACITY_SSH_EXE = $ssh }
  $localK6 = Join-Path $PSScriptRoot 'tools\k6\current\k6.exe'
  if (Test-Path -LiteralPath $localK6) { $env:CAPACITY_K6 = $localK6 }
  elseif (-not (Get-Command k6 -ErrorAction SilentlyContinue)) {
    & (Join-Path $PSScriptRoot 'scripts\bootstrap-k6.ps1')
    if (-not (Test-Path -LiteralPath $localK6)) { throw 'k6 installation failed.' }
    $env:CAPACITY_K6 = $localK6
  }
  Write-Host 'Run only during an agreed test window. Login and GET requests only; no business-data submissions.'
  if ((Read-Host 'Type RUN to begin') -cne 'RUN') { return }
  $env:CAPACITY_CONFIRM = 'RUN'
  & node (Join-Path $PSScriptRoot 'scripts\run-concurrent-capacity.cjs')
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
} finally {
  Remove-Item Env:K6_PASSWORD -ErrorAction SilentlyContinue
}
