@echo off
cd /d %~dp0
set NODE_ENV=production
set NODE_OPTIONS=--max-old-space-size=384
set AUTO_START_BOT=true
set TELEGRAM_CONTROL_CENTER=node
set TELEGRAM_POLLING=true
set DISABLE_MCP_AUTOSPAWN=true
set DISABLE_PYTHON_BRIDGE=true
:loop
start /low /b /wait "" cmd /c "node dist/server.js >> data\server-lite.log 2>&1"
timeout /t 5 /nobreak >nul
goto loop
