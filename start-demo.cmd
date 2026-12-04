@echo off
chcp 65001 > nul
cd /d "%~dp0"
if not exist node_modules call npm install || goto failed
if not exist dist\index.html call npm run build || goto failed
call npm run demo -- --open
:failed
pause
