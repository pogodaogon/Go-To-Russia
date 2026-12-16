@echo off
setlocal
cd /d "%~dp0"
where python >nul 2>nul || (echo Python 3 is required. & pause & exit /b 1)
where npm >nul 2>nul || (echo Node.js is required. & pause & exit /b 1)
if not exist backend\.venv\Scripts\python.exe python -m venv backend\.venv
call backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
if not exist frontend\node_modules call npm --prefix frontend ci
start "NEXORA API" /min backend\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
start "NEXORA UI" /min cmd /c "npm --prefix frontend run dev"
timeout /t 3 /nobreak >nul
start http://127.0.0.1:5173
endlocal
