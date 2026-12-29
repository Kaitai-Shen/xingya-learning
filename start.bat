@echo off
setlocal
title Xingya Learning
cd /d "%~dp0"

set "PYTHON="
where py >nul 2>nul
if not errorlevel 1 (
  py -3 --version >nul 2>nul
  if not errorlevel 1 set "PYTHON=py -3"
)

if not defined PYTHON (
  where python >nul 2>nul
  if not errorlevel 1 (
    python -c "import sys; raise SystemExit(0 if sys.version_info.major == 3 else 1)" >nul 2>nul
    if not errorlevel 1 set "PYTHON=python"
  )
)

if not defined PYTHON (
  echo Python 3 was not found. Install Python 3 and try again.
  goto :failed
)

%PYTHON% "%~dp0server.py"
if errorlevel 1 (
  echo.
  echo The server exited with an error. Check the OpenCode and Python installation, then try again.
) else (
  echo.
  echo Xingya Learning has stopped.
)
goto :failed

:failed
echo.
pause
endlocal
