@echo off
echo ============================================================
echo  CamDub - Fix missing Khmer TTS audio
echo ============================================================
echo.
echo [1] Looking for D:\Cam_Studio...
if not exist "D:\Cam_Studio\start.cmd" goto no_camstudio
echo Found D:\Cam_Studio
echo.
echo [2] Checking backend is running on port 8000...
netstat -ano | findstr ":8000" | findstr "LISTENING" >nul
if errorlevel 1 goto no_backend
echo Backend is running.
echo.
echo [3] Looking for fix-missing-tts.py...
if not exist "D:\Cam_Studio\fix-missing-tts.py" goto no_script
echo Found fix-missing-tts.py
echo.
echo [4] Finding sentences missing TTS audio and regenerating...
echo.
cd /d D:\Cam_Studio
if exist "D:\Cam_Studio\.venv\Scripts\python.exe" goto use_venv
python "D:\Cam_Studio\fix-missing-tts.py" %*
goto done
:use_venv
"D:\Cam_Studio\.venv\Scripts\python.exe" "D:\Cam_Studio\fix-missing-tts.py" %*
goto done
:no_camstudio
echo ERROR: Cannot find D:\Cam_Studio\start.cmd
echo Is CamDub installed at D:\Cam_Studio?
echo.
pause
exit /b 1
:no_backend
echo ERROR: Backend is NOT running on port 8000.
echo Please start CamDub first with start.cmd, then run this again.
echo.
pause
exit /b 1
:no_script
echo ERROR: fix-missing-tts.py not found in D:\Cam_Studio
echo Please copy BOTH files from the zip into D:\Cam_Studio:
echo   fix-missing-tts.bat
echo   fix-missing-tts.py
echo.
pause
exit /b 1
:done
echo.
echo Done.
pause
