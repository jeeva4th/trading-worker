@echo off
cd /d %~dp0
set AUTO_START_BOT=true
set TELEGRAM_CONTROL_CENTER=python
:loop
start "" /b C:\Users\Jeeva\trading-worker\.venv\Scripts\python.exe -m telegram_ctrl >> data\telegram-ctrl.log 2>&1
node dist/server.js >> data\server-24x7.log 2>&1
timeout /t 5 /nobreak >nul
goto loop
