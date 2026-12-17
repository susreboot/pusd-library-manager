@echo off
REM Makes a NEW random override PIN. The old override PIN stops working.
REM Use this if the override PIN is lost. Sign in to Windows as an administrator,
REM then right-click this file > Run as administrator.
cd /d "%~dp0.."

net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)

node server.js --new-override-pin
if errorlevel 1 (
  echo Something went wrong. Is Node.js installed?
  pause
  exit /b 1
)

echo.
type "data\OVERRIDE-PIN.txt"
echo.
echo IMPORTANT: write the PIN down, lock it away, then delete data\OVERRIDE-PIN.txt
echo The library keeps running; the new override PIN works straight away.
pause
