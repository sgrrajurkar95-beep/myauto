@echo off
REM Start MyAuto Email on Windows, then open http://127.0.0.1:5050
cd /d "%~dp0"
if not exist node_modules call npm install --omit=dev
node dev-server.mjs
pause
