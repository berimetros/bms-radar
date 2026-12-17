@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0play-report-run.ps1" %*
exit /b %ERRORLEVEL%
