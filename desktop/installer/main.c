#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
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
    if (!env->customFixtureDir[0])
        MessageBoxW(NULL, L"Не удалось запустить Яндекс Музыку.", L"AppYa", MB_ICONERROR);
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

enum { IDC_PRIMARY = 1001, IDC_SECONDARY, IDC_REMOVE };
static AppYaEnvironment *g_pEnv;
static HFONT g_title, g_body, g_bold, g_smallBold;
static int g_dpi = 96;
static bool g_changed;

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

static int Px(int value) {
    return MulDiv(value, g_dpi, 96);
}

static COLORREF Background(void) {
    return g_bDarkMode ? RGB(20, 20, 23) : RGB(246, 246, 249);
}

static COLORREF Foreground(void) {
    return g_bDarkMode ? RGB(248, 248, 250) : RGB(24, 24, 27);
}

// GDI RoundRect clips the curved edge to whole pixels. Rasterize the four
// identical corners once with subpixel coverage, then submit a single DIB.
static DWORD MixPixel(COLORREF base, COLORREF ink, int alpha) {
    int inv = 256 - alpha;
    return RGB((GetBValue(ink) * alpha + GetBValue(base) * inv) >> 8,
               (GetGValue(ink) * alpha + GetGValue(base) * inv) >> 8,
               (GetRValue(ink) * alpha + GetRValue(base) * inv) >> 8);
}

static void BoxOn(HDC dc, int x, int y, int width, int height, int radius, COLORREF color, COLORREF base) {
    if (width <= 0 || height <= 0) return;
    radius = min(radius, min(width, height) / 2);
    size_t count = (size_t)width * height;
    DWORD *pixels = malloc(count * sizeof(*pixels));
    if (!pixels) {
        RECT rect = { x, y, x + width, y + height };
        SetDCBrushColor(dc, color);
        FillRect(dc, &rect, GetStockObject(DC_BRUSH));
        return;
    }
    const DWORD solid = MixPixel(base, color, 256);
    for (size_t i = 0; i < count; ++i) pixels[i] = solid;
    for (int j = 0; j < radius; ++j) {
        for (int i = 0; i < radius; ++i) {
            double dx = radius - i - .5, dy = radius - j - .5;
            double coverage = radius + .5 - sqrt(dx * dx + dy * dy);
            if (coverage >= 1) break;
            DWORD c = MixPixel(base, color, coverage <= 0 ? 0 : (int)(coverage * 256 + .5));
            int top = j * width, bottom = (height - j - 1) * width, right = width - i - 1;
            pixels[top + i] = pixels[top + right] = pixels[bottom + i] = pixels[bottom + right] = c;
        }
    }
    BITMAPINFO info = {0};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    SetDIBitsToDevice(dc, x, y, width, height, 0, 0, 0, height, pixels, &info, DIB_RGB_COLORS);
    free(pixels);
}

static void Box(HDC dc, int x, int y, int width, int height, int radius, COLORREF color) {
    BoxOn(dc, x, y, width, height, radius, color, Background());
}

static void Label(HDC dc, RECT bounds, HFONT font, COLORREF color, const wchar_t *text, UINT flags) {
    HGDIOBJ old = SelectObject(dc, font);
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, color);
    DrawTextW(dc, text, -1, &bounds, DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX | flags);
    SelectObject(dc, old);
}

static void Line(HDC dc, int x, int y, int width, int height, HFONT font, COLORREF color, const wchar_t *text, UINT flags) {
    RECT rect = {Px(x), Px(y), Px(x + width), Px(y + height)};
    Label(dc, rect, font, color, text, flags);
}

static void PaintInstaller(HWND window, HDC dc) {
    RECT bounds;
    GetClientRect(window, &bounds);
    SetDCBrushColor(dc, Background());
    FillRect(dc, &bounds, GetStockObject(DC_BRUSH));

    const COLORREF muted = g_bDarkMode ? RGB(174, 174, 185) : RGB(87, 87, 98);
    const COLORREF accent = RGB(255, 208, 26);
    Box(dc, Px(28), Px(24), Px(54), Px(54), Px(16), accent);
    const int bars[] = {10, 22, 34, 18, 10};
    for (int i = 0; i < 5; i++)
        BoxOn(dc, Px(39 + i * 7), Px(51 - bars[i] / 2), Px(4), Px(bars[i]), Px(2), RGB(20, 20, 23), accent);
    Line(dc, 98, 21, 230, 33, g_title, Foreground(), L"AppYa Desktop", 0);
    Line(dc, 99, 54, 230, 22, g_body, muted, L"Мод для Яндекс Музыки", 0);

    bool ready = g_pEnv->isPatched && !g_changed;
    COLORREF badge = ready ? (g_bDarkMode ? RGB(31, 55, 45) : RGB(214, 244, 225))
                           : (g_bDarkMode ? RGB(60, 50, 26) : RGB(255, 239, 192));
    COLORREF ink = ready ? (g_bDarkMode ? RGB(111, 224, 165) : RGB(12, 104, 65))
                         : (g_bDarkMode ? RGB(255, 218, 95) : RGB(127, 80, 0));
    Box(dc, Px(346), Px(33), Px(156), Px(36), Px(18), badge);
    Line(dc, 346, 33, 156, 36, g_smallBold, ink, ready ? L"Установлено" :
        g_changed ? L"Есть изменения" : L"Не установлено", DT_CENTER);

    Box(dc, Px(28), Px(100), Px(474), Px(82), Px(15),
        g_bDarkMode ? RGB(34, 34, 39) : RGB(255, 255, 255));
    wchar_t version[256];
    swprintf_s(version, ARRAYSIZE(version), L"Яндекс Музыка   %s", g_pEnv->appVersion);
    Line(dc, 46, 113, 438, 26, g_bold, Foreground(), version, DT_END_ELLIPSIS);
    Line(dc, 46, 140, 438, 25, g_body, muted, g_pEnv->yandexDir, DT_PATH_ELLIPSIS);
}

