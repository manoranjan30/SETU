@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-concurrent-capacity.ps1"
if errorlevel 1 echo Test stopped or failed. See the messages and report folder above.
pause
