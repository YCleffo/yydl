#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <tlhelp32.h>
#include <commctrl.h>

#include "patcher.h"
#include "mod_extractor.h"

#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "comctl32.lib")

#pragma comment(linker, "\"/manifestdependency:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\"")

static bool IsYandexProcessRunning() {
    HANDLE hSnap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (hSnap == INVALID_HANDLE_VALUE) return false;

    PROCESSENTRY32W pe;
    pe.dwSize = sizeof(pe);
    bool running = false;

    if (Process32FirstW(hSnap, &pe)) {
        do {
            if (_wcsicmp(pe.szExeFile, L"Яндекс Музыка.exe") == 0 ||
                _wcsicmp(pe.szExeFile, L"YandexMusic.exe") == 0) {
                running = true;
                break;
            }
        } while (Process32NextW(hSnap, &pe));
    }
    CloseHandle(hSnap);
    return running;
}

static void TerminateYandexProcesses() {
    HANDLE hSnap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (hSnap == INVALID_HANDLE_VALUE) return;

    PROCESSENTRY32W pe;
    pe.dwSize = sizeof(pe);

    if (Process32FirstW(hSnap, &pe)) {
        do {
            if (_wcsicmp(pe.szExeFile, L"Яндекс Музыка.exe") == 0 ||
                _wcsicmp(pe.szExeFile, L"YandexMusic.exe") == 0) {
                HANDLE hProc = OpenProcess(PROCESS_TERMINATE, FALSE, pe.th32ProcessID);
                if (hProc) {
                    TerminateProcess(hProc, 0);
                    CloseHandle(hProc);
                }
            }
        } while (Process32NextW(hSnap, &pe));
    }
    CloseHandle(hSnap);
    Sleep(500);
}

static bool CheckAndHandleRunningClient(bool quiet) {
    if (!IsYandexProcessRunning()) return true;

    if (quiet) {
        TerminateYandexProcesses();
        return true;
    }

    int choice = MessageBoxW(NULL,
        L"Приложение Яндекс Музыка сейчас запущено.\n\n"
        L"Для применения изменений его необходимо закрыть.\n"
        L"Закрыть приложение сейчас?",
        L"AppYa",
        MB_YESNO | MB_ICONQUESTION);

    if (choice == IDYES) {
        TerminateYandexProcesses();
        return true;
    }
    return false;
}

static bool CreateStartMenuShortcut(const wchar_t *targetExe, const wchar_t *iconPath) {
    CoInitialize(NULL);
    IShellLinkW *psl = NULL;
    HRESULT hr = CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER, &IID_IShellLinkW, (void **)&psl);
    if (FAILED(hr)) return false;

    wchar_t programsDir[MAX_PATH];
    SHGetFolderPathW(NULL, CSIDL_PROGRAMS, NULL, 0, programsDir);

    wchar_t linkPath[MAX_PATH];
    swprintf(linkPath, MAX_PATH, L"%s\\Яндекс Музыка + AppYa.lnk", programsDir);

    psl->lpVtbl->SetPath(psl, targetExe);
    psl->lpVtbl->SetArguments(psl, L"/launch");
    if (iconPath && wcslen(iconPath) > 0) {
        psl->lpVtbl->SetIconLocation(psl, iconPath, 0);
    }
    psl->lpVtbl->SetDescription(psl, L"Яндекс Музыка с расширением AppYa Desktop");

    IPersistFile *ppf = NULL;
    hr = psl->lpVtbl->QueryInterface(psl, &IID_IPersistFile, (void **)&ppf);
    if (SUCCEEDED(hr)) {
        hr = ppf->lpVtbl->Save(ppf, linkPath, TRUE);
        ppf->lpVtbl->Release(ppf);
    }
    psl->lpVtbl->Release(psl);
    CoUninitialize();
    return SUCCEEDED(hr);
}

static void RemoveStartMenuShortcut() {
    wchar_t programsDir[MAX_PATH];
    if (SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_PROGRAMS, NULL, 0, programsDir))) {
        wchar_t linkPath[MAX_PATH];
        swprintf(linkPath, MAX_PATH, L"%s\\Яндекс Музыка + AppYa.lnk", programsDir);
        DeleteFileW(linkPath);
    }
}

static void RemoveDirectoryRecursive(const wchar_t *dirPath) {
    wchar_t searchPath[MAX_PATH];
    swprintf(searchPath, MAX_PATH, L"%s\\*.*", dirPath);

    WIN32_FIND_DATAW fd;
    HANDLE hFind = FindFirstFileW(searchPath, &fd);
    if (hFind != INVALID_HANDLE_VALUE) {
        do {
            if (wcscmp(fd.cFileName, L".") != 0 && wcscmp(fd.cFileName, L"..") != 0) {
                wchar_t filePath[MAX_PATH];
                swprintf(filePath, MAX_PATH, L"%s\\%s", dirPath, fd.cFileName);
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
                    RemoveDirectoryRecursive(filePath);
                } else {
                    DeleteFileW(filePath);
                }
            }
        } while (FindNextFileW(hFind, &fd));
        FindClose(hFind);
    }
    RemoveDirectoryW(dirPath);
}

