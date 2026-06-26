@echo off
chcp 65001 >nul
echo ==================================================
echo   每日基金推荐系统 v1.0
echo ==================================================
echo.
echo 正在启动服务...
echo.
cd /d "%~dp0"
node server.js
pause
