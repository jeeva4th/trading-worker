@echo off
cd /d C:\Users\Jeeva\trading-worker
set AUTO_START_BOT=true
:loop
node dist/server.js >> data\server-24x7.log 2>&1
timeout /t 5 /nobreak >nul
goto loop