static bool DoInstall(AppYaEnvironment *env, bool quiet) {
    if (!DetectYandexMusic(env)) {
        if (!quiet) MessageBoxW(NULL, L"Официальная Яндекс Музыка не найдена на этом компьютере.\nПожалуйста, сначала установите Яндекс Музыку.", L"AppYa", MB_ICONERROR);
        return false;
    }

    if (!env->isSupported) {
        if (!quiet) MessageBoxW(NULL, L"Эта версия Яндекс Музыки пока не поддерживается AppYa.", L"AppYa", MB_ICONWARNING);
        return false;
    }

    if (env->isDamagedPatched) {
        if (!RestoreAsarBackup(env) || !DetectYandexMusic(env) || !env->isSupported || env->isPatched) {
            if (!quiet) MessageBoxW(NULL, L"Обнаружен повреждённый ASAR, исходное состояние не может быть подтверждено.", L"AppYa", MB_ICONERROR);
            return false;
        }
    }

    if (!env->customFixtureDir[0] && !CheckAndHandleRunningClient(quiet)) {
        return false;
    }

    // 1. Extract mod files
    if (!ExtractModFiles(env->modDir)) {
        if (!quiet) MessageBoxW(NULL, L"Не удалось извлечь файлы AppYa mod.", L"AppYa", MB_ICONERROR);
        return false;
    }

    // 2. Patch app.asar atomically if not already healthy patched
    if (!env->isHealthyPatched) {
        if (!PatchAsarAtomic(env)) {
            if (!quiet) MessageBoxW(NULL, L"Не удалось применить интеграцию к app.asar.", L"AppYa", MB_ICONERROR);
            return false;
        }
    }

    // 3. Copy launcher to AppYa dir
    wchar_t myExe[MAX_PATH];
    GetModuleFileNameW(NULL, myExe, MAX_PATH);

    wchar_t appyaExe[MAX_PATH];
    swprintf(appyaExe, MAX_PATH, L"%s\\AppYa.exe", env->appyaDir);
    CopyFileW(myExe, appyaExe, FALSE);

    // 4. Create Start Menu shortcut
    if (!env->customFixtureDir[0]) CreateStartMenuShortcut(appyaExe, env->exePath);

    // 5. Save state
    SaveStateAtomic(env);

    if (!quiet) {
        MessageBoxW(NULL, L"AppYa Desktop Mod успешно установлен!\n\nЗапустите Яндекс Музыку для использования.", L"AppYa", MB_ICONINFORMATION);
    }
    return true;
}

static bool DoLaunch(AppYaEnvironment *env) {
    if (!DetectYandexMusic(env)) {
        MessageBoxW(NULL, L"Яндекс Музыка не найдена.", L"AppYa", MB_ICONERROR);
        return false;
    }

    // If update wiped patch, repair automatically only if version is supported
    if (!env->isPatched) {
        if (env->isSupported) {
            if (PatchAsarAtomic(env)) {
                ExtractModFiles(env->modDir);
            }
        }
    }

    // Launch official client
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    si.cb = sizeof(si);
    memset(&pi, 0, sizeof(pi));

    if (CreateProcessW(env->exePath, NULL, NULL, NULL, FALSE, 0, NULL, env->yandexDir, &si, &pi)) {
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
        return true;
    }

    return false;
}

static bool DoRepair(AppYaEnvironment *env, bool quiet) {
    if (!DetectYandexMusic(env)) {
        if (!quiet) MessageBoxW(NULL, L"Яндекс Музыка не найдена.", L"AppYa", MB_ICONERROR);
        return false;
    }

    if (!env->isSupported) {
        if (!quiet) MessageBoxW(NULL, L"Эта версия Яндекс Музыки пока не поддерживается AppYa.", L"AppYa", MB_ICONWARNING);
        return false;
    }

    if (!env->customFixtureDir[0] && !CheckAndHandleRunningClient(quiet)) {
        return false;
    }

    // Re-extract mod files
    if (!ExtractModFiles(env->modDir)) {
        if (!quiet) MessageBoxW(NULL, L"Не удалось обновить файлы мода.", L"AppYa", MB_ICONERROR);
        return false;
    }

    // Handle ASAR status strictly (Requirement 3)
    if (env->isDamagedPatched) {
        // Damaged patched ASAR: only repair if state is provable via backup
        if (!RestoreAsarBackup(env)) {
            if (!quiet) MessageBoxW(NULL, L"Обнаружен повреждённый patched ASAR, и состояние не может быть доказуемо восстановлено.", L"AppYa", MB_ICONERROR);
            return false;
        }
        if (!DetectYandexMusic(env) || !env->isSupported || env->isPatched) {
            if (!quiet) MessageBoxW(NULL, L"Не удалось подтвердить исходное состояние ASAR после восстановления.", L"AppYa", MB_ICONERROR);
            return false;
        }
        if (!PatchAsarAtomic(env)) {
            if (!quiet) MessageBoxW(NULL, L"Не удалось повторно применить интеграцию к app.asar.", L"AppYa", MB_ICONERROR);
            return false;
        }
    } else if (!env->isPatched) {
        if (!PatchAsarAtomic(env)) {
            if (!quiet) MessageBoxW(NULL, L"Не удалось восстановить интеграцию app.asar.", L"AppYa", MB_ICONERROR);
            return false;
        }
    } else if (!env->isHealthyPatched) {
        if (!quiet) MessageBoxW(NULL, L"Текущая модификация ASAR неизвестна или не поддерживается.", L"AppYa", MB_ICONERROR);
        return false;
    }

    // Re-create shortcut
    wchar_t appyaExe[MAX_PATH];
    swprintf(appyaExe, MAX_PATH, L"%s\\AppYa.exe", env->appyaDir);
    wchar_t myExe[MAX_PATH];
    GetModuleFileNameW(NULL, myExe, MAX_PATH);
    CopyFileW(myExe, appyaExe, FALSE);
    if (!env->customFixtureDir[0]) CreateStartMenuShortcut(appyaExe, env->exePath);

    SaveStateAtomic(env);

    if (!quiet) {
        MessageBoxW(NULL, L"Интеграция AppYa проверена и восстановлена.", L"AppYa", MB_ICONINFORMATION);
    }
    return true;
}

