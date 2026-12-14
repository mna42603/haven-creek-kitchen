<#
.SYNOPSIS
  Haven Creek recognition worker (#23) - Windows desktop setup. Idempotent.

.DESCRIPTION
  Run in Windows PowerShell 5.1+ or PowerShell 7 (NOT Git Bash), from the
  repository's worker folder:

      powershell -ExecutionPolicy Bypass -File .\setup\setup-windows.ps1 -ReportOnly
      powershell -ExecutionPolicy Bypass -File .\setup\setup-windows.ps1
      powershell -ExecutionPolicy Bypass -File .\setup\setup-windows.ps1 -PullModel -Benchmark

  What it does, in order (each step is skipped when already done):
    1. Collects hardware facts (CPU, RAM, GPU/VRAM, free disk, Windows build,
       Python, Ollama) into <InstallDir>\hardware-facts.json. No network.
    2. Stops here with -ReportOnly.
    3. Creates a Python venv in <InstallDir>\venv, installs pip $PipVersion, and
       installs the worker requirements from hash-locked files with
       --require-hashes (and PaddleOCR unless -SkipPaddle).
    4. Never installs Ollama itself. If Ollama is missing it prints the command
       for the owner to run. If OLLAMA_HOST is set it prints a neutral note when
       that setting is not loopback-only. It never sets, changes or unsets
       OLLAMA_HOST and does not assume which interfaces Ollama binds to.
    5. Pulls the vision model ONLY with -PullModel (downloads ~2 GB for
       qwen3-vl:2b-instruct; larger models are a separate decision). Checks the
       model manifest against the digest recorded in setup\model-digests.json.
    6. Caches PaddleOCR model weights (one-time download of public weights) and
       checks them against the recorded digests.
    7. Runs the offline selftest; with -Benchmark runs the synthetic-fixture
       evaluation and writes eval-*.json into <InstallDir> (not the repo).

  It never asks for, stores or prints the worker token. Set HCK_WORKER_TOKEN
  separately when #21 provides one. It sends no recipe data anywhere: the
  model download and pip packages are the only network use.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'HavenCreekWorker'),
  [string]$Model = 'qwen3-vl:2b-instruct',
  [string]$PythonVersion = '3.12',
  [ValidateRange(1, 65535)]
  [int]$OllamaPort = 11434,
  [switch]$ReportOnly,
  [switch]$PullModel,
  [switch]$SkipPaddle,
  [switch]$Benchmark
)

# Pinned pip for the venv (#44).
$PipVersion = '26.3.1'

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$WorkerDir = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $WorkerDir 'hck_worker'))) {
  throw "Run this from a checkout: expected $WorkerDir\hck_worker"
}
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

