@echo off
chcp 65001 >nul
setlocal
set "APPYA_LITE=0"
set "TARGET=desktop"
set "BINARY=AppYa.exe"
if /I "%2"=="--lite" (
    set "TARGET=desktop-lite"
    set "BINARY=AppYa-Lite.exe"
)

REM 1. Determine project root directory regardless of current working directory
set "PROJECT_ROOT=%~dp0.."
cd /d "%PROJECT_ROOT%"
if errorlevel 1 (
    echo [ERROR] Failed to change directory to project root: "%PROJECT_ROOT%"
    exit /b 1
)

echo ============================================================
echo           APPYA DESKTOP REPRODUCIBLE BUILD PIPELINE
echo ============================================================
echo Project Root: %CD%

REM 2. Check Node.js
where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo [ERROR] Node.js is not found in PATH!
    echo Use Node.js 24 or newer for builds and tests.
    goto :fail
)

echo.
echo [1/7] Running Core Desktop Storage and Security Tests...
call node test/desktop_core.test.js
if errorlevel 1 (
    echo [ERROR] Core Desktop tests failed!
    goto :fail
)

echo.
echo [2/7] Running OAuth, Preload and IPC Security Tests...
call node test/oauth_flow.test.js
if errorlevel 1 (
    echo [ERROR] OAuth and IPC security tests failed!
    goto :fail
)

echo.
echo [3/7] Running Desktop Renderer UI Tests...
call node test/download_ui.test.js
if errorlevel 1 (
    echo [ERROR] Desktop Renderer UI tests failed!
    goto :fail
)

call node --test --test-concurrency=1 test/vue_settings.test.js test/taskbar.test.js test/playlist_search.test.js test/wallpaper.test.js test/queue_changes.test.js test/lyrics*.test.js
if errorlevel 1 (
    echo [ERROR] Desktop search, wallpaper or lyric tests failed!
    goto :fail
)

echo.
echo [4/7] Running Equalizer WebAudio DSP Tests...
call node test/equalizer.test.js
if errorlevel 1 (
    echo [ERROR] Equalizer tests failed!
    goto :fail
)

echo.
echo [5/7] Detecting MSVC Toolchain and Compiling Native AppYa.exe...
where cl >nul 2>nul
if not errorlevel 1 goto :cl_ready

for /f "tokens=1* delims=;" %%A in ('node tools\find_vcvars.js') do (
    if "%%A"=="ALREADY_IN_PATH" goto :cl_ready
    call "%%A" %%B
    goto :check_tools
)

echo.
echo [ERROR] Visual Studio C/C++ compiler MSVC was not found!
echo Please install Visual Studio 2022 or 2019 or Build Tools with C++ workload.
goto :fail

:check_tools
where cl >nul 2>nul
if errorlevel 1 (
    echo [ERROR] MSVC cl.exe is not available in PATH after vcvars!
    goto :fail
)

:cl_ready
where link >nul 2>nul
if errorlevel 1 (
    echo [ERROR] MSVC Linker link.exe was not found in PATH!
    goto :fail
)

where rc >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Windows Resource Compiler rc.exe was not found in PATH!
    goto :fail
)

if "%TARGET%"=="desktop-lite" set "APPYA_LITE=1"
call node ..\scripts\build-desktop-mod.js
if errorlevel 1 (
    echo [ERROR] Desktop module assembly failed!
    goto :fail
)
if "%APPYA_LITE%"=="1" goto :pack_mod
call node tools/prepare-tinyasr.js --runtime
if errorlevel 1 goto :fail
call node tools/build-lyrics-engine.js
if errorlevel 1 goto :fail
:pack_mod
call node tools/configure_clangd.js
if errorlevel 1 echo [WARN] Clangd configuration could not be generated.
if not exist ..\dist\%TARGET% mkdir ..\dist\%TARGET%

