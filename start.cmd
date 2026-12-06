@echo off
chcp 65001 > nul
cd /d "%~dp0"
rem 이미 켜져 있으면(로그인할 때 자동으로 켠 경우 등) 새로 켜지 않고 브라우저만 연다.
netstat -ano | findstr /r /c:":4400 .*LISTENING" > nul && (
  start "" http://localhost:4400
  exit /b 0
)
if not exist node_modules call npm install || goto failed
if not exist dist\index.html call npm run build || goto failed
call npm start -- --open
:failed
pause