function Write-Step($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Test-LoopbackOllamaHost([string]$Value) {
  # True when an OLLAMA_HOST value names a loopback address (with or without scheme/port).
  if (-not $Value) { return $true }
  $v = $Value.Trim() -replace '^https?://', ''
  $v = $v -replace ':\d+$', ''
  $v = $v.Trim('[', ']')
  return ($v -in @('127.0.0.1', 'localhost', '::1'))
}
function Get-OllamaHostSetting {
  # Read-only: checks the process, then the user and machine environment. Never writes.
  foreach ($scope in @('Process', 'User', 'Machine')) {
    $v = [Environment]::GetEnvironmentVariable('OLLAMA_HOST', $scope)
    if ($v) { return [ordered]@{ set = $true; scope = $scope; loopbackOnly = (Test-LoopbackOllamaHost $v) } }
  }
  return [ordered]@{ set = $false; scope = $null; loopbackOnly = $true }
}
function Test-Cmd($name) { return [bool](Get-Command $name -ErrorAction SilentlyContinue) }
function Get-NativeOutput([scriptblock]$Block) {
  # Windows PowerShell 5.1 turns native stderr into terminating errors under 'Stop'.
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { return ((& $Block 2>&1) | ForEach-Object { "$_" }) -join "`n" } catch { return $null } finally { $ErrorActionPreference = $old }
}
function Invoke-Checked([string]$What, [scriptblock]$Block) {
  & $Block
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
}

# ---------------------------------------------------------------- 1. facts
Write-Step 'Collecting hardware facts (local only)'
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$cs = Get-CimInstance Win32_ComputerSystem
$os = Get-CimInstance Win32_OperatingSystem
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  [ordered]@{ name = $_.Name; driver = $_.DriverVersion; adapterRamMB_unreliableAbove4GB = [math]::Round(($_.AdapterRAM / 1MB)) }
})
$nvidia = $null
if (Test-Cmd 'nvidia-smi') {
  $nvidia = Get-NativeOutput { nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader }
}
$drive = Get-PSDrive -Name ((Split-Path -Qualifier $InstallDir).TrimEnd(':'))
$ollamaPath = (Get-Command ollama -ErrorAction SilentlyContinue)
$ollamaVersion = $null; $ollamaModels = $null
if ($ollamaPath) {
  $ollamaVersion = Get-NativeOutput { ollama --version }
  $ollamaModels = Get-NativeOutput { ollama list }
}
$py = $null
if (Test-Cmd 'py') { $py = Get-NativeOutput { py "-$PythonVersion" --version } }
$facts = [ordered]@{
  collected      = (Get-Date).ToString('s')
  cpu            = $cpu.Name
  cores          = $cpu.NumberOfCores
  logicalCpus    = $cpu.NumberOfLogicalProcessors
  ramGB          = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
  gpus           = $gpus
  nvidiaSmi      = $nvidia
  freeDiskGB     = [math]::Round($drive.Free / 1GB, 1)
  installDrive   = $drive.Name
  windows        = "$($os.Caption) $($cv.DisplayVersion) build $($cv.CurrentBuild).$($cv.UBR)"
  powershell     = $PSVersionTable.PSVersion.ToString()
  python         = $py
  ollama         = $ollamaVersion
  ollamaModels   = $ollamaModels
  ollamaHost     = (Get-OllamaHostSetting)   # set/scope/loopbackOnly only; the value is not recorded
  workerOllamaUrl = "http://127.0.0.1:$OllamaPort"
}
$factsPath = Join-Path $InstallDir 'hardware-facts.json'
$facts | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $factsPath
$facts | ConvertTo-Json -Depth 5 | Write-Host
Write-Host "Saved $factsPath (contains no secrets and no computer name; review before sharing)."
Write-Warning "Never post hardware-facts.json or eval-*.json in this public repository or anywhere public. Send them to the owner privately."
if ($ReportOnly) { return }

# ---------------------------------------------------------------- 3. python venv
Write-Step "Python $PythonVersion virtual environment"
if (-not $py -or $py -notmatch 'Python 3\.') {
  Write-Warning "Python $PythonVersion not found. Install it (owner action), then re-run:"
  Write-Host  "    winget install --id Python.Python.$PythonVersion -e"
  exit 1
}
$venv = Join-Path $InstallDir 'venv'
$vpy = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path $vpy)) { Invoke-Checked 'venv' { & py "-$PythonVersion" -m venv $venv } }
Invoke-Checked 'pip install' { & $vpy -m pip install --disable-pip-version-check -q "pip==$PipVersion" }
Invoke-Checked 'worker requirements' { & $vpy -m pip install --disable-pip-version-check -q --require-hashes -r (Join-Path $WorkerDir 'requirements-dev.lock') }
if (-not $SkipPaddle) {
  Invoke-Checked 'PaddleOCR requirements' { & $vpy -m pip install --disable-pip-version-check -q --require-hashes -r (Join-Path $WorkerDir 'requirements-ocr.lock') }
}

