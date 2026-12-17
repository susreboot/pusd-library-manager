#Requires -RunAsAdministrator
<#
  PUSD Library Manager - one-step setup for the library kiosk PC
  For Windows 11 Pro, Enterprise or Education (22H2 or newer). Not Windows Home.

  Run from PowerShell as Administrator, from the unzipped app folder:

      powershell -ExecutionPolicy Bypass -File .\windows\setup.ps1

  No internet needed if a Node.js .msi installer is on the USB stick, in the app folder or in Downloads.

  It installs everything, asks you to choose the supervisor PIN, locks the PC down to the
  library app, and at the end shows the override PIN (only on the first run).

  Options:
      -TimeZone "Eastern Standard Time"   set the time zone without being asked
      -Port 3000                          port for the library server (default 3000)
      -SkipWindowsUpdate                  leave Windows Update settings alone
      -SkipKiosk                          set up everything except kiosk mode and the Edge lockdown
      -BlockUsbStorage                    turn off USB storage drives (for everyone, administrators too)

  Safe to run again: every step checks what is already done. Run it again to install an update.
#>
param(
  [string]$TimeZone,
  [int]$Port = 3000,
  [switch]$SkipWindowsUpdate,
  [switch]$SkipKiosk,
  [switch]$BlockUsbStorage
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InstallDir = 'C:\PUSD-Library'
$DataDir = Join-Path $InstallDir 'data'
$TaskName = 'PUSD Library Manager'
$KioskDisplayName = 'Library'
$SourceDir = Split-Path -Parent $PSScriptRoot
$Base = "http://localhost:$Port"
$StartFile = 'file:///' + ($InstallDir -replace '\\', '/') + '/public/kiosk-start.html'
$TotalSteps = 11

function Step($n, $text) { Write-Host ''; Write-Host "[$n/$TotalSteps] $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "  OK  $text" -ForegroundColor Green }
function Info($text) { Write-Host "      $text" }
function Warn($text) { Write-Host "  !!  $text" -ForegroundColor Yellow }

function Read-Secret($prompt) {
  $secure = Read-Host -Prompt "      $prompt" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
function Get-ApiError($err) {
  try { return ($err.ErrorDetails.Message | ConvertFrom-Json).error } catch { return $err.Exception.Message }
}
function Invoke-Api($Method, $Path, $Body, $Cookie) {
  $req = @{ Uri = "$Base$Path"; Method = $Method; ContentType = 'application/json'; UseBasicParsing = $true }
  if ($Body) { $req.Body = ($Body | ConvertTo-Json -Compress) }
  if ($Cookie) { $req.Headers = @{ Cookie = $Cookie } }
  return Invoke-RestMethod @req
}
function Test-AppReadable {
  try {
    foreach ($f in 'server.js', 'windows\install-service.ps1', 'public\index.html') {
      Get-Content -Path (Join-Path $InstallDir $f) -TotalCount 1 -ErrorAction Stop | Out-Null
    }
    return $true
  } catch { return $false }
}
function Repair-Permissions {
  takeown /F $InstallDir /R /A /D Y 2>&1 | Out-Null
  icacls $InstallDir /reset /T /C /Q 2>&1 | Out-Null
}
function Find-Node {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")) {
    if (Test-Path $p) { return $p }
  }
  return $null
}
function Set-ListPolicy($key, [string[]]$values) {
  # Edge list policies are a subkey with values named 1, 2, 3...
  Remove-Item -Path $key -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -Path $key -Force | Out-Null
  for ($i = 0; $i -lt $values.Count; $i++) { Set-ItemProperty -Path $key -Name ($i + 1) -Type String -Value $values[$i] }
}

Write-Host ''
Write-Host '==============================================' -ForegroundColor Cyan
Write-Host '   PUSD Library Manager - setup' -ForegroundColor Cyan
Write-Host '==============================================' -ForegroundColor Cyan

# ---------------------------------------------------------------------------
Step 1 'Checking this PC'
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$build = [int]$cv.CurrentBuildNumber
Info "Edition: $($cv.EditionID), build $build"
if (-not $SkipKiosk) {
  if ($cv.EditionID -like 'Core*') {
    throw 'This is Windows 11 Home, which has no kiosk mode. Upgrade to Pro, or run again with -SkipKiosk (not for inmate use).'
  }
  if ($build -lt 22621) {
    throw 'Kiosk mode for Edge needs Windows 11 22H2 or newer. Update Windows first, or run again with -SkipKiosk (not for inmate use).'
  }
}
Ok 'This PC can run the library kiosk.'

# ---------------------------------------------------------------------------
Step 2 "Copying the app to $InstallDir"
$sameFolder = (Resolve-Path $SourceDir).Path.TrimEnd('\') -eq $InstallDir
if ($sameFolder) {
  Ok "The app is already in $InstallDir."
} else {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  }
  if (Test-Path $InstallDir) { Repair-Permissions }
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  # Never copy over the live data folder (books, patrons, loans, accounts, audit log).
  robocopy $SourceDir $InstallDir /E /XD data .git node_modules test /XF *.zip *.msi /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Copying the files failed (robocopy code $LASTEXITCODE)." }
  Ok "Copied the app to $InstallDir."
}
Get-ChildItem -Path $InstallDir -Recurse -File | Unblock-File

# Only administrators may change the app. Other accounts (the kiosk account) may only read it.
# SIDs: S-1-5-32-544 Administrators, S-1-5-18 SYSTEM, S-1-5-32-545 Users (read only).
icacls $InstallDir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /C /Q | Out-Null
$lockOk = ($LASTEXITCODE -eq 0)
icacls (Join-Path $InstallDir '*') /reset /T /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { $lockOk = $false }
if ($lockOk -and (Test-AppReadable)) {
  Ok 'Folder locked so only administrators can change it.'
} else {
  Repair-Permissions
  if (-not (Test-AppReadable)) { throw "Cannot read the files in $InstallDir. Check the folder's permissions." }
  Warn 'Could not lock the folder to administrators; normal Windows permissions are used.'
}

# ---------------------------------------------------------------------------
Step 3 'Node.js'
$node = Find-Node
if ($node) {
  Ok "Node.js $(& $node --version) is installed."
} else {
  # Look for a Node.js installer on USB sticks and wherever it's likely to have been saved; use the newest.
  $usbRoots = Get-Volume -ErrorAction SilentlyContinue | Where-Object { $_.DriveType -eq 'Removable' -and $_.DriveLetter } |
    ForEach-Object { "$($_.DriveLetter):\" }
  $searchDirs = @($SourceDir, $PSScriptRoot, (Split-Path -Parent $SourceDir), $InstallDir,
                  (Join-Path $env:USERPROFILE 'Downloads'), (Join-Path $env:PUBLIC 'Downloads')) + @($usbRoots) |
    Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique
  $msi = $searchDirs | ForEach-Object { Get-ChildItem -Path $_ -Filter 'node*.msi' -File -ErrorAction SilentlyContinue } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($msi) {
    $msiPath = $msi.FullName
    Info "Using the Node.js installer found at: $msiPath"
  } else {
    Info 'No Node.js installer found. Trying to download the latest LTS from nodejs.org...'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $arch = 'x64'
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arch = 'arm64' }
    try {
      $lts = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing |
        Where-Object { $_.lts } | Select-Object -First 1
      $msiPath = Join-Path $env:TEMP "node-$($lts.version)-$arch.msi"
      Invoke-WebRequest -Uri "https://nodejs.org/dist/$($lts.version)/node-$($lts.version)-$arch.msi" -OutFile $msiPath -UseBasicParsing
    } catch {
      Warn 'No Node.js installer (.msi) was found in any of these places:'
      foreach ($d in $searchDirs) { Warn "    $d" }
      throw 'Copy the Node.js LTS .msi (from nodejs.org, on another PC) onto the USB stick or into the app folder, and run again.'
    }
  }
  Info 'Installing Node.js (about a minute)...'
  $proc = Start-Process -FilePath msiexec.exe -ArgumentList "/i `"$msiPath`" /qn /norestart" -Wait -PassThru
  if ($proc.ExitCode -ne 0 -and $proc.ExitCode -ne 3010) { throw "The Node.js install failed (msiexec code $($proc.ExitCode))." }
  $node = Find-Node
  if (-not $node) { throw 'Node.js was installed, but node.exe could not be found.' }
  Ok "Installed Node.js $(& $node --version)."
}

# ---------------------------------------------------------------------------
Step 4 'Library server (starts automatically with Windows)'
& (Join-Path $InstallDir 'windows\install-service.ps1') -Port $Port -FromSetup
$info = $null
for ($i = 0; $i -lt 30 -and -not $info; $i++) {
  try { $info = Invoke-RestMethod -Uri "$Base/api/info" -UseBasicParsing -TimeoutSec 2 }
  catch { Start-Sleep -Seconds 1 }
}
if (-not $info) { throw "The library server did not start. Run $InstallDir\start.bat to see the error." }
Ok "The library server is running at $Base"
# The data folder holds PIN hashes, patron records and the audit log: administrators and the server only.
icacls $DataDir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' /C /Q | Out-Null
if ($LASTEXITCODE -eq 0) { Ok 'Data folder locked to administrators.' } else { Warn "Could not lock $DataDir to administrators." }

# ---------------------------------------------------------------------------
Step 5 'Supervisor account'
if (-not $info.defaultPinInUse) {
  Ok 'The supervisor account is already set up. (Manage accounts in the app: Accounts.)'
} else {
  Info 'The first supervisor account is "admin". Supervisors (IT or civilian staff) manage accounts,'
  Info 'settings, backups and the audit log. Choose a PIN of 8 to 12 digits that inmates will not see.'
  $login = Invoke-WebRequest -Uri "$Base/api/login" -Method Post -ContentType 'application/json' -Body '{"username":"admin","pin":"12345678"}' -UseBasicParsing
  $cookie = (@($login.Headers['Set-Cookie'])[0] -split ';')[0]
  while ($true) {
    $pin1 = Read-Secret 'New supervisor PIN'
    $pin2 = Read-Secret 'Type it again'
    if ($pin1 -ne $pin2) { Warn 'The two PINs did not match. Try again.'; continue }
    try {
      Invoke-Api Put '/api/me/pin' @{ currentPin = '12345678'; newPin = $pin1 } $cookie | Out-Null
      Ok 'Supervisor PIN set.'
      break
    } catch { Warn (Get-ApiError $_) }
  }
  $name = Read-Host '      Supervisor name shown in the audit log (Enter for "Library Supervisor")'
  if ($name) {
    $me = (Invoke-Api Get '/api/staff' $null $cookie).items | Where-Object { $_.username -eq 'admin' }
    Invoke-Api Put "/api/staff/$($me.id)" @{ name = $name } $cookie | Out-Null
  }
  $lib = Read-Host '      Library name (Enter for "PUSD Library")'
  $fac = Read-Host '      Facility name (Enter to leave blank)'
  $s = @{}
  if ($lib) { $s.libraryName = $lib }
  if ($fac) { $s.facilityName = $fac }
  if ($s.Count) { Invoke-Api Put '/api/settings' $s $cookie | Out-Null }
  Invoke-Api Post '/api/logout' @{} $cookie | Out-Null
  Ok 'Supervisor account ready. Log in as "admin" to add clerk accounts.'
}

# ---------------------------------------------------------------------------
Step 6 'Time zone and clock'
if ($TimeZone) {
  Set-TimeZone -Id $TimeZone
} else {
  while ($true) {
    Info "Current time zone: $((Get-TimeZone).DisplayName)"
    $answer = Read-Host '      Press Enter if that is right, type ? to list time zones, or type a time zone Id'
    if (-not $answer) { break }
    if ($answer -eq '?') { Get-TimeZone -ListAvailable | Format-Table Id, DisplayName -AutoSize | Out-Host; continue }
    try { Set-TimeZone -Id $answer; break } catch { Warn "'$answer' is not a time zone Id. Type ? to see the list." }
  }
}
Ok "Time zone: $((Get-TimeZone).DisplayName)"
try {
  Set-Service -Name w32time -StartupType Manual
  Start-Service -Name w32time
  w32tm /config /manualpeerlist:"time.windows.com,0x8" /syncfromflags:manual /update | Out-Null
  w32tm /resync /force | Out-Null
  if ($LASTEXITCODE -eq 0) { Ok 'Clock synced with internet time.' }
  else { Info 'Could not sync the clock (no internet). Check the time below; due dates depend on it.' }
} catch { Info 'Could not sync the clock (no internet). Check the time below; due dates depend on it.' }
Info "The PC's clock says: $((Get-Date).ToString('dddd, MMMM d, yyyy  h:mm tt'))"
Info 'If that is wrong, fix it with:  Set-Date -Date "2026-12-17 09:30"'

# ---------------------------------------------------------------------------
Step 7 'Power settings'
foreach ($setting in 'standby-timeout-ac', 'standby-timeout-dc', 'hibernate-timeout-ac', 'hibernate-timeout-dc') { powercfg /change $setting 0 }
powercfg /change monitor-timeout-ac 30
powercfg /hibernate off
Ok 'Sleep and hibernate: never. The screen turns off after 30 minutes and wakes with a key press.'

# ---------------------------------------------------------------------------
Step 8 'Windows Update'
if ($SkipWindowsUpdate) {
  Info 'Skipped (-SkipWindowsUpdate).'
} else {
  $au = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'
  New-Item -Path $au -Force | Out-Null
  Set-ItemProperty -Path $au -Name NoAutoUpdate -Type DWord -Value 1
  Set-ItemProperty -Path $au -Name NoAutoRebootWithLoggedOnUsers -Type DWord -Value 1
  Stop-Service -Name wuauserv -Force -ErrorAction SilentlyContinue
  Set-Service -Name wuauserv -StartupType Disabled
  Ok 'Automatic updates and update restarts are off.'
}

# ---------------------------------------------------------------------------
Step 9 'Locking down Edge and Windows'
if ($SkipKiosk) {
  Info 'Skipped (-SkipKiosk).'
} else {
  # Edge may open only the library app. No downloads, file dialogs, printing, developer tools,
  # extensions, other websites or settings pages: these are the usual ways out of a kiosk.
  $edgePolicy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
  New-Item -Path $edgePolicy -Force | Out-Null
  $policies = [ordered]@{
    HideFirstRunExperience = 1; BrowserSignin = 0; PasswordManagerEnabled = 0; TranslateEnabled = 0
    AutofillAddressEnabled = 0; AutofillCreditCardEnabled = 0; ShowRecommendationsEnabled = 0
    DeveloperToolsAvailability = 2; DownloadRestrictions = 3; AllowFileSelectionDialogs = 0; PrintingEnabled = 0
    InPrivateModeAvailability = 1; BrowserGuestModeEnabled = 0; BrowserAddProfileEnabled = 0
    DefaultPopupsSetting = 2; SearchSuggestEnabled = 0; EdgeShoppingAssistantEnabled = 0; HubsSidebarEnabled = 0
    KioskAddressBarEditingEnabled = 0; ConfigureDoNotTrack = 1; UserFeedbackAllowed = 0
  }
  foreach ($name in $policies.Keys) { Set-ItemProperty -Path $edgePolicy -Name $name -Type DWord -Value $policies[$name] }
  Set-ListPolicy "$edgePolicy\URLBlocklist" @('*', 'edge://*')
  Set-ListPolicy "$edgePolicy\URLAllowlist" @("http://localhost:$Port", "http://127.0.0.1:$Port", $StartFile)
  Set-ListPolicy "$edgePolicy\ExtensionInstallBlocklist" @('*')
  Ok 'Edge locked to the library app (no downloads, files, printing, other sites or settings).'
  Info 'These Edge rules apply to every account on this PC, administrators included.'

  # Accessibility shortcuts (press Shift 5 times, hold Shift, Num Lock) open pop-ups that link to Settings.
  # Turn the shortcuts off for new accounts, which includes the kiosk account Windows creates.
  $hive = 'HKU\PUSDDefaultUser'
  reg.exe load $hive 'C:\Users\Default\NTUSER.DAT' 2>&1 | Out-Null
  if ($LASTEXITCODE -eq 0) {
    try {
      $acc = 'Registry::HKEY_USERS\PUSDDefaultUser\Control Panel\Accessibility'
      foreach ($pair in @(@('StickyKeys', '506'), @('ToggleKeys', '58'), @('Keyboard Response', '122'), @('HighContrast', '4218'))) {
        New-Item -Path "$acc\$($pair[0])" -Force | Out-Null
        Set-ItemProperty -Path "$acc\$($pair[0])" -Name Flags -Type String -Value $pair[1]
      }
      Ok 'Accessibility shortcut pop-ups turned off for the kiosk account.'
    } finally {
      [gc]::Collect(); Start-Sleep -Milliseconds 500
      reg.exe unload $hive 2>&1 | Out-Null
    }
  } else { Warn 'Could not turn off the accessibility shortcuts (the default profile is in use). Run setup again after a restart.' }

  if ($BlockUsbStorage) {
    Set-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Services\USBSTOR' -Name Start -Type DWord -Value 4
    Ok 'USB storage drives are turned off (keyboards and mice still work).'
    Info 'To copy backups to a USB stick later, an administrator runs:'
    Info "  Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\USBSTOR' -Name Start -Value 3"
  }
}

# ---------------------------------------------------------------------------
Step 10 'Kiosk mode (Edge, full screen, signs in automatically)'
if ($SkipKiosk) {
  Info 'Skipped (-SkipKiosk).'
} else {
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $edge) { throw 'Microsoft Edge was not found.' }

  # Edge opens a local start page that waits for the server, then shows the library app.
  # After 10 idle minutes Edge restarts, which also logs out whoever was using it.
  $startUrl = "$StartFile`?port=$Port"
  $edgeArgs = "--kiosk $startUrl --edge-kiosk-type=fullscreen --kiosk-idle-timeout-minutes=10 --no-first-run"
  $profileId = '{5c2b8f4e-7a1d-4e3b-9c60-1f8d2a4b6e93}'
  $xml = @"
<?xml version="1.0" encoding="utf-8"?>
<AssignedAccessConfiguration
  xmlns="http://schemas.microsoft.com/AssignedAccess/2017/config"
  xmlns:rs5="http://schemas.microsoft.com/AssignedAccess/201810/config"
  xmlns:v4="http://schemas.microsoft.com/AssignedAccess/2021/config">
  <Profiles>
    <Profile Id="$profileId">
      <KioskModeApp v4:ClassicAppPath="$edge" v4:ClassicAppArguments="$edgeArgs" />
    </Profile>
  </Profiles>
  <Configs>
    <Config>
      <AutoLogonAccount rs5:DisplayName="$KioskDisplayName" />
      <DefaultProfile Id="$profileId" />
    </Config>
  </Configs>
</AssignedAccessConfiguration>
"@
  . (Join-Path $InstallDir 'windows\kiosk-common.ps1')
  $xmlPath = Join-Path $StateDir 'assigned-access.xml'
  Set-Content -Path $xmlPath -Value $xml -Encoding UTF8
  Info 'Turning on kiosk mode (this can take a minute)...'
  try {
    Invoke-AsSystem -Script @"
  `$xml = Get-Content -Raw -Path '$xmlPath'
  `$obj = Get-CimInstance -Namespace 'root\cimv2\mdm\dmmap' -ClassName 'MDM_AssignedAccess'
  `$obj.Configuration = [System.Net.WebUtility]::HtmlEncode(`$xml)
  Set-CimInstance -CimInstance `$obj
"@
  } catch {
    Warn "Kiosk mode could not be turned on: $($_.Exception.Message)"
    Warn 'Set it up by hand instead: Settings > Accounts > Other users > Kiosk (see README).'
    Warn "Use this as the kiosk URL: $startUrl"
    throw 'Kiosk setup failed.'
  }
  Ok "Kiosk mode on. After a restart the PC signs in as '$KioskDisplayName' and shows only the library app."
  Info 'Maintenance: Ctrl + Alt + Del, then sign in as an administrator.'
}

# ---------------------------------------------------------------------------
Step 11 'Override PIN'
$overrideFile = Join-Path $DataDir 'OVERRIDE-PIN.txt'
if (Test-Path $overrideFile) {
  $match = Select-String -Path $overrideFile -Pattern 'Override PIN:\s+(\d+)' | Select-Object -First 1
  $overridePin = $match.Matches[0].Groups[1].Value
  Write-Host ''
  Write-Host '  ******************************************************' -ForegroundColor Yellow
  Write-Host '  *                                                    *' -ForegroundColor Yellow
  Write-Host "  *         OVERRIDE PIN:   $overridePin                 *" -ForegroundColor Yellow
  Write-Host '  *                                                    *' -ForegroundColor Yellow
  Write-Host '  ******************************************************' -ForegroundColor Yellow
  Write-Host ''
  Info 'This PIN unlocks accounts and resets a forgotten supervisor PIN. It is shown ONLY NOW.'
  Info 'A manager should write it down and lock it away. Never let an inmate see it.'
  Write-Host ''
  do { $answer = Read-Host '      Type YES once the override PIN is written down' } while ($answer -ne 'YES' -and $answer -ne 'yes')
  Remove-Item -Path $overrideFile -Force
  Clear-Host
  Ok 'Removed the override PIN from the screen and from this PC.'
} else {
  Ok 'The override PIN was shown on an earlier run, so it is not shown again.'
  Info "Lost it? Sign in as an administrator and run $InstallDir\windows\new-override-pin.bat as administrator."
}

# ---------------------------------------------------------------------------
Write-Host ''
Write-Host '==============================================' -ForegroundColor Green
Write-Host '   Setup complete' -ForegroundColor Green
Write-Host '==============================================' -ForegroundColor Green
Info "Library app: $Base/   (log in as 'admin' with the supervisor PIN)"
Info 'Next: log in, open Accounts and add a clerk account for each library worker.'
Write-Host ''
Info 'This PC should now stay offline.'
$answer = Read-Host '      Turn off all network adapters now (Ethernet and Wi-Fi)? Y/N'
if ($answer -match '^[Yy]') {
  Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Disable-NetAdapter -Confirm:$false
  Ok 'Network adapters turned off. To turn them back on later: Get-NetAdapter | Enable-NetAdapter'
} else {
  Info 'OK. Unplug the network cable and/or forget the Wi-Fi network before inmates use the PC.'
}
$answer = Read-Host '      Restart now to start the kiosk? Y/N'
if ($answer -match '^[Yy]') { Restart-Computer -Force }
else { Info 'Restart the PC when you are ready; it will start the kiosk automatically.' }
