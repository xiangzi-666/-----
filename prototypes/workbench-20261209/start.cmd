@echo off
setlocal
cd /d "%~dp0"
set "NODE=C:\Program Files\nodejs\node.exe"
if not exist "%NODE%" set "NODE=node"
echo 逐帧 · AI 动画工作台原型
echo 地址：http://127.0.0.1:8795
echo 停止：Ctrl+C
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8795"
"%NODE%" serve.mjs 8795
endlocal