# ---------------------------------------------------------------- 4. ollama
Write-Step 'Ollama (local vision model host)'
$engines = @()
if (-not $SkipPaddle) { $engines += 'paddle' }
if (-not $ollamaPath) {
  Write-Warning 'Ollama is not installed. This script does not install it. Owner action, then re-run:'
  Write-Host  '    winget install --id Ollama.Ollama -e'
} else {
  $hostSetting = Get-OllamaHostSetting
  if ($hostSetting.set -and -not $hostSetting.loopbackOnly) {
    Write-Warning "OLLAMA_HOST is set ($($hostSetting.scope) environment) and is not loopback-only. This script leaves it unchanged. See worker/setup/HARDWARE-FACTS.md, 'Ollama binding'."
  }
  # ---------------------------------------------------------------- 5. model
  $hasModel = ($ollamaModels -match [regex]::Escape($Model))
  if ($PullModel -and -not $hasModel) {
    Write-Step "Pulling $Model (one-time download)"
    Invoke-Checked 'ollama pull' { & ollama pull $Model }
    $hasModel = $true
  } elseif (-not $hasModel) {
    Write-Host "Model $Model not present. Re-run with -PullModel when approved."
  }
  if ($hasModel) {
    # Every run: the local manifest must match the recorded digest (#44).
    & $vpy (Join-Path $PSScriptRoot 'check_model_digests.py') ollama --model $Model
    if ($LASTEXITCODE -ne 0) {
      throw "Model $Model does not match the digest recorded in setup\model-digests.json (or has none recorded)."
    } else {
      $engines += 'ollama'
    }
  }
}

# ---------------------------------------------------------------- 6. paddle weights
$env:PYTHONPATH = $WorkerDir
# The worker always talks to Ollama on loopback, whatever interfaces Ollama binds to.
$env:HCK_OLLAMA_URL = "http://127.0.0.1:$OllamaPort"
$env:HCK_OLLAMA_MODEL = $Model
if (-not $SkipPaddle) {
  Write-Step 'Caching PaddleOCR model weights'
  Invoke-Checked 'PaddleOCR weights' { & $vpy -c "from hck_worker.engines.paddle import PaddleEngine; PaddleEngine(); print('paddle ready')" }
  Invoke-Checked 'PaddleOCR weight digests' { & $vpy (Join-Path $PSScriptRoot 'check_model_digests.py') paddle }
}
$env:PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK = 'True'

# ---------------------------------------------------------------- 7. tests and selftest
Write-Step 'Worker unit tests (synthetic fixtures, mock server)'
Push-Location $WorkerDir
try {
  Invoke-Checked 'unit tests' { & $vpy -m pytest -q -p no:cacheprovider }
  if ($engines.Count -gt 0) {
    $env:HCK_ENGINES = ($engines -join ',')
    Write-Step "Selftest with engines: $($env:HCK_ENGINES)"
    Invoke-Checked 'selftest' { & $vpy -m hck_worker selftest }
  }
  if ($Benchmark) {
    $env:HCK_EVAL_MACHINE = "target desktop"
    $configs = @('opencv', 'native-pdf')
    if ($engines -contains 'paddle') { $configs += 'paddle' }
    if ($engines -contains 'ollama') { $configs += 'ollama' }
    if (($engines -contains 'paddle') -and ($engines -contains 'ollama')) { $configs += 'paddle+ollama' }
    foreach ($c in $configs) {
      $safe = $c -replace '\+', '-'
      $out = Join-Path $InstallDir "eval-$safe.json"
      Write-Step "Benchmark $c -> $out"
      Invoke-Checked "benchmark $c" { & $vpy eval\run_eval.py --config $c --ollama-url $env:HCK_OLLAMA_URL --ollama-model $Model --out $out }
    }
    Write-Host 'Send the eval-*.json files and hardware-facts.json to the #23 owner privately (synthetic results and hardware facts only).'
    Write-Warning 'Never post hardware-facts.json or eval-*.json in this public repository or anywhere public.'
  }
} finally {
  Pop-Location
}
Write-Step 'Done. Re-running this script is safe.'
