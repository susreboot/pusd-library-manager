#Requires -RunAsAdministrator
<#
  Turns kiosk mode off, so the PC signs in normally again, and removes the Edge lockdown
  (so administrators can use Edge normally). The library server keeps running;
  use uninstall-service.ps1 to remove that too.

      powershell -ExecutionPolicy Bypass -File C:\PUSD-Library\windows\remove-kiosk.ps1

  Do not leave the PC like this where inmates can use it.
  To lock it down again, run setup.ps1 again.
#>
param([switch]$KeepEdgeLockdown)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'kiosk-common.ps1')

Invoke-AsSystem -Script @'
  $obj = Get-CimInstance -Namespace 'root\cimv2\mdm\dmmap' -ClassName 'MDM_AssignedAccess'
  $obj.Configuration = $null
  Set-CimInstance -CimInstance $obj
'@
Write-Host 'Kiosk mode is off.' -ForegroundColor Green

if (-not $KeepEdgeLockdown) {
  $edgePolicy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
  foreach ($k in 'URLBlocklist', 'URLAllowlist', 'ExtensionInstallBlocklist') { Remove-Item "$edgePolicy\$k" -Recurse -Force -ErrorAction SilentlyContinue }
  foreach ($n in 'DeveloperToolsAvailability', 'DownloadRestrictions', 'AllowFileSelectionDialogs', 'PrintingEnabled', 'InPrivateModeAvailability',
                 'BrowserGuestModeEnabled', 'BrowserAddProfileEnabled', 'KioskAddressBarEditingEnabled') {
    Remove-ItemProperty -Path $edgePolicy -Name $n -ErrorAction SilentlyContinue
  }
  Write-Host 'Edge lockdown removed.' -ForegroundColor Green
}
Write-Host 'Restart the PC to sign in normally.'
Write-Host 'The kiosk account may still be listed under Settings > Accounts > Other users; you can remove it there.'
