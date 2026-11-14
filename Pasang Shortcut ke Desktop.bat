@echo off
set "DESK=%USERPROFILE%\Desktop"
if not exist "%DESK%" (
    if exist "%USERPROFILE%\OneDrive\Desktop" set "DESK=%USERPROFILE%\OneDrive\Desktop"
)
copy /y "%~dp0Caption Studio.lnk" "%DESK%\" >nul
copy /y "%~dp0Stop Caption Studio.lnk" "%DESK%\" >nul
echo ========================================================
echo Shortcut "Caption Studio" berhasil disalin ke Desktop!
echo ========================================================
timeout /t 3 >nul