static void PaintButton(const DRAWITEMSTRUCT *item) {
    bool primary = item->CtlID == IDC_PRIMARY;
    bool remove = item->CtlID == IDC_REMOVE;
    bool pressed = (item->itemState & ODS_SELECTED) != 0;
    COLORREF fill = g_bDarkMode ? RGB(50, 50, 57) : RGB(229, 229, 235);
    COLORREF ink = Foreground();
    if (primary) {
        fill = pressed ? RGB(228, 176, 0) : RGB(255, 208, 26);
        ink = RGB(20, 20, 23);
    } else if (remove) {
        fill = Background();
        ink = g_bDarkMode ? RGB(246, 142, 146) : RGB(175, 41, 51);
    } else if (pressed) fill = g_bDarkMode ? RGB(72, 72, 82) : RGB(211, 211, 222);
    RECT r = item->rcItem;
    HDC dc = item->hDC;
    SetDCBrushColor(dc, Background());
    FillRect(dc, &r, GetStockObject(DC_BRUSH));
    Box(dc, 0, 0, r.right, r.bottom, Px(18), fill);
    wchar_t title[128];
    GetWindowTextW(item->hwndItem, title, ARRAYSIZE(title));
    if (pressed) OffsetRect(&r, 0, Px(1));
    Label(dc, r, remove ? g_body : g_bold, ink, title, DT_CENTER);
    if ((item->itemState & (ODS_FOCUS | ODS_NOFOCUSRECT)) == ODS_FOCUS) {
        InflateRect(&r, -Px(6), -Px(6));
        DrawFocusRect(dc, &r);
    }
}

static HFONT Font(int size, int weight) {
    return CreateFontW(-Px(size), 0, 0, 0, weight, FALSE, FALSE, FALSE, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, ANTIALIASED_QUALITY, DEFAULT_PITCH, L"Segoe UI");
}

static void ReleaseFonts(void) {
    DeleteObject(g_title);
    DeleteObject(g_body);
    DeleteObject(g_bold);
    DeleteObject(g_smallBold);
}

static void Layout(HWND window) {
    ReleaseFonts();
    g_title = Font(24, FW_BOLD);
    g_bold = Font(16, FW_SEMIBOLD);
    g_body = Font(15, FW_NORMAL);
    g_smallBold = Font(14, FW_SEMIBOLD);
    bool installed = g_pEnv->isPatched;
    HWND primary = GetDlgItem(window, IDC_PRIMARY), secondary = GetDlgItem(window, IDC_SECONDARY);
    HWND remove = GetDlgItem(window, IDC_REMOVE);
    SetWindowTextW(primary, !installed ? L"Установить AppYa" : g_changed ? L"Обновить AppYa" : L"Запустить Яндекс Музыку");
    SetWindowTextW(secondary, g_changed ? L"Запустить" : L"Переустановить");
    MoveWindow(primary, Px(28), Px(206), Px(installed ? 268 : 474), Px(58), TRUE);
    MoveWindow(secondary, Px(312), Px(206), Px(190), Px(58), TRUE);
    MoveWindow(remove, Px(177), Px(273), Px(176), Px(44), TRUE);
    ShowWindow(secondary, installed ? SW_SHOW : SW_HIDE);
    ShowWindow(remove, installed ? SW_SHOW : SW_HIDE);
    RedrawWindow(window, NULL, NULL, RDW_INVALIDATE | RDW_ALLCHILDREN);
}

static void Refresh(HWND window) {
    g_changed = g_pEnv->isPatched && (!g_pEnv->isHealthyPatched || !ModFilesMatch(g_pEnv->modDir));
    Layout(window);
    SetFocus(GetDlgItem(window, IDC_PRIMARY));
}