static bool DoUpdate(AppYaEnvironment *env, bool quiet) {
    if (!DetectYandexMusic(env)) {
        if (!quiet) MessageBoxW(NULL, L"Официальная Яндекс Музыка не найдена на этом компьютере.\nПожалуйста, сначала установите Яндекс Музыку.", L"AppYa", MB_ICONERROR);
        return false;
    }

    if (!env->isSupported) {
        if (!quiet) MessageBoxW(NULL, L"Эта версия Яндекс Музыки пока не поддерживается AppYa.", L"AppYa", MB_ICONWARNING);
        return false;
    }

    if (env->isDamagedPatched) {
        if (!RestoreAsarBackup(env) || !DetectYandexMusic(env) || !env->isSupported || env->isPatched) {
            if (!quiet) MessageBoxW(NULL, L"Обнаружен повреждённый ASAR, исходное состояние не может быть подтверждено.", L"AppYa", MB_ICONERROR);
            return false;
        }
    }

    if (!env->customFixtureDir[0] && !CheckAndHandleRunningClient(quiet)) {
        return false;
    }

    // 1. Re-extract updated mod files (scripts, styles, icons)
    if (!ExtractModFiles(env->modDir)) {
        if (!quiet) MessageBoxW(NULL, L"Не удалось обновить файлы AppYa mod.", L"AppYa", MB_ICONERROR);
        return false;
    }

    // 2. Patch app.asar atomically if not already healthy patched
    if (!env->isHealthyPatched) {
        if (!PatchAsarAtomic(env)) {
            if (!quiet) MessageBoxW(NULL, L"Не удалось применить интеграцию к app.asar.", L"AppYa", MB_ICONERROR);
            return false;
        }
    }

    // 3. Update launcher binary in AppYa dir
    wchar_t myExe[MAX_PATH];
    GetModuleFileNameW(NULL, myExe, MAX_PATH);

    wchar_t appyaExe[MAX_PATH];
    swprintf(appyaExe, MAX_PATH, L"%s\\AppYa.exe", env->appyaDir);
    CopyFileW(myExe, appyaExe, FALSE);

    // 4. Update Start Menu shortcut
    if (!env->customFixtureDir[0]) CreateStartMenuShortcut(appyaExe, env->exePath);

    // 5. Save updated state
    SaveStateAtomic(env);

    if (!quiet) {
        MessageBoxW(NULL, L"AppYa Desktop Mod успешно обновлён!\n\nВсе компоненты мода обновлены до актуальной версии.", L"AppYa", MB_ICONINFORMATION);
    }
    return true;
}

static bool DoUninstall(AppYaEnvironment *env, bool quiet) {
    if (!DetectYandexMusic(env)) {
        if (!quiet) MessageBoxW(NULL, L"Яндекс Музыка не найдена.", L"AppYa", MB_ICONERROR);
        return false;
    }

    if (!env->customFixtureDir[0] && !CheckAndHandleRunningClient(quiet)) {
        return false;
    }

    // 1. Restore original app.asar from exact backup
    if (!RestoreAsarBackup(env)) {
        if (!quiet) MessageBoxW(NULL, L"Не удалось восстановить оригинальный app.asar из бэкапа.", L"AppYa", MB_ICONERROR);
        return false;
    }

    // 2. Remove mod files
    RemoveDirectoryRecursive(env->modDir);

    // 3. Remove shortcut
    if (!env->customFixtureDir[0]) RemoveStartMenuShortcut();

    // 4. Remove state, encrypted token, and settings (Requirement 21)
    DeleteFileW(env->statePath);

    wchar_t tokenPath[MAX_PATH];
    swprintf(tokenPath, MAX_PATH, L"%s\\token.enc", env->appyaDir);
    DeleteFileW(tokenPath);

    wchar_t settingsPath[MAX_PATH];
    swprintf(settingsPath, MAX_PATH, L"%s\\settings.json", env->appyaDir);
    DeleteFileW(settingsPath);

    // Remove logs dir
    RemoveDirectoryRecursive(env->logsDir);

    // Remove backup file if exact restore succeeded
    DeleteFileW(env->backupAsarPath);

    wchar_t appyaExe[MAX_PATH];
    swprintf(appyaExe, MAX_PATH, L"%s\\AppYa.exe", env->appyaDir);
    DeleteFileW(appyaExe);

    if (!quiet) {
        MessageBoxW(NULL, L"AppYa Desktop Mod успешно удалён.\nОригинальное состояние Яндекс Музыки полностью восстановлено.\n(Ваши скачанные треки сохранены).", L"AppYa", MB_ICONINFORMATION);
    }
    return true;
}

static void ParseCommandLineOptions(PWSTR pCmdLine, AppYaEnvironment *env, bool *quiet) {
    if (!pCmdLine || !env) return;

    if (wcsstr(pCmdLine, L"/quiet") != NULL || wcsstr(pCmdLine, L"/silent") != NULL) {
        *quiet = true;
    }

    // Parse /fixture <path>
    wchar_t *fixPtr = wcsstr(pCmdLine, L"/fixture");
    if (fixPtr) {
        fixPtr += 8;
        while (*fixPtr == L' ') fixPtr++;
        if (*fixPtr == L'\"') {
            fixPtr++;
            wchar_t *end = wcschr(fixPtr, L'\"');
            if (end) {
                size_t len = end - fixPtr;
                wcsncpy(env->customFixtureDir, fixPtr, len);
                env->customFixtureDir[len] = L'\0';
            }
        } else {
            wchar_t *end = wcschr(fixPtr, L' ');
            if (end) {
                size_t len = end - fixPtr;
                wcsncpy(env->customFixtureDir, fixPtr, len);
                env->customFixtureDir[len] = L'\0';
            } else {
                wcsncpy(env->customFixtureDir, fixPtr, MAX_PATH - 1);
            }
        }
    }

    // Parse /appya-dir <path>
    wchar_t *dirPtr = wcsstr(pCmdLine, L"/appya-dir");
    if (dirPtr) {
        dirPtr += 10;
        while (*dirPtr == L' ') dirPtr++;
        if (*dirPtr == L'\"') {
            dirPtr++;
            wchar_t *end = wcschr(dirPtr, L'\"');
            if (end) {
                size_t len = end - dirPtr;
                wcsncpy(env->customAppyaDir, dirPtr, len);
                env->customAppyaDir[len] = L'\0';
            }
        } else {
            wchar_t *end = wcschr(dirPtr, L' ');
            if (end) {
                size_t len = end - dirPtr;
                wcsncpy(env->customAppyaDir, dirPtr, len);
                env->customAppyaDir[len] = L'\0';
            } else {
                wcsncpy(env->customAppyaDir, dirPtr, MAX_PATH - 1);
            }
        }
    }
}

#define IDC_BTN_LAUNCH 1001
#define IDC_BTN_UPDATE 1002
#define IDC_BTN_INSTALL 1003
#define IDC_BTN_UNINSTALL 1004
#define IDC_BTN_EXIT 1005