REM The UI starts several helpers during launch. Keep installer resources out of those processes.
cl /nologo /utf-8 /O1 /Os /GL /Gy /Gw /MT /W3 /DUNICODE /D_UNICODE /DAPPYA_WALLPAPER_HOST /Fo"..\build\%TARGET%\\" /Fe"..\build\%TARGET%\wallpaper-host.exe" installer\wallpaper.c installer\wallpaper-lyrics.c /link /Brepro /MANIFEST:EMBED /MANIFESTINPUT:installer\compatibility.manifest /OPT:REF /OPT:ICF /LTCG /SUBSYSTEM:WINDOWS user32.lib gdi32.lib ole32.lib dwmapi.lib
if errorlevel 1 goto :fail

cl /nologo /O2 /MT /W3 /Fo"..\build\%TARGET%\\" /Fe"..\build\%TARGET%\pack-resources.exe" tools\pack-resources.c cabinet.lib
if errorlevel 1 goto :fail
call node tools/pack-resources.js
if errorlevel 1 goto :fail
rc /nologo /i installer /i ..\build\%TARGET% /fo ..\build\%TARGET%\resources.res ..\build\%TARGET%\resources.rc
if errorlevel 1 (
    echo [ERROR] Resource compilation failed with rc.exe!
    goto :fail
)

cl /nologo /utf-8 /O1 /Os /GL /Gy /Gw /MT /W3 /DUNICODE /D_UNICODE /D_CRT_SECURE_NO_WARNINGS /I"..\build\%TARGET%" /Fo"..\build\%TARGET%\\" /c installer\main.c installer\models.c installer\window.c installer\patcher.c installer\mod_extractor.c installer\wallpaper.c installer\wallpaper-lyrics.c
if errorlevel 1 (
    echo [ERROR] C compilation failed with cl.exe!
    goto :fail
)

link /nologo /Brepro /MANIFEST:EMBED /MANIFESTINPUT:installer\compatibility.manifest /OPT:REF /OPT:ICF /LTCG /SUBSYSTEM:WINDOWS /OUT:..\dist\%TARGET%\%BINARY% ..\build\%TARGET%\main.obj ..\build\%TARGET%\models.obj ..\build\%TARGET%\window.obj ..\build\%TARGET%\patcher.obj ..\build\%TARGET%\mod_extractor.obj ..\build\%TARGET%\wallpaper.obj ..\build\%TARGET%\wallpaper-lyrics.obj ..\build\%TARGET%\resources.res kernel32.lib user32.lib dwmapi.lib shell32.lib advapi32.lib shlwapi.lib bcrypt.lib
if errorlevel 1 (
    echo [ERROR] Linking failed with link.exe!
    goto :fail
)

REM Validate PE binary headers and embedded payload
call node tools/verify_build.js ..\dist\%TARGET%\%BINARY%
if errorlevel 1 (
    echo [ERROR] PE header verification failed!
    goto :fail
)

echo.
echo [6/7] Running Compiled C-Patcher Installer Fixture Tests...
call node test/installer_fixture.test.js
if errorlevel 1 (
    echo [ERROR] Installer fixture unit tests failed!
    goto :fail
)

call node --test --test-concurrency=1 test/clean_client_fixture.test.js test/current_installer_fixture.test.js
if errorlevel 1 (
    echo [ERROR] Integration fixture tests failed!
    goto :fail
)

echo.
echo [7/7] Auditing Electron Fuses and Generating Build Information...
call node tools/check_fuses.js
if errorlevel 1 (
    echo [ERROR] Electron fuses audit failed!
    goto :fail
)

call node tools/generate_build_info.js
if errorlevel 1 (
    echo [ERROR] Build info generation failed!
    goto :fail
)

echo.
echo ============================================================
echo                   BUILD AND AUDIT SUCCESSFUL
echo ============================================================
type ..\dist\%TARGET%\BUILD_INFO.txt
echo.
echo ============================================================
echo  Сборка успешно завершена!
echo ============================================================
if "%1"=="--no-pause" exit /b 0
echo Нажмите любую клавишу для закрытия...
pause >nul
exit /b 0

:fail
echo.
echo ============================================================
echo  [ОШИБКА] Сборка завершилась со сбоем!
echo ============================================================
if "%1"=="--no-pause" exit /b 1
echo Нажмите любую клавишу для закрытия...
pause >nul
exit /b 1
