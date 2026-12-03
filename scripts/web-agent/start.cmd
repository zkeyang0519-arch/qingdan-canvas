@echo off
setlocal DisableDelayedExpansion
set "QINGDAN_NODE="
for %%H in (HKCU HKLM) do for /f "tokens=2,*" %%A in ('reg.exe query "%%H\Software\ac3646b8-59ba-589d-9c6f-4c69eeeddcf0" /v InstallLocation 2^>nul') do if not defined QINGDAN_NODE if exist "%%B\resources\local-service\node.exe" set "QINGDAN_NODE=%%B\resources\local-service\node.exe"
if not defined QINGDAN_NODE set "QINGDAN_NODE=%LOCALAPPDATA%\Programs\Qingdao\resources\local-service\node.exe"
if not exist "%QINGDAN_NODE%" (
  echo Please install Qingdao for Windows from https://todo.zky.lol/download/ and try again.
  pause
  exit /b 1
)
"%QINGDAN_NODE%" "%~dp0connect-agent.mjs"
if errorlevel 1 pause