static AppYaEnvironment *g_pEnv = NULL;
static HWND g_hTitle = NULL;
static HWND g_hSubtitle = NULL;
static HWND g_hInfo = NULL;
static HWND g_hStatusText = NULL;
static HWND g_hBannerPic = NULL;
static HWND g_hBtnLaunch = NULL;
static HWND g_hBtnUpdate = NULL;
static HWND g_hBtnUninstall = NULL;
static HWND g_hBtnInstall = NULL;
static HWND g_hBtnExit = NULL;

static HFONT g_hFontTitle = NULL;
static HFONT g_hFontNormal = NULL;
static HFONT g_hFontStatus = NULL;
static HFONT g_hFontSub = NULL;
static HBITMAP g_hSidebarBmp = NULL;

#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif
#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1
#define DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1 19
#endif

typedef enum PreferredAppMode {
    PAM_DEFAULT = 0,
    PAM_ALLOWDARK = 1,
    PAM_FORCEDARK = 2,
    PAM_FORCELIGHT = 3,
    PAM_MAX = 4
} PreferredAppMode;

typedef HRESULT (WINAPI *DwmSetWindowAttributeFunc)(HWND, DWORD, LPCVOID, DWORD);
typedef PreferredAppMode (WINAPI *SetPreferredAppModeFunc)(PreferredAppMode);
typedef BOOL (WINAPI *AllowDarkModeForAppFunc)(BOOL);
typedef BOOL (WINAPI *AllowDarkModeForWindowFunc)(HWND, BOOL);

static bool g_bDarkMode = false;
static HBRUSH g_hBgBrush = NULL;

static bool IsSystemDarkMode(void) {
    HKEY hKey;
    DWORD value = 1;
    DWORD size = sizeof(value);
    if (RegOpenKeyExW(HKEY_CURRENT_USER,
        L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        0, KEY_READ, &hKey) == ERROR_SUCCESS) {
        RegQueryValueExW(hKey, L"AppsUseLightTheme", NULL, NULL, (LPBYTE)&value, &size);
        RegCloseKey(hKey);
    }
    return (value == 0);
}

static void InitThemeSupport(void) {
    HMODULE hUxTheme = LoadLibraryW(L"uxtheme.dll");
    if (hUxTheme) {
        SetPreferredAppModeFunc pSetPreferredAppMode =
            (SetPreferredAppModeFunc)GetProcAddress(hUxTheme, MAKEINTRESOURCEA(135));
        if (pSetPreferredAppMode) {
            pSetPreferredAppMode(PAM_ALLOWDARK);
        } else {
            AllowDarkModeForAppFunc pAllowDarkModeForApp =
                (AllowDarkModeForAppFunc)GetProcAddress(hUxTheme, MAKEINTRESOURCEA(133));
            if (pAllowDarkModeForApp) {
                pAllowDarkModeForApp(TRUE);
            }
        }
        FreeLibrary(hUxTheme);
    }
}

static void ApplyWindowTheme(HWND hWnd, bool darkMode) {
    BOOL useDark = darkMode ? TRUE : FALSE;
    HMODULE hDwm = LoadLibraryW(L"dwmapi.dll");
    if (hDwm) {
        DwmSetWindowAttributeFunc pDwmSetWindowAttribute =
            (DwmSetWindowAttributeFunc)GetProcAddress(hDwm, "DwmSetWindowAttribute");
        if (pDwmSetWindowAttribute) {
            if (FAILED(pDwmSetWindowAttribute(hWnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &useDark, sizeof(useDark)))) {
                pDwmSetWindowAttribute(hWnd, DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1, &useDark, sizeof(useDark));
            }
        }
        FreeLibrary(hDwm);
    }

    HMODULE hUxTheme = LoadLibraryW(L"uxtheme.dll");
    if (hUxTheme) {
        AllowDarkModeForWindowFunc pAllowWindow =
            (AllowDarkModeForWindowFunc)GetProcAddress(hUxTheme, MAKEINTRESOURCEA(137));
        if (pAllowWindow) {
            pAllowWindow(hWnd, useDark);
        }
        FreeLibrary(hUxTheme);
    }
}

static void UpdateAppTheme(HWND hWnd) {
    g_bDarkMode = IsSystemDarkMode();
    if (g_hBgBrush && g_hBgBrush != GetStockObject(WHITE_BRUSH)) {
        DeleteObject(g_hBgBrush);
    }
    if (g_bDarkMode) {
        g_hBgBrush = CreateSolidBrush(RGB(30, 30, 34));
    } else {
        g_hBgBrush = (HBRUSH)GetStockObject(WHITE_BRUSH);
    }
    SetClassLongPtrW(hWnd, GCLP_HBRBACKGROUND, (LONG_PTR)g_hBgBrush);
    ApplyWindowTheme(hWnd, g_bDarkMode);
    InvalidateRect(hWnd, NULL, TRUE);
    UpdateWindow(hWnd);
}

