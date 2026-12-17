# Shared helpers for setup.ps1 and remove-kiosk.ps1. Not meant to be run by itself.

$script:StateDir = Join-Path $env:ProgramData 'PUSD-Library'

function Invoke-AsSystem {
  <#
    Runs a block of PowerShell as the SYSTEM account and waits for it.
    Kiosk mode (Assigned Access) can only be set from SYSTEM, so this runs the code
    through a one-time scheduled task, then removes the task.
  #>
  param([Parameter(Mandatory)] [string]$Script, [int]$TimeoutSec = 120)

  New-Item -ItemType Directory -Path $script:StateDir -Force | Out-Null
  $ps1 = Join-Path $script:StateDir 'system-step.ps1'
  $log = Join-Path $script:StateDir 'system-step.log'
  Remove-Item $log -ErrorAction SilentlyContinue

  $wrapped = @"
`$ErrorActionPreference = 'Stop'
try {
$Script
  'OK' | Set-Content -Path '$log'
} catch {
  ('ERROR: ' + `$_.Exception.Message) | Set-Content -Path '$log'
}
"@
  Set-Content -Path $ps1 -Value $wrapped -Encoding UTF8

  $name = 'PUSD Library setup step'
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$ps1`""
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Force | Out-Null
  $result = $null
  try {
    Start-ScheduledTask -TaskName $name
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while (-not (Test-Path $log) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
    if (-not (Test-Path $log)) { throw 'Timed out waiting for the SYSTEM step to finish.' }
    Start-Sleep -Milliseconds 500
    $result = (Get-Content -Path $log -Raw).Trim()
  } finally {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item $ps1, $log -ErrorAction SilentlyContinue
  }
  if ($result -ne 'OK') { throw $result }
}
