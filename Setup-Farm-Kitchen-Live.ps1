# One-time setup for the Farm Kitchen live pilot (#96). Windows PowerShell 5.1, no installs.
# Clones the public repository and checks out the pilot branch. No token is needed.
#   powershell -NoProfile -ExecutionPolicy Bypass -File Setup-Farm-Kitchen-Live.ps1
#   ... -Path D:\somewhere\live      (default: %USERPROFILE%\hck\live)
#   ... -Branch intake/38-loopback-pilot
# Running it again updates the clone fast-forward only. It never follows rewritten history,
# never drops local commits and never discards local edits (#97 F1).
param(
  [string]$Path = (Join-Path $env:USERPROFILE 'hck\live'),
  [string]$Branch = 'intake/38-loopback-pilot'
)
$ErrorActionPreference = 'Stop'
$Repo = 'https://github.com/mna42603/haven-creek-kitchen.git'

$noHooks = $null
function Fail([string]$Message) {
  if ($noHooks) { Remove-Item -LiteralPath $noHooks -Recurse -Force -ErrorAction SilentlyContinue }
  Write-Host $Message -ForegroundColor Red; exit 1
}

if ($Branch -notmatch '^[A-Za-z0-9][\w./-]{0,99}$' -or $Branch -match '\.\.|//|/\.|/$|\.$|\.lock(/|$)') { Fail 'Branch names may use letters, digits and . _ / - only.' }
# Absolute paths only, resolved before touching the clone (#97 F6). PowerShell never runs
# programs from the current folder by bare name.
function Find-Tool([string]$Name, [string[]]$Known) {
  $found = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found -and [IO.Path]::IsPathRooted($found.Source)) { return $found.Source }
  foreach ($candidate in $Known) { if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate } }
  return $null
}
$gitExe = Find-Tool 'git.exe' @((Join-Path $env:ProgramFiles 'Git\cmd\git.exe'))
if (-not $gitExe) { Fail 'Git for Windows is needed. Nothing was installed or changed.' }
$nodeExe = Find-Tool 'node.exe' @((Join-Path $env:ProgramFiles 'nodejs\node.exe'))
if (-not $nodeExe) { Fail 'Node.js 24 is needed. Nothing was installed or changed.' }
$major = & $nodeExe -e "process.stdout.write(process.versions.node.split('.')[0])"
if ($major -ne '24') { Fail "Node.js 24 is needed (found $major). Nothing was installed or changed." }
$venv = Join-Path $env:LOCALAPPDATA 'HavenCreekWorker\venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $venv)) { Write-Host 'Note: the reader venv was not found. Set it up with worker\setup\setup-windows.ps1 before scanning.' -ForegroundColor Yellow }

# No hooks and no GIT_* settings from this session (#97 F7).
Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_*' } | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
$env:GIT_TERMINAL_PROMPT = '0'
$noHooks = Join-Path ([IO.Path]::GetTempPath()) ('hck-live-no-hooks-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $noHooks | Out-Null
function Invoke-Git { & $gitExe -c "core.hooksPath=$noHooks" -c core.fsmonitor=false @args }

try {
  $Path = [IO.Path]::GetFullPath($Path)
  if (Test-Path -LiteralPath $Path) {
    if (-not (Test-Path -LiteralPath (Join-Path $Path '.git'))) {
      if (@(Get-ChildItem -LiteralPath $Path -Force).Count -gt 0) { Fail "$Path exists and is not a clone. Choose another -Path." }
    } else {
      $origin = (Invoke-Git -C $Path remote get-url origin | Out-String).Trim()
      if ($origin -notmatch '^https://github\.com/mna42603/haven-creek-kitchen(\.git)?/?$') { Fail "$Path is a different repository. Choose another -Path." }
      if (Invoke-Git -C $Path status --porcelain --untracked-files=no) { Fail "$Path has local changes. Nothing was changed; commit or discard them first." }
      Invoke-Git -C $Path fetch --no-tags --quiet $Repo "+refs/heads/$($Branch):refs/remotes/origin/$($Branch)"
      if ($LASTEXITCODE -ne 0) { Fail "Could not fetch $Branch. Nothing was changed." }
      $target = (Invoke-Git -C $Path rev-parse --verify --quiet "refs/remotes/origin/$($Branch)^{commit}" | Out-String).Trim()
      Invoke-Git -C $Path rev-parse --verify --quiet "refs/heads/$($Branch)" | Out-Null
      if ($LASTEXITCODE -eq 0) {
        # Check ancestry of the local branch tip before switching, so a refusal leaves HEAD unchanged.
        $localTip = (Invoke-Git -C $Path rev-parse --verify --quiet "refs/heads/$($Branch)" | Out-String).Trim()
        Invoke-Git -C $Path merge-base --is-ancestor $localTip $target
        if ($LASTEXITCODE -ne 0) { Fail "Not updating: GitHub's $Branch does not build on your local $Branch (history was rewritten, or there are local commits). Nothing was changed." }
        $current = (Invoke-Git -C $Path symbolic-ref --short -q HEAD | Out-String).Trim()
        if ($current -ne $Branch) {
          Invoke-Git -C $Path checkout --quiet $Branch
          if ($LASTEXITCODE -ne 0) { Fail "Could not switch to $Branch. Nothing was changed." }
        }
        Invoke-Git -C $Path merge --ff-only --quiet $target
        if ($LASTEXITCODE -ne 0) { Fail "Could not fast-forward $Branch. Nothing was changed." }
      } else {
        # First time on this branch in this clone: create it at GitHub's commit (no reset of anything).
        Invoke-Git -C $Path checkout --quiet -b $Branch --track "origin/$($Branch)"
        if ($LASTEXITCODE -ne 0) { Fail "Could not check out $Branch. Nothing was changed." }
      }
      Write-Host "Updated $Path to $Branch (fast-forward only)."
      Write-Host "Start it with: $Path\Start-Farm-Kitchen-Live.cmd"
      Remove-Item -LiteralPath $noHooks -Recurse -Force -ErrorAction SilentlyContinue
      exit 0
    }
  }
  New-Item -ItemType Directory -Force -Path (Split-Path $Path) | Out-Null
  Invoke-Git clone --quiet --branch $Branch $Repo $Path
  if ($LASTEXITCODE -ne 0) { Fail 'Clone failed. Check the network and try again.' }
  Write-Host "Cloned $Branch into $Path."
  Write-Host "Start it with: $Path\Start-Farm-Kitchen-Live.cmd"
} finally {
  Remove-Item -LiteralPath $noHooks -Recurse -Force -ErrorAction SilentlyContinue
}