static void DrawDarkButton(LPNMCUSTOMDRAW lpcd) {
    HDC hdc = lpcd->hdc;
    RECT rc = lpcd->rc;
    HWND hBtn = lpcd->hdr.hwndFrom;
    UINT id = (UINT)lpcd->hdr.idFrom;

    bool isPressed = (lpcd->uItemState & CDIS_SELECTED) != 0;
    bool isHot = (lpcd->uItemState & CDIS_HOT) != 0;
    bool isFocus = (lpcd->uItemState & CDIS_FOCUS) != 0;
    bool isDefault = (id == IDC_BTN_INSTALL || id == IDC_BTN_LAUNCH);

    // Fill surrounding rectangle with background to ensure smooth rounded corners
    FillRect(hdc, &rc, g_hBgBrush);

    COLORREF bgCol, borderCol, textCol;
    if (isDefault) {
        if (isPressed) {
            bgCol = RGB(29, 78, 216);      // #1d4ed8
            borderCol = RGB(37, 99, 235);
        } else if (isHot) {
            bgCol = RGB(59, 130, 246);      // #3b82f6
            borderCol = RGB(96, 165, 250);
        } else {
            bgCol = RGB(37, 99, 235);      // #2563eb
            borderCol = RGB(59, 130, 246);
        }
        textCol = RGB(255, 255, 255);
    } else {
        if (isPressed) {
            bgCol = RGB(34, 34, 40);
            borderCol = RGB(65, 65, 75);
        } else if (isHot) {
            bgCol = RGB(54, 54, 64);
            borderCol = RGB(95, 95, 110);
        } else {
            bgCol = RGB(44, 44, 52);
            borderCol = RGB(70, 70, 82);
        }
        textCol = RGB(240, 240, 245);
    }

    HBRUSH hBrush = CreateSolidBrush(bgCol);
    HPEN hPen = CreatePen(PS_SOLID, 1, borderCol);
    HBRUSH hOldBrush = (HBRUSH)SelectObject(hdc, hBrush);
    HPEN hOldPen = (HPEN)SelectObject(hdc, hPen);

    RoundRect(hdc, rc.left, rc.top, rc.right, rc.bottom, 8, 8);

    SelectObject(hdc, hOldBrush);
    SelectObject(hdc, hOldPen);
    DeleteObject(hBrush);
    DeleteObject(hPen);

    if (isFocus && !isDefault) {
        HPEN hFocusPen = CreatePen(PS_DOT, 1, RGB(120, 120, 140));
        HPEN hOldP = (HPEN)SelectObject(hdc, hFocusPen);
        HBRUSH hNullB = (HBRUSH)SelectObject(hdc, GetStockObject(NULL_BRUSH));
        RoundRect(hdc, rc.left + 3, rc.top + 3, rc.right - 3, rc.bottom - 3, 4, 4);
        SelectObject(hdc, hOldP);
        SelectObject(hdc, hNullB);
        DeleteObject(hFocusPen);
    }

    wchar_t btnText[128];
    GetWindowTextW(hBtn, btnText, 128);
    SetBkMode(hdc, TRANSPARENT);
    SetTextColor(hdc, textCol);
    HFONT hOldFont = (HFONT)SelectObject(hdc, g_hFontNormal);

    RECT textRc = rc;
    if (isPressed) {
        textRc.top += 1;
        textRc.left += 1;
    }
    DrawTextW(hdc, btnText, -1, &textRc, DT_CENTER | DT_VCENTER | DT_SINGLELINE);

    SelectObject(hdc, hOldFont);
}

static void RefreshInstallerUi(HWND hWnd) {
    if (!g_pEnv) return;
    wchar_t statusBuf[256];
    if (g_pEnv->isPatched) {
        swprintf(statusBuf, 256, L"● Статус: Мод установлен и активен");
        SetWindowTextW(g_hStatusText, statusBuf);
        ShowWindow(g_hBtnLaunch, SW_SHOW);
        ShowWindow(g_hBtnUpdate, SW_SHOW);
        ShowWindow(g_hBtnUninstall, SW_SHOW);
        ShowWindow(g_hBtnInstall, SW_HIDE);
        SetFocus(g_hBtnLaunch);
    } else {
        swprintf(statusBuf, 256, L"○ Статус: Мод не установлен");
        SetWindowTextW(g_hStatusText, statusBuf);
        ShowWindow(g_hBtnLaunch, SW_HIDE);
        ShowWindow(g_hBtnUpdate, SW_HIDE);
        ShowWindow(g_hBtnUninstall, SW_HIDE);
        ShowWindow(g_hBtnInstall, SW_SHOW);
        SetFocus(g_hBtnInstall);
    }
    InvalidateRect(g_hStatusText, NULL, TRUE);
    InvalidateRect(hWnd, NULL, TRUE);
}

