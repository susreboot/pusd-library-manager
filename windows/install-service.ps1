#Requires -RunAsAdministrator
<#
  Installs the PUSD Library Manager server so it starts automatically when the PC boots
  (before anyone logs in), and restarts itself if it ever stops.

  Run from an elevated PowerShell:
      powershell -ExecutionPolicy Bypass -File .\windows\install-service.ps1
  Optional:  -Port 3000

  The server only accepts connections from this PC; other devices can't reach it.
#>
param(
  [int]$Port = 3000,
  [switch]$FromSetup   # used by setup.ps1, which shows the override PIN itself at the end
)

$ErrorActionPreference = 'Stop'
$TaskName = 'PUSD Library Manager'
$AppDir   = Split-Path -Parent $PSScriptRoot
$Server   = Join-Path $AppDir 'server.js'

$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
if (-not (Test-Path $node)) { throw "Node.js not found. Install the Node.js LTS .msi first, then re-run this script." }
if (-not (Test-Path $Server)) { throw "server.js not found at $Server" }

Write-Host "Node:   $node"
Write-Host "App:    $AppDir"
Write-Host "Port:   $Port"

$action    = New-ScheduledTaskAction -Execute $node -Argument "`"$Server`" --port=$Port" -WorkingDirectory $AppDir
$trigger   = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
               -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 `
               -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
  -Settings $settings -Description 'PUSD Library Manager web server (local only)' -Force | Out-Null

Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 2

try {
  Invoke-WebRequest -UseBasicParsing "http://localhost:$Port/api/info" -TimeoutSec 5 | Out-Null
  Write-Host ""
  Write-Host "Library Manager is running at http://localhost:$Port/" -ForegroundColor Green
  $overrideFile = Join-Path $AppDir 'data\OVERRIDE-PIN.txt'
  if ((Test-Path $overrideFile) -and -not $FromSetup) {
    Write-Host ""
    Write-Host "First login: username admin, PIN 12345678 (you must change it straight away)." -ForegroundColor Yellow
    Write-Host "OVERRIDE PIN (for locked or forgotten supervisor accounts):" -ForegroundColor Yellow
    Get-Content $overrideFile | Select-String 'Override PIN:' | ForEach-Object { Write-Host "  $($_.Line.Trim())" -ForegroundColor Yellow }
    Write-Host "  Write it down and lock it away, then delete: $overrideFile" -ForegroundColor Yellow
  }
} catch {
  Write-Warning "The task was installed but the server did not answer yet. Check Task Scheduler > '$TaskName'."
}