static LRESULT CALLBACK InstallerWndProc(HWND window, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_CREATE:
            for (int id = IDC_PRIMARY; id <= IDC_REMOVE; id++) {
                if (!CreateWindowW(L"BUTTON", id == IDC_REMOVE ? L"Удалить AppYa" : L"",
                    WS_TABSTOP | WS_CHILD | WS_VISIBLE | BS_OWNERDRAW, 0, 0, 0, 0,
                    window, (HMENU)(INT_PTR)id, GetModuleHandleW(NULL), NULL)) return -1;
            }
            Refresh(window);
            return 0;
        case WM_DPICHANGED: {
            g_dpi = HIWORD(wParam);
            RECT *r = (RECT *)lParam;
            SetWindowPos(window, NULL, r->left, r->top, r->right - r->left, r->bottom - r->top,
                SWP_NOACTIVATE | SWP_NOZORDER);
            Layout(window);
            return 0;
        }
        case WM_SETTINGCHANGE:
            g_bDarkMode = IsSystemDarkMode();
            ApplyWindowTheme(window, g_bDarkMode);
            RedrawWindow(window, NULL, NULL, RDW_INVALIDATE | RDW_ALLCHILDREN);
            return 0;
        case WM_PAINT: {
            PAINTSTRUCT ps;
            HDC dc = BeginPaint(window, &ps);
            PaintInstaller(window, dc);
            EndPaint(window, &ps);
            return 0;
        }
        case WM_DRAWITEM:
            PaintButton((const DRAWITEMSTRUCT *)lParam);
            return TRUE;
        case WM_COMMAND: {
            int id = LOWORD(wParam);
            if (id == IDCANCEL) {
                DestroyWindow(window);
                return 0;
            }
            if (id == IDOK) id = GetDlgCtrlID(GetFocus());
            if (id == IDC_REMOVE) {
                if (MessageBoxW(window,
                    L"Удалить AppYa и восстановить Яндекс Музыку?\n\nНастройки и авторизация AppYa будут удалены. Скачанные треки останутся.",
                    L"Удаление AppYa", MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2) != IDYES) return 0;
                if (!DoUninstall(g_pEnv, false)) return 0;
            } else if (id == IDC_PRIMARY || id == IDC_SECONDARY) {
                int launchButton = g_changed ? IDC_SECONDARY : IDC_PRIMARY;
                if (g_pEnv->isPatched && id == launchButton) {
                    if (DoLaunch(g_pEnv)) DestroyWindow(window);
                    return 0;
                }
                if (!DoInstall(g_pEnv, false)) return 0;
            } else return 0;
            DetectYandexMusic(g_pEnv);
            Refresh(window);
            return 0;
        }
        case WM_DESTROY:
            ReleaseFonts();
            PostQuitMessage(0);
            return 0;
    }
    return DefWindowProcW(window, msg, wParam, lParam);
}

int RunWallpaper(BOOL still);
int AttachWallpaper(void);
int WatchWallpaperVisibility(void);
int RunWallpaperLyrics(void);

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, PWSTR pCmdLine, int nCmdShow) {
    if (wcscmp(pCmdLine, L"/wallpaper") == 0) {
        return RunWallpaper(FALSE);
    }
    if (wcscmp(pCmdLine, L"/wallpaper-still") == 0) {
        return RunWallpaper(TRUE);
    }
    if (wcscmp(pCmdLine, L"/wallpaper-visibility") == 0) {
        return WatchWallpaperVisibility();
    }
    if (wcscmp(pCmdLine, L"/wallpaper-window") == 0) {
        return AttachWallpaper();
    }
    if (wcscmp(pCmdLine, L"/wallpaper-lyrics") == 0) {
        return RunWallpaperLyrics();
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
    if (wcsstr(pCmdLine, L"/install") != NULL || wcsstr(pCmdLine, L"--install") != NULL ||
        wcsstr(pCmdLine, L"/update") != NULL || wcsstr(pCmdLine, L"--update") != NULL) {
        bool ok = DoInstall(&env, quiet);
        if (ok && !quiet) MessageBoxW(NULL, L"AppYa установлен. Можно запускать Яндекс Музыку.", L"AppYa", MB_ICONINFORMATION);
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
        if (ok && !quiet) MessageBoxW(NULL, L"AppYa удалён. Скачанные треки сохранены.", L"AppYa", MB_ICONINFORMATION);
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
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    g_dpi = GetDpiForSystem();

    WNDCLASSEXW wcex;
    memset(&wcex, 0, sizeof(wcex));
    wcex.cbSize = sizeof(wcex);
    wcex.lpfnWndProc = InstallerWndProc;
    wcex.hInstance = hInstance;
    wcex.hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_ARROW);
    wcex.hIcon = LoadIconW(hInstance, MAKEINTRESOURCEW(IDI_APP_ICON));
    wcex.hIconSm = (HICON)LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_APP_ICON), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR);
    wcex.lpszClassName = L"AppYaInstallerWindowClass";
    RegisterClassExW(&wcex);

    RECT rc = {0, 0, Px(530), Px(332)};
    DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
    AdjustWindowRectExForDpi(&rc, style, FALSE, 0, g_dpi);
    int w = rc.right - rc.left;
    int h = rc.bottom - rc.top;
    int x = (GetSystemMetrics(SM_CXSCREEN) - w) / 2;
    int y = (GetSystemMetrics(SM_CYSCREEN) - h) / 2;

    HWND hWnd = CreateWindowExW(0, wcex.lpszClassName, L"AppYa Desktop",
        style,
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