static LRESULT CALLBACK InstallerWndProc(HWND hWnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_CREATE: {
            ApplyWindowTheme(hWnd, g_bDarkMode);

            g_hFontTitle = CreateFontW(-20, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
                DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY,
                DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");
            g_hFontSub = CreateFontW(-12, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
                DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY,
                DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");
            g_hFontNormal = CreateFontW(-13, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE,
                DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY,
                DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");
            g_hFontStatus = CreateFontW(-14, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
                DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY,
                DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");

            // Set Window Icons
            HICON hIconBig = (HICON)LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(IDI_APP_ICON),
                IMAGE_ICON, 32, 32, LR_DEFAULTCOLOR);
            HICON hIconSmall = (HICON)LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(IDI_APP_ICON),
                IMAGE_ICON, 16, 16, LR_DEFAULTCOLOR);
            if (hIconBig) SendMessageW(hWnd, WM_SETICON, ICON_BIG, (LPARAM)hIconBig);
            if (hIconSmall) SendMessageW(hWnd, WM_SETICON, ICON_SMALL, (LPARAM)hIconSmall);

            // Left graphic banner (170 x 360)
            g_hSidebarBmp = (HBITMAP)LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(IDB_SIDEBAR_BMP),
                IMAGE_BITMAP, 170, 360, LR_CREATEDIBSECTION);
            if (!g_hSidebarBmp) {
                g_hSidebarBmp = LoadBitmapW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(IDB_SIDEBAR_BMP));
            }

            g_hBannerPic = CreateWindowExW(0, L"STATIC", NULL,
                WS_CHILD | WS_VISIBLE | SS_BITMAP,
                0, 0, 170, 360, hWnd, NULL, NULL, NULL);
            if (g_hSidebarBmp) {
                SendMessageW(g_hBannerPic, STM_SETIMAGE, IMAGE_BITMAP, (LPARAM)g_hSidebarBmp);
            }

            // Right pane: Title & Subtitle
            g_hTitle = CreateWindowExW(0, L"STATIC", L"AppYa Desktop Mod",
                WS_CHILD | WS_VISIBLE | SS_LEFT, 195, 20, 385, 26, hWnd, NULL, NULL, NULL);
            SendMessageW(g_hTitle, WM_SETFONT, (WPARAM)g_hFontTitle, TRUE);

            g_hSubtitle = CreateWindowExW(0, L"STATIC",
                L"Yandex Music Fisher Desktop — интеграция расширения в настольный клиент",
                WS_CHILD | WS_VISIBLE | SS_LEFT, 195, 48, 385, 34, hWnd, NULL, NULL, NULL);
            SendMessageW(g_hSubtitle, WM_SETFONT, (WPARAM)g_hFontSub, TRUE);

            // Client Info
            wchar_t infoBuf[512];
            swprintf(infoBuf, 512, L"Папка клиента:\n%s\nВерсия: %s",
                g_pEnv->yandexDir,
                g_pEnv->appVersion[0] ? g_pEnv->appVersion : L"5.124.1");
            g_hInfo = CreateWindowExW(0, L"STATIC", infoBuf,
                WS_CHILD | WS_VISIBLE | SS_LEFT, 195, 90, 385, 54, hWnd, NULL, NULL, NULL);
            SendMessageW(g_hInfo, WM_SETFONT, (WPARAM)g_hFontNormal, TRUE);

            // Status Indicator
            g_hStatusText = CreateWindowExW(0, L"STATIC", L"",
                WS_CHILD | WS_VISIBLE | SS_LEFT, 195, 156, 385, 26, hWnd, NULL, NULL, NULL);
            SendMessageW(g_hStatusText, WM_SETFONT, (WPARAM)g_hFontStatus, TRUE);

            // Action Buttons - Row 1 (y = 236, h = 40)
            g_hBtnLaunch = CreateWindowExW(0, L"BUTTON", L"Запустить клиент",
                WS_CHILD | WS_TABSTOP | BS_DEFPUSHBUTTON, 195, 236, 185, 40, hWnd, (HMENU)IDC_BTN_LAUNCH, NULL, NULL);
            SendMessageW(g_hBtnLaunch, WM_SETFONT, (WPARAM)g_hFontNormal, TRUE);

            g_hBtnUpdate = CreateWindowExW(0, L"BUTTON", L"Обновить / Переустановить",
                WS_CHILD | WS_TABSTOP | BS_PUSHBUTTON, 395, 236, 185, 40, hWnd, (HMENU)IDC_BTN_UPDATE, NULL, NULL);
            SendMessageW(g_hBtnUpdate, WM_SETFONT, (WPARAM)g_hFontNormal, TRUE);

            g_hBtnInstall = CreateWindowExW(0, L"BUTTON", L"Установить AppYa",
                WS_CHILD | WS_TABSTOP | BS_DEFPUSHBUTTON, 195, 236, 385, 40, hWnd, (HMENU)IDC_BTN_INSTALL, NULL, NULL);
            SendMessageW(g_hBtnInstall, WM_SETFONT, (WPARAM)g_hFontNormal, TRUE);

            // Action Buttons - Row 2 (y = 294, h = 36)
            g_hBtnUninstall = CreateWindowExW(0, L"BUTTON", L"Удалить мод",
                WS_CHILD | WS_TABSTOP | BS_PUSHBUTTON, 195, 294, 185, 36, hWnd, (HMENU)IDC_BTN_UNINSTALL, NULL, NULL);
            SendMessageW(g_hBtnUninstall, WM_SETFONT, (WPARAM)g_hFontNormal, TRUE);

            g_hBtnExit = CreateWindowExW(0, L"BUTTON", L"Выход",
                WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, 395, 294, 185, 36, hWnd, (HMENU)IDC_BTN_EXIT, NULL, NULL);
            SendMessageW(g_hBtnExit, WM_SETFONT, (WPARAM)g_hFontNormal, TRUE);

            RefreshInstallerUi(hWnd);
            return 0;
        }

        case WM_SETTINGCHANGE: {
            UpdateAppTheme(hWnd);
            return 0;
        }

        case WM_NOTIFY: {
            LPNMHDR pnmh = (LPNMHDR)lParam;
            if (pnmh->code == NM_CUSTOMDRAW && g_bDarkMode) {
                LPNMCUSTOMDRAW lpcd = (LPNMCUSTOMDRAW)lParam;
                if (lpcd->dwDrawStage == CDDS_PREPAINT) {
                    DrawDarkButton(lpcd);
                    return CDRF_SKIPDEFAULT;
                }
            }
            break;
        }

        case WM_PAINT: {
            PAINTSTRUCT ps;
            HDC hdc = BeginPaint(hWnd, &ps);
            HPEN hPen = CreatePen(PS_SOLID, 1, g_bDarkMode ? RGB(45, 45, 52) : RGB(225, 225, 230));
            HPEN hOldPen = (HPEN)SelectObject(hdc, hPen);
            MoveToEx(hdc, 170, 0, NULL);
            LineTo(hdc, 170, 360);
            SelectObject(hdc, hOldPen);
            DeleteObject(hPen);
            EndPaint(hWnd, &ps);
            return 0;
        }

        case WM_ERASEBKGND: {
            HDC hdc = (HDC)wParam;
            RECT rc;
            GetClientRect(hWnd, &rc);
            FillRect(hdc, &rc, g_hBgBrush);
            return 1;
        }

        case WM_CTLCOLORDLG:
            return (INT_PTR)g_hBgBrush;

        case WM_CTLCOLORSTATIC: {
            HDC hdcStatic = (HDC)wParam;
            HWND hCtrl = (HWND)lParam;
            SetBkMode(hdcStatic, TRANSPARENT);
            if (g_bDarkMode) {
                if (hCtrl == g_hStatusText) {
                    if (g_pEnv && g_pEnv->isPatched) {
                        SetTextColor(hdcStatic, RGB(48, 209, 88)); // Vibrant Green
                    } else {
                        SetTextColor(hdcStatic, RGB(255, 69, 58)); // Vibrant Coral/Red
                    }
                } else if (hCtrl == g_hSubtitle) {
                    SetTextColor(hdcStatic, RGB(160, 160, 175));
                } else if (hCtrl == g_hInfo) {
                    SetTextColor(hdcStatic, RGB(205, 205, 215));
                } else if (hCtrl == g_hTitle) {
                    SetTextColor(hdcStatic, RGB(245, 245, 250));
                }
            } else {
                if (hCtrl == g_hStatusText) {
                    if (g_pEnv && g_pEnv->isPatched) {
                        SetTextColor(hdcStatic, RGB(16, 137, 62)); // Green
                    } else {
                        SetTextColor(hdcStatic, RGB(214, 57, 43)); // Coral/Red
                    }
                } else if (hCtrl == g_hSubtitle) {
                    SetTextColor(hdcStatic, RGB(110, 110, 120));
                } else if (hCtrl == g_hInfo) {
                    SetTextColor(hdcStatic, RGB(70, 70, 75));
                } else if (hCtrl == g_hTitle) {
                    SetTextColor(hdcStatic, RGB(20, 20, 25));
                }
            }
            return (INT_PTR)g_hBgBrush;
        }

        case WM_COMMAND: {
            int wmId = LOWORD(wParam);
            switch (wmId) {
                case IDC_BTN_LAUNCH:
                    DoLaunch(g_pEnv);
                    DestroyWindow(hWnd);
                    return 0;

                case IDC_BTN_UPDATE:
                    if (DoUpdate(g_pEnv, false)) {
                        int ask = MessageBoxW(hWnd,
                            L"AppYa Desktop Mod успешно обновлён!\n\nЗапустить Яндекс Музыку сейчас?",
                            L"AppYa", MB_YESNO | MB_ICONQUESTION);
                        if (ask == IDYES) {
                            DoLaunch(g_pEnv);
                            DestroyWindow(hWnd);
                        } else {
                            DetectYandexMusic(g_pEnv);
                            RefreshInstallerUi(hWnd);
                        }
                    }
                    return 0;

                case IDC_BTN_INSTALL:
                    if (DoInstall(g_pEnv, false)) {
                        int ask = MessageBoxW(hWnd,
                            L"AppYa Desktop Mod успешно установлен!\n\nЗапустить Яндекс Музыку сейчас?",
                            L"AppYa", MB_YESNO | MB_ICONQUESTION);
                        if (ask == IDYES) {
                            DoLaunch(g_pEnv);
                            DestroyWindow(hWnd);
                        } else {
                            DetectYandexMusic(g_pEnv);
                            RefreshInstallerUi(hWnd);
                        }
                    }
                    return 0;

                case IDC_BTN_UNINSTALL: {
                    int confirm = MessageBoxW(hWnd,
                        L"Вы действительно хотите удалить AppYa Desktop Mod?\n\nОригинальное состояние Яндекс Музыки будет полностью восстановлено.",
                        L"AppYa", MB_YESNO | MB_ICONQUESTION);
                    if (confirm == IDYES) {
                        if (DoUninstall(g_pEnv, false)) {
                            DetectYandexMusic(g_pEnv);
                            RefreshInstallerUi(hWnd);
                        }
                    }
                    return 0;
                }

                case IDC_BTN_EXIT:
                case IDCANCEL:
                    DestroyWindow(hWnd);
                    return 0;
            }
            break;
        }

        case WM_DESTROY:
            if (g_hFontTitle) DeleteObject(g_hFontTitle);
            if (g_hFontSub) DeleteObject(g_hFontSub);
            if (g_hFontNormal) DeleteObject(g_hFontNormal);
            if (g_hFontStatus) DeleteObject(g_hFontStatus);
            if (g_hSidebarBmp) DeleteObject(g_hSidebarBmp);
            if (g_hBgBrush && g_hBgBrush != GetStockObject(WHITE_BRUSH)) {
                DeleteObject(g_hBgBrush);
                g_hBgBrush = NULL;
            }
            PostQuitMessage(0);
            return 0;
    }
    return DefWindowProcW(hWnd, msg, wParam, lParam);
}

