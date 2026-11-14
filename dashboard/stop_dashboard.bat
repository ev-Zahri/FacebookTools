@echo off
title Stop Caption Studio
echo Menghentikan Caption Studio server...
python "%~dp0stop_dashboard.pyw"
echo Server Caption Studio telah dimatikan.
timeout /t 2 >nul

