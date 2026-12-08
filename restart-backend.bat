@echo off
cd /d "%~dp0"
echo ============================================================
echo  CamDub - real restart (backend + frontend)
echo ============================================================
echo.
echo [1] Checking the charmap fix is in start.ps1...
findstr /C:"PYTHONUTF8" start.ps1
if errorlevel 1 echo WARNING: PYTHONUTF8 not found in start.ps1 - run fix-charmap.bat first.
echo.
echo [2] Stopping the old backend (port 8000)...
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":8000" ^| findstr "LISTENING"') do (
    echo   Killing backend PID %%P
    taskkill /F /PID %%P >nul 2>&1
)
echo [3] Stopping the old frontend (port 3000)...
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":3000" ^| findstr "LISTENING"') do (
    echo   Killing frontend PID %%P
    taskkill /F /PID %%P >nul 2>&1
)
echo.
echo [4] Waiting 3 seconds for the ports to free...
timeout /t 3 /nobreak >nul
echo.
echo [5] Starting CamDub again...
call start.cmd
echo.
pause