int RunWallpaper(void);
int AttachWallpaper(void);
int WatchWallpaperVisibility(void);

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, PWSTR pCmdLine, int nCmdShow) {
    if (wcscmp(pCmdLine, L"/wallpaper") == 0) {
        return RunWallpaper();
    }
    if (wcscmp(pCmdLine, L"/wallpaper-visibility") == 0) {
        return WatchWallpaperVisibility();
    }
    if (wcscmp(pCmdLine, L"/wallpaper-window") == 0) {
        return AttachWallpaper();
    }
    InitCommonControls();
    InitThemeSupport();

    // Single instance mutex for installer actions (Requirement 33)
    HANDLE hMutex = CreateMutexW(NULL, FALSE, L"Local\\AppYaInstallerMutex");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        if (wcsstr(pCmdLine, L"/install") != NULL || wcsstr(pCmdLine, L"--install") != NULL ||
            wcsstr(pCmdLine, L"/update") != NULL || wcsstr(pCmdLine, L"--update") != NULL ||
            wcsstr(pCmdLine, L"/repair") != NULL || wcsstr(pCmdLine, L"--repair") != NULL ||
            wcsstr(pCmdLine, L"/uninstall") != NULL || wcsstr(pCmdLine, L"--uninstall") != NULL) {
            CloseHandle(hMutex);
            return 2; // Busy
        }
    }

    AppYaEnvironment env;
    memset(&env, 0, sizeof(env));
    bool quiet = false;

    ParseCommandLineOptions(pCmdLine, &env, &quiet);

    // Command line flags (support both /flag and --flag)
    if (wcsstr(pCmdLine, L"/derive") != NULL || wcsstr(pCmdLine, L"--derive") != NULL ||
        wcsstr(pCmdLine, L"/keys") != NULL || wcsstr(pCmdLine, L"--keys") != NULL) {
        DetectYandexMusic(&env);
        DynamicCompatibilityDescriptor dyn;
        memset(&dyn, 0, sizeof(dyn));
        const wchar_t *targetAsar = env.asarPath;
        bool ok = false;
        if (wcslen(targetAsar) > 0) {
            ok = DeriveCompatibilityDescriptor(targetAsar, &dyn);
        }
        if (ok) {
            char jsonOut[2048];
            sprintf(jsonOut,
                "{\n"
                "  \"version\": \"%S\",\n"
                "  \"originalAsarSha256\": \"%s\",\n"
                "  \"patchedAsarSha256\": \"%s\",\n"
                "  \"originalIndexSha256\": \"%s\",\n"
                "  \"patchedIndexSha256\": \"%s\",\n"
                "  \"patchedHeaderSha256\": \"%s\"\n"
                "}\n",
                dyn.appVersion,
                dyn.originalAsarSha256,
                dyn.patchedAsarSha256,
                dyn.originalIndexSha256,
                dyn.patchedIndexSha256,
                dyn.patchedHeaderSha256);

            HANDLE hStdOut = GetStdHandle(STD_OUTPUT_HANDLE);
            if (!hStdOut || hStdOut == INVALID_HANDLE_VALUE) {
                if (AttachConsole(ATTACH_PARENT_PROCESS)) {
                    hStdOut = GetStdHandle(STD_OUTPUT_HANDLE);
                }
            }
            if (hStdOut && hStdOut != INVALID_HANDLE_VALUE) {
                DWORD written = 0;
                WriteFile(hStdOut, jsonOut, (DWORD)strlen(jsonOut), &written, NULL);
            } else if (!quiet) {
                wchar_t msgW[2048];
                MultiByteToWideChar(CP_UTF8, 0, jsonOut, -1, msgW, 2048);
                MessageBoxW(NULL, msgW, L"AppYa — Вычисленные версия и ключи", MB_OK | MB_ICONINFORMATION);
            }
            if (hMutex) CloseHandle(hMutex);
            return 0;
        } else {
            const char *errMsg = "Error: Failed to derive compatibility descriptor from ASAR.\n";
            HANDLE hStdErr = GetStdHandle(STD_ERROR_HANDLE);
            if (!hStdErr || hStdErr == INVALID_HANDLE_VALUE) {
                if (AttachConsole(ATTACH_PARENT_PROCESS)) {
                    hStdErr = GetStdHandle(STD_ERROR_HANDLE);
                }
            }
            if (hStdErr && hStdErr != INVALID_HANDLE_VALUE) {
                DWORD written = 0;
                WriteFile(hStdErr, errMsg, (DWORD)strlen(errMsg), &written, NULL);
            } else if (!quiet) {
                MessageBoxW(NULL, L"Не удалось извлечь версию и ключи из app.asar", L"AppYa Error", MB_OK | MB_ICONERROR);
            }
            if (hMutex) CloseHandle(hMutex);
            return 1;
        }
    }
    if (wcsstr(pCmdLine, L"/install") != NULL || wcsstr(pCmdLine, L"--install") != NULL) {
        bool ok = DoInstall(&env, quiet);
        if (hMutex) CloseHandle(hMutex);
        return ok ? 0 : 1;
    }
    if (wcsstr(pCmdLine, L"/update") != NULL || wcsstr(pCmdLine, L"--update") != NULL) {
        bool ok = DoUpdate(&env, quiet);
        if (hMutex) CloseHandle(hMutex);
        return ok ? 0 : 1;
    }
    if (wcsstr(pCmdLine, L"/launch") != NULL || wcsstr(pCmdLine, L"--launch") != NULL) {
        bool ok = DoLaunch(&env);
        if (hMutex) CloseHandle(hMutex);
        return ok ? 0 : 1;
    }
    if (wcsstr(pCmdLine, L"/repair") != NULL || wcsstr(pCmdLine, L"--repair") != NULL) {
        bool ok = DoRepair(&env, quiet);
        if (hMutex) CloseHandle(hMutex);
        return ok ? 0 : 1;
    }
    if (wcsstr(pCmdLine, L"/uninstall") != NULL || wcsstr(pCmdLine, L"--uninstall") != NULL) {
        bool ok = DoUninstall(&env, quiet);
        if (hMutex) CloseHandle(hMutex);
        return ok ? 0 : 1;
    }

    // Interactive GUI mode (No flags)
    DetectYandexMusic(&env);

    wchar_t msg[1024];
    if (wcslen(env.yandexDir) == 0) {
        swprintf(msg, 1024,
            L"Официальная Яндекс Музыка не обнаружена на компьютере.\n\n"
            L"Пожалуйста, сначала установите приложение Яндекс Музыка.");
        MessageBoxW(NULL, msg, L"AppYa Desktop Installer", MB_ICONWARNING);
        if (hMutex) CloseHandle(hMutex);
        return 0;
    }

    if (!env.isSupported && !env.isPatched) {
        swprintf(msg, 1024,
            L"Эта версия Яндекс Музыки пока не поддерживается AppYa.\n\n"
            L"Версия: %s\n"
            L"Хэш ASAR: %S",
            env.appVersion[0] ? env.appVersion : L"Неизвестно",
            env.currentSha256);
        MessageBoxW(NULL, msg, L"AppYa Desktop", MB_ICONWARNING);
        if (hMutex) CloseHandle(hMutex);
        return 0;
    }

    g_pEnv = &env;

    g_bDarkMode = IsSystemDarkMode();
    if (g_bDarkMode) {
        g_hBgBrush = CreateSolidBrush(RGB(30, 30, 34));
    } else {
        g_hBgBrush = (HBRUSH)GetStockObject(WHITE_BRUSH);
    }

    WNDCLASSEXW wcex;
    memset(&wcex, 0, sizeof(wcex));
    wcex.cbSize = sizeof(wcex);
    wcex.lpfnWndProc = InstallerWndProc;
    wcex.hInstance = hInstance;
    wcex.hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_ARROW);
    wcex.hIcon = LoadIconW(hInstance, MAKEINTRESOURCEW(IDI_APP_ICON));
    wcex.hIconSm = (HICON)LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_APP_ICON), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR);
    wcex.hbrBackground = g_hBgBrush;
    wcex.lpszClassName = L"AppYaInstallerWindowClass";
    RegisterClassExW(&wcex);

    RECT rc = {0, 0, 600, 360};
    AdjustWindowRect(&rc, WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX, FALSE);
    int w = rc.right - rc.left;
    int h = rc.bottom - rc.top;
    int x = (GetSystemMetrics(SM_CXSCREEN) - w) / 2;
    int y = (GetSystemMetrics(SM_CYSCREEN) - h) / 2;

    HWND hWnd = CreateWindowExW(0, wcex.lpszClassName, L"AppYa Desktop",
        WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX,
        x, y, w, h, NULL, NULL, hInstance, NULL);

    if (!hWnd) {
        if (hMutex) CloseHandle(hMutex);
        return 1;
    }

    ApplyWindowTheme(hWnd, g_bDarkMode);

    ShowWindow(hWnd, nCmdShow ? nCmdShow : SW_SHOWNORMAL);
    UpdateWindow(hWnd);

    MSG winMsg;
    while (GetMessageW(&winMsg, NULL, 0, 0)) {
        if (!IsDialogMessageW(hWnd, &winMsg)) {
            TranslateMessage(&winMsg);
            DispatchMessageW(&winMsg);
        }
    }

    if (hMutex) CloseHandle(hMutex);
    return 0;
}
