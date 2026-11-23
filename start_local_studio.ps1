# AI Cartoon Shorts Studio - Start Local Studio Server on http://localhost:3000 (Windows 11 PowerShell 5.1+)
param(
    [int]$Port = 3000
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "[ERROR] Node.js 20+ is required to run AI Cartoon Shorts Studio locally." -ForegroundColor Red
    exit 1
}

if (-not (Test-Path (Join-Path $scriptDir "node_modules"))) {
    Write-Host "[INFO] Installing Studio Node.js dependencies..." -ForegroundColor Cyan
    npm install
}

$env:PORT = "$Port"
Write-Host "Starting AI Cartoon Shorts Studio at http://localhost:$Port ..." -ForegroundColor Green
Write-Host "Pair with your running Local Blender Bridge in Stage 6 -> Blender Bridge Settings." -ForegroundColor Cyan
npm run dev
