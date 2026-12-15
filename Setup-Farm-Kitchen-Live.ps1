# One-time setup for the Farm Kitchen live pilot (#96). Windows PowerShell 5.1, no installs.
# Clones the public repository and checks out the pilot branch. No token is needed.
#   powershell -NoProfile -ExecutionPolicy Bypass -File Setup-Farm-Kitchen-Live.ps1
#   ... -Path D:\somewhere\live      (default: %USERPROFILE%\hck\live)
#   ... -Branch intake/38-loopback-pilot
param(
  [string]$Path = (Join-Path $env:USERPROFILE 'hck\live'),
  [string]$Branch = 'intake/38-loopback-pilot'
)
$ErrorActionPreference = 'Stop'
$Repo = 'https://github.com/mna42603/haven-creek-kitchen.git'

function Fail([string]$Message) { Write-Host $Message -ForegroundColor Red; exit 1 }

if ($Branch -notmatch '^[A-Za-z0-9][\w./-]{0,99}$' -or $Branch -match '\.\.') { Fail 'Branch names may use letters, digits and . _ / - only.' }
$git = Get-Command git.exe -ErrorAction SilentlyContinue
if (-not $git) {
  $candidate = Join-Path $env:ProgramFiles 'Git\cmd\git.exe'
  if (Test-Path -LiteralPath $candidate) { $env:Path = (Split-Path $candidate) + ';' + $env:Path } else { Fail 'Git for Windows is needed. Nothing was installed or changed.' }
}
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { Fail 'Node.js 24 is needed on PATH. Nothing was installed or changed.' }
$major = & node.exe -e "process.stdout.write(process.versions.node.split('.')[0])"
if ($major -ne '24') { Fail "Node.js 24 is needed (found $major). Nothing was installed or changed." }
$venv = Join-Path $env:LOCALAPPDATA 'HavenCreekWorker\venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $venv)) { Write-Host 'Note: the reader venv was not found. Set it up with worker\setup\setup-windows.ps1 before scanning.' -ForegroundColor Yellow }

$Path = [IO.Path]::GetFullPath($Path)
if (Test-Path -LiteralPath $Path) {
  if (-not (Test-Path -LiteralPath (Join-Path $Path '.git'))) {
    if (@(Get-ChildItem -LiteralPath $Path -Force).Count -gt 0) { Fail "$Path exists and is not a clone. Choose another -Path." }
  } else {
    $origin = (& git.exe -C $Path remote get-url origin).Trim()
    if ($origin -notmatch '^https://github\.com/mna42603/haven-creek-kitchen(\.git)?/?$') { Fail "$Path is a different repository. Choose another -Path." }
    if (& git.exe -C $Path status --porcelain --untracked-files=no) { Fail "$Path has local changes. Leave them alone or choose another -Path." }
    & git.exe -C $Path fetch --no-tags origin "+refs/heads/$($Branch):refs/remotes/origin/$($Branch)"
    if ($LASTEXITCODE -ne 0) { Fail "Could not fetch $Branch." }
    & git.exe -C $Path checkout -B $Branch --track "origin/$($Branch)"
    if ($LASTEXITCODE -ne 0) { Fail "Could not check out $Branch." }
    Write-Host "Updated $Path to $Branch."
    Write-Host "Start it with: $Path\Start-Farm-Kitchen-Live.cmd"
    exit 0
  }
}
New-Item -ItemType Directory -Force -Path (Split-Path $Path) | Out-Null
& git.exe clone --branch $Branch $Repo $Path
if ($LASTEXITCODE -ne 0) { Fail 'Clone failed. Check the network and try again.' }
Write-Host "Cloned $Branch into $Path."
Write-Host "Start it with: $Path\Start-Farm-Kitchen-Live.cmd"
