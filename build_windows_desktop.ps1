<#
.SYNOPSIS
    Builds and packages AI Cartoon Shorts Studio into Windows desktop executables.
.DESCRIPTION
    Runs TypeScript compilation, builds Vite frontend, compiles backend bundles,
    and packages Windows NSIS installer and portable EXE into release/.
#>

$ErrorActionPreference = "Stop"

Write-Host "========================================================" -ForegroundColor Cyan
Write-Host " Building AI Cartoon Shorts Studio Windows Desktop App   " -ForegroundColor Cyan
Write-Host "========================================================" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js is required to build the desktop application. Please install Node.js 20+."
    exit 1
}

Write-Host "[1/3] Installing dependencies..." -ForegroundColor Yellow
npm install

Write-Host "[2/3] Compiling desktop application..." -ForegroundColor Yellow
node scripts/build-desktop.mjs

Write-Host "[3/3] Packaging Windows installer & portable EXE..." -ForegroundColor Yellow
npx electron-builder --win --nsis --portable

Write-Host "========================================================" -ForegroundColor Green
Write-Host " Build Complete! Check the 'release/' folder for:      " -ForegroundColor Green
Write-Host " - AI Cartoon Shorts Studio Setup X.X.X.exe            " -ForegroundColor Green
Write-Host " - AI Cartoon Shorts Studio-Portable-X.X.X-x64.exe     " -ForegroundColor Green
Write-Host "========================================================" -ForegroundColor Green
