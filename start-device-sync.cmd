@echo off
cd /d C:\Users\Jeeva\trading-worker
echo Starting AetherQuant Device Database Sync (PC <-> Render)...
:loop
node dist/db/syncClient.js
timeout /t 5 /nobreak >nul
goto loop
