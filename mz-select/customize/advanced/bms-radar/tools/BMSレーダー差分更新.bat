@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0radar-update-diff.ps1" %*
exit /b %ERRORLEVEL%
