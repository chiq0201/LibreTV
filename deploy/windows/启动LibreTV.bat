@echo off
rem LibreTV launcher: start local server on 127.0.0.1:8080 and open browser
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0start.ps1"
