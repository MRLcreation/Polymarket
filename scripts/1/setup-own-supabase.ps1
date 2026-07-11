# PolyBoot — point local app at YOUR Supabase project
# Usage:
#   1. Create project at https://supabase.com/dashboard
#   2. Apply scripts/schema-bundle.sql in SQL Editor (or run this after filling keys)
#   3. powershell -ExecutionPolicy Bypass -File scripts\setup-own-supabase.ps1
#
# This script updates .env with values you paste (does not print secrets back).

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host ""
Write-Host "=== PolyBoot: Own Supabase setup ===" -ForegroundColor Cyan
Write-Host "Project folder: $root"
Write-Host ""
Write-Host "Create a free project at: https://supabase.com/dashboard"
Write-Host "Then open: Project Settings -> API"
Write-Host ""

$url = Read-Host "SUPABASE_URL (https://xxxx.supabase.co)"
$publishable = Read-Host "Publishable / anon key"
$serviceRole = Read-Host "service_role key (secret — never put in VITE_)"
$projectId = ""
if ($url -match 'https://([a-z0-9]+)\.supabase\.co') { $projectId = $Matches[1] }
else { $projectId = Read-Host "Project ref id (subdomain only)" }

# Generate crypto secrets if missing
function New-Hex([int]$bytes = 32) {
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] $bytes
  $rng.GetBytes($buf)
  -join ($buf | ForEach-Object { $_.ToString("x2") })
}

$walletKey = New-Hex 32
$cron = New-Hex 32
$worker = New-Hex 32

$envPath = Join-Path $root ".env"
@"
# Own Supabase — portable backend (do not commit)
SUPABASE_URL=$url
SUPABASE_PUBLISHABLE_KEY=$publishable
SUPABASE_SERVICE_ROLE_KEY=$serviceRole
SUPABASE_PROJECT_ID=$projectId

VITE_SUPABASE_URL=$url
VITE_SUPABASE_PUBLISHABLE_KEY=$publishable
VITE_SUPABASE_PROJECT_ID=$projectId

WALLET_ENCRYPTION_KEY=$walletKey
CRON_SECRET=$cron
POLYMARKET_WORKER_SECRET=$worker
POLYGON_RPC_URL=https://polygon-bor-rpc.publicnode.com
APP_HOST=http://localhost:8080

# Optional — on-chain reward house payouts only
# HOUSE_WALLET_PRIVATE_KEY=0x...
"@ | Set-Content -Path $envPath -Encoding utf8

Write-Host ""
Write-Host "Wrote .env (secrets not echoed)." -ForegroundColor Green
Write-Host ""
Write-Host "NEXT:" -ForegroundColor Yellow
Write-Host "  1) Supabase SQL Editor -> paste & Run: scripts\schema-bundle.sql"
Write-Host "  2) npm run dev"
Write-Host "  3) Sign up a new user (auth is on YOUR project)"
Write-Host "  4) Sync markets:"
Write-Host '     $cron = (Get-Content .env | ? { $_ -match "^CRON_SECRET=" }) -replace "^CRON_SECRET=",""'
Write-Host '     Invoke-RestMethod -Method POST -Uri http://localhost:8080/api/public/sync-markets -Headers @{ "x-cron-secret" = $cron }'
Write-Host ""
Write-Host "Schema file: scripts\schema-bundle.sql ($([math]::Round((Get-Item scripts\schema-bundle.sql).Length/1kb,1)) KB)"
Write-Host "Full guide:  MIGRATE_OWN_SUPABASE.md"
Write-Host ""
