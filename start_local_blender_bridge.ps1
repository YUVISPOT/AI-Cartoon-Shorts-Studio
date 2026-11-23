# AI Cartoon Shorts Studio - Start Local Blender Bridge (Windows 11 PowerShell 5.1+)
param(
    [int]$Port = 17420,
    [string]$BlenderPath = ""
)

$ErrorActionPreference = "Stop"
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$bridgeScript = [System.IO.Path]::GetFullPath((Join-Path $scriptDir "local_blender_bridge.py"))

if (-not (Test-Path -LiteralPath $bridgeScript)) {
    Write-Host "[ERROR] local_blender_bridge.py not found in $scriptDir" -ForegroundColor Red
    exit 1
}

# 1. Detect Python launcher (py -3 preferred on Windows 11) and resolve real python.exe path
$pythonExe = $null
if (Get-Command py -ErrorAction SilentlyContinue) {
    try {
        $ver = & py -3 --version 2>&1
        if ($LASTEXITCODE -eq 0) {
            $pythonExe = (& py -3 -c "import sys; print(sys.executable)").Trim()
            if ($LASTEXITCODE -ne 0 -or -not $pythonExe) {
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
            $pythonExe = (& python -c "import sys; print(sys.executable)").Trim()
            if ($LASTEXITCODE -ne 0 -or -not $pythonExe) {
                $pythonExe = $null
            }
        }
    } catch {
        $pythonExe = $null
    }
}
if (-not $pythonExe -or -not (Test-Path -LiteralPath $pythonExe)) {
    Write-Host "[ERROR] Python 3 not found. Please install Python 3.10+." -ForegroundColor Red
    exit 1
}

# 2. Verify integrity & Python syntax (HTML / Cookie check rejection + py_compile)
$rawBridgeText = Get-Content -LiteralPath $bridgeScript -Raw -Encoding UTF8
$trimmedBridge = ($rawBridgeText -replace "^\uFEFF", "").TrimStart()
if ([string]::IsNullOrWhiteSpace($trimmedBridge)) {
    Write-Host "[ERROR] local_blender_bridge.py is empty." -ForegroundColor Red
    exit 1
}
$headLower = $trimmedBridge.Substring(0, [Math]::Min(2048, $trimmedBridge.Length)).ToLowerInvariant()
if ($trimmedBridge.StartsWith("<") -or $headLower.Contains("<!doctype html") -or $headLower.Contains("<html") -or $headLower.Contains("cookie check")) {
    Write-Host "[ERROR] Invalid local_blender_bridge.py: file contains HTML instead of Python source code." -ForegroundColor Red
    Write-Host "Re-download local_blender_bridge.py from Studio Stage 6 -> Blender Bridge Settings." -ForegroundColor Yellow
    exit 1
}
if ($trimmedBridge.Length -lt 5000 -or -not ($trimmedBridge.Contains("SCENE_BUILDER_SOURCE") -and $trimmedBridge.Contains("def create_bridge_server") -and $trimmedBridge.Contains("ThreadingHTTPServer"))) {
    Write-Host "[ERROR] local_blender_bridge.py is incomplete or corrupted (missing expected bridge symbols)." -ForegroundColor Red
    exit 1
}

& $pythonExe -m py_compile $bridgeScript
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] local_blender_bridge.py failed Python syntax validation (py_compile)." -ForegroundColor Red
    exit 1
}

# 3. Prepare workspace logs directory and resolve Blender path (explicit parameter or saved config.json)
$bridgeHome = Join-Path $env:USERPROFILE ".ai-cartoon-shorts-bridge"
$workDir = Join-Path $bridgeHome "work"
$logsDir = Join-Path $bridgeHome "logs"
New-Item -ItemType Directory -Force -Path $bridgeHome, $workDir, $logsDir | Out-Null

$resolvedBlender = $null
if ($BlenderPath) {
    $resolvedBlender = $BlenderPath
} else {
    $configPath = Join-Path $bridgeHome "config.json"
    if (Test-Path -LiteralPath $configPath) {
        try {
            $cfg = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($cfg -and $cfg.blenderPath -and (Test-Path -LiteralPath $cfg.blenderPath)) {
                $resolvedBlender = $cfg.blenderPath
            }
        } catch {}
    }
}

# 4. Duplicate-process protection: reuse healthy running bridge or clean up stale instance
$pidFile = Join-Path $logsDir "bridge.pid"
$logOut = Join-Path $logsDir "bridge-stdout.log"
$logErr = Join-Path $logsDir "bridge-stderr.log"

try {
    $existingHealth = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -Method Get -TimeoutSec 2 -ErrorAction Stop
    if ($existingHealth -and $existingHealth.ok) {
        Write-Host "[OK] Local Blender Bridge is already running on http://127.0.0.1:$Port." -ForegroundColor Green
        Write-Host "     Blender Detected : $($existingHealth.hardware.blenderDetected) ($($existingHealth.hardware.blenderVersion))"
        Write-Host "     GPUs             : $(($existingHealth.hardware.gpus) -join ', ')"
        Write-Host "     System RAM       : $($existingHealth.hardware.ramGb) GB"
        if (Test-Path -LiteralPath $logOut) {
            Write-Host ""
            Get-Content -LiteralPath $logOut
        }
        exit 0
    }
} catch {}

$stoppedStale = $false
try {
    $staleProcs = Get-CimInstance Win32_Process -Filter "Name LIKE 'python%'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -like "*local_blender_bridge.py*" }
    foreach ($sp in $staleProcs) {
        Write-Host "[INFO] Cleaning up unresponsive bridge process (PID $($sp.ProcessId))..." -ForegroundColor Yellow
        Stop-Process -Id $sp.ProcessId -Force -ErrorAction SilentlyContinue
        $stoppedStale = $true
    }
} catch {}
if (Test-Path -LiteralPath $pidFile) {
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}
if ($stoppedStale) {
    Start-Sleep -Milliseconds 500
}

# 5. Launch bridge using resolved $pythonExe and properly quoted $argLine + verify health
$argLine = '"' + $bridgeScript + '" --port ' + $Port
if ($resolvedBlender) {
    $argLine += ' --blender "' + $resolvedBlender + '"'
}

Write-Host "Starting AI Cartoon Shorts Studio Local Blender Bridge on http://127.0.0.1:$Port ..." -ForegroundColor Cyan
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
