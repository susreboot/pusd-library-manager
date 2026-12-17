@echo off
REM Runs the Library Manager in a console window (for testing). For normal use, run windows\setup.ps1 instead.
cd /d "%~dp0"
node server.js
pause
