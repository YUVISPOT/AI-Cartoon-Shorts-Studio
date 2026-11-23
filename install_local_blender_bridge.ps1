# AI Cartoon Shorts Studio - Windows 11 Local Blender Bridge Installer (PowerShell 5.1+)
param(
    [int]$Port = 17420,
    [string]$BlenderPath = "C:\Program Files (x86)\Steam\steamapps\common\Blender\blender.exe"
)

$ErrorActionPreference = "Stop"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " AI Cartoon Shorts Studio - Local Blender Bridge Setup" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

# 1. Detect Python launcher (py -3 preferred on Windows 11) and resolve real python.exe path
$pythonCmd = $null
$pythonExe = $null
if (Get-Command py -ErrorAction SilentlyContinue) {
    try {
        $ver = & py -3 --version 2>&1
        if ($LASTEXITCODE -eq 0) {
            $pythonCmd = "py"
            $pythonExe = (& py -3 -c "import sys; print(sys.executable)").Trim()
            if ($LASTEXITCODE -eq 0 -and $pythonExe) {
                Write-Host "[OK] Python detected: $ver (via py -3 -> $pythonExe)" -ForegroundColor Green
            } else {
                $pythonExe = $null
            }
        }
    } catch {
        $pythonExe = $null
    }
}
if (-not $pythonExe -and (Get-Command python -ErrorAction SilentlyContinue)) {
    try {
        $ver = & python --version 2>&1
        if ($LASTEXITCODE -eq 0) {
            $pythonCmd = "python"
            $pythonExe = (& python -c "import sys; print(sys.executable)").Trim()
            if ($LASTEXITCODE -eq 0 -and $pythonExe) {
                Write-Host "[OK] Python detected: $ver (via python -> $pythonExe)" -ForegroundColor Green
            } else {
                $pythonExe = $null
            }
        }
    } catch {
        $pythonExe = $null
    }
}
if (-not $pythonExe -or -not (Test-Path -LiteralPath $pythonExe)) {
    Write-Host "[ERROR] Python 3 executable not found. Install Python 3.10+ from python.org with 'py' launcher enabled." -ForegroundColor Red
    exit 1
}

# 2. Check Blender installation (Steam path first, then standard paths / PATH)
$resolvedBlender = $null
$candidates = @(
    $BlenderPath,
    "C:\Program Files (x86)\Steam\steamapps\common\Blender\blender.exe",
    "D:\Program Files (x86)\Steam\steamapps\common\Blender\blender.exe",
    "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe",
    "C:\Program Files\Blender Foundation\Blender 4.3\blender.exe",
    "C:\Program Files\Blender Foundation\Blender 4.2\blender.exe"
)
foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) {
        $resolvedBlender = $c
        break
    }
}
if (-not $resolvedBlender) {
    $cmdBlender = Get-Command blender -ErrorAction SilentlyContinue
    if ($cmdBlender) {
        $resolvedBlender = $cmdBlender.Source
    }
}

if ($resolvedBlender) {
    $bVer = & $resolvedBlender --version 2>&1 | Select-Object -First 1
    Write-Host "[OK] Blender detected: $bVer ($resolvedBlender)" -ForegroundColor Green
} else {
    Write-Host "[WARN] Blender not found at $BlenderPath. Bridge will still install, pass --blender when starting." -ForegroundColor Yellow
}

# 3. Create bridge workspace directories and config.json
$bridgeHome = Join-Path $env:USERPROFILE ".ai-cartoon-shorts-bridge"
$workDir = Join-Path $bridgeHome "work"
$logsDir = Join-Path $bridgeHome "logs"
New-Item -ItemType Directory -Force -Path $bridgeHome, $workDir, $logsDir | Out-Null

$configObj = @{
    port = $Port
    blenderPath = $resolvedBlender
    recommendedEngine = "EEVEE"
    recommendedPreset = "balanced"
    samples = 32
    resolution = "720x1280"
}
$configPath = Join-Path $bridgeHome "config.json"
$configObj | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $configPath -Encoding UTF8
Write-Host "[OK] Bridge directories and config ready at $bridgeHome" -ForegroundColor Green

# 4. Locate and verify integrity of local_blender_bridge.py in current folder (supports spaces in path)
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$bridgeScript = [System.IO.Path]::GetFullPath((Join-Path $scriptDir "local_blender_bridge.py"))
if (-not (Test-Path -LiteralPath $bridgeScript)) {
    Write-Host "[ERROR] local_blender_bridge.py was not found next to this installer ($scriptDir)." -ForegroundColor Red
    Write-Host "Download local_blender_bridge.py from Studio Stage 6 -> Blender Bridge Settings into $scriptDir and re-run." -ForegroundColor Yellow
    exit 1
}

$rawBridgeText = Get-Content -LiteralPath $bridgeScript -Raw -Encoding UTF8
$trimmedBridge = ($rawBridgeText -replace "^\uFEFF", "").TrimStart()
if ([string]::IsNullOrWhiteSpace($trimmedBridge)) {
    Write-Host "[ERROR] local_blender_bridge.py is empty." -ForegroundColor Red
    exit 1
}
$headLower = $trimmedBridge.Substring(0, [Math]::Min(2048, $trimmedBridge.Length)).ToLowerInvariant()
if ($trimmedBridge.StartsWith("<") -or $headLower.Contains("<!doctype html") -or $headLower.Contains("<html") -or $headLower.Contains("cookie check")) {
    Write-Host "[ERROR] Invalid local_blender_bridge.py: file contains an HTML page (e.g. 'Cookie check') instead of Python source code." -ForegroundColor Red
    Write-Host "Re-download local_blender_bridge.py from Studio Stage 6 -> Blender Bridge Settings (do not save a browser redirect/HTML page)." -ForegroundColor Yellow
    exit 1
}
if ($trimmedBridge.Length -lt 5000 -or -not ($trimmedBridge.Contains("SCENE_BUILDER_SOURCE") -and $trimmedBridge.Contains("def create_bridge_server") -and $trimmedBridge.Contains("ThreadingHTTPServer"))) {
    Write-Host "[ERROR] local_blender_bridge.py appears incomplete or corrupted (missing expected bridge symbols)." -ForegroundColor Red
    exit 1
}

& $pythonExe -m py_compile $bridgeScript
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] local_blender_bridge.py failed Python syntax validation (py_compile)." -ForegroundColor Red
    exit 1
}
Write-Host "[OK] Verified local_blender_bridge.py integrity and Python syntax ($bridgeScript)." -ForegroundColor Green

# 5. Duplicate-process protection: clean up any previously running local_blender_bridge.py instance
$pidFile = Join-Path $logsDir "bridge.pid"
$stoppedExisting = $false
try {
    $bridgeProcs = Get-CimInstance Win32_Process -Filter "Name LIKE 'python%'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -like "*local_blender_bridge.py*" }
    foreach ($bp in $bridgeProcs) {
        Write-Host "[INFO] Stopping existing Local Blender Bridge process (PID $($bp.ProcessId))..." -ForegroundColor Yellow
        Stop-Process -Id $bp.ProcessId -Force -ErrorAction SilentlyContinue
        $stoppedExisting = $true
    }
} catch {}
if (Test-Path -LiteralPath $pidFile) {
    try {
        $oldPid = [int]((Get-Content -LiteralPath $pidFile -Raw).Trim())
        if ($oldPid -gt 0) {
            $oldProc = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
            if ($oldProc -and $oldProc.ProcessName -like "python*") {
                Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
                $stoppedExisting = $true
            }
        }
    } catch {}
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}
if ($stoppedExisting) {
    Start-Sleep -Milliseconds 500
}
try {
    $existingHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -Method Get -TimeoutSec 1 -ErrorAction Stop
    if ($existingHealth -and $existingHealth.ok) {
        Write-Host "[ERROR] Port $Port is still occupied by an active process after cleanup. Stop it and re-run." -ForegroundColor Red
        exit 1
    }
} catch {}

# 6. Start bridge in background using properly quoted single ArgumentList string + verify health + print pairing code
$logOut = Join-Path $logsDir "bridge-stdout.log"
$logErr = Join-Path $logsDir "bridge-stderr.log"
$argLine = '"' + $bridgeScript + '" --port ' + $Port
if ($resolvedBlender) {
    $argLine += ' --blender "' + $resolvedBlender + '"'
}

Write-Host "[INFO] Starting Local Blender Bridge on http://127.0.0.1:$Port ..." -ForegroundColor Cyan
Write-Host "[INFO] Python Exe : $pythonExe" -ForegroundColor DarkGray
Write-Host "[INFO] Arguments  : $argLine" -ForegroundColor DarkGray
$proc = Start-Process -FilePath $pythonExe -ArgumentList $argLine -RedirectStandardOutput $logOut -RedirectStandardError $logErr -PassThru -WindowStyle Minimized
if ($proc -and $proc.Id) {
    Set-Content -LiteralPath $pidFile -Value "$($proc.Id)" -Encoding ASCII
}

$healthy = $false
for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 600
    if ($proc.HasExited) {
        break
    }
    try {
        $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -Method Get -TimeoutSec 2
        if ($resp.ok) {
            $healthy = $true
            Write-Host "[OK] Bridge health check passed! (PID $($proc.Id))" -ForegroundColor Green
            Write-Host "     Blender Detected : $($resp.hardware.blenderDetected) ($($resp.hardware.blenderVersion))"
            Write-Host "     GPUs             : $(($resp.hardware.gpus) -join ', ')"
            Write-Host "     System RAM       : $($resp.hardware.ramGb) GB"
            break
        }
    } catch {}
}

if (Test-Path -LiteralPath $logOut) {
    Write-Host ""
    Get-Content -LiteralPath $logOut
}

if (-not $healthy) {
    Write-Host "[ERROR] Bridge failed to respond on http://127.0.0.1:$Port/health. Check $logErr" -ForegroundColor Red
    if (Test-Path -LiteralPath $logErr) { Get-Content -LiteralPath $logErr }
    exit 1
}
