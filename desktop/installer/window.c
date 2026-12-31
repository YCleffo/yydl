#include "installer.h"
#include "mod_extractor.h"
#include <commctrl.h>
#include <dwmapi.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

enum { IDC_PRIMARY = 1001, IDC_SECONDARY, IDC_REMOVE, IDC_RECHECK, IDC_LITE, IDC_FULL, IDC_MODELS, IDC_SKIP };
#ifdef APPYA_LITE
enum { CLIENT_W = 548, CLIENT_H = 399 };
#else
enum { CLIENT_W = 548, CLIENT_H = 545 };
#endif
static DWORD g_downloaded, g_total;
typedef enum { DASHBOARD, WORKING, CONFIRM_CLOSE, CONFIRM_REMOVE, DONE, PROBLEM, INFO } Page;
static InstallerJob *g_job;
static Page g_page;
static InstallerAction g_action, g_primary, g_secondary;
static HFONT g_title, g_body, g_bold, g_small, g_smallBold, g_heading;
static int g_dpi = 96;
static const wchar_t *g_step;
static int g_pulse;
static bool g_scanned, g_exiting;
static bool g_bDarkMode = true;
static HANDLE g_worker;
static int g_result;
static DWORD g_lastChecked;
static wchar_t g_checkedTime[20];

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

static void ApplyWindowTheme(HWND window) {
    BOOL dark = g_bDarkMode;
    if (FAILED(DwmSetWindowAttribute(window, 20, &dark, sizeof(dark))))
        DwmSetWindowAttribute(window, 19, &dark, sizeof(dark));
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

static COLORREF Muted(void) {
    return g_bDarkMode ? RGB(174, 174, 186) : RGB(90, 91, 105);
}

static COLORREF Surface(void) {
    return g_bDarkMode ? RGB(34, 34, 39) : RGB(255, 255, 255);
}

static COLORREF Positive(void) {
    return g_bDarkMode ? RGB(114, 229, 173) : RGB(13, 113, 73);
}

static COLORREF Warning(void) {
    return g_bDarkMode ? RGB(255, 213, 76) : RGB(145, 88, 0);
}

static COLORREF Negative(void) {
    return g_bDarkMode ? RGB(255, 152, 153) : RGB(175, 41, 51);
}

static const wchar_t *WorkingTitle(void) {
    switch (g_action) {
        case ACTION_LAUNCH: return L"Запускаю Яндекс Музыку";
        case ACTION_UPDATE: return L"Обновляю AppYa";
        case ACTION_REPAIR: return L"Восстанавливаю AppYa";
        case ACTION_REINSTALL: return L"Переустанавливаю AppYa";
        case ACTION_INSTALL: return L"Устанавливаю AppYa";
        case ACTION_REMOVE: return L"Удаляю AppYa";
        default: return L"Проверяю установку";
    }
}

static const wchar_t *PageTitle(void) {
    switch (g_page) {
        case WORKING: return WorkingTitle();
        case CONFIRM_CLOSE: return L"Закрыть Яндекс Музыку?";
        case CONFIRM_REMOVE: return L"Удалить AppYa?";
        case INFO: return L"Сведения о совместимости";
        case PROBLEM:
            if (g_job->status == CLIENT_MISSING && g_job->action == ACTION_CHECK) return L"Яндекс Музыка не найдена";
            if (g_job->status == CLIENT_UNSUPPORTED) return L"Версия не поддерживается";
            return L"Не удалось завершить операцию";
        case DONE:
            switch (g_action) {
                case ACTION_UPDATE: return L"AppYa обновлён";
                case ACTION_REPAIR: return L"AppYa восстановлен";
                case ACTION_REINSTALL: return L"AppYa переустановлен";
                case ACTION_REMOVE: return L"AppYa удалён";
                default: return L"AppYa установлен";
            }
        default: return L"AppYa Desktop";
    }
}

static const wchar_t *Badge(void) {
    switch (g_page) {
        case WORKING: return L"В процессе";
        case DONE: return (g_job->shortcutWarning || g_job->modelWarning) ? L"Есть замечание" : L"Готово";
        case PROBLEM: return L"Ошибка";
        case CONFIRM_CLOSE: case CONFIRM_REMOVE: return L"Подтверждение";
        case INFO: return L"Проверено";
        default: break;
    }
    switch (g_job->status) {
        case INSTALLED: return L"Установлено";
        case DIFFERENT_BUILD: return L"Другая сборка";
        case NEWER_INSTALLED: return L"Установлена новее";
        case NEEDS_REPAIR: return L"Нужен ремонт";
        case CLIENT_UPDATED: return L"Плеер обновлён";
        default: return L"Не установлено";
    }
}

static void Wrap(HDC dc, int x, int y, int width, int height, const wchar_t *text, COLORREF color) {
    RECT rect = {Px(x), Px(y), Px(x + width), Px(y + height)};
    HGDIOBJ old = SelectObject(dc, g_body);
    SetTextColor(dc, color);
    SetBkMode(dc, TRANSPARENT);
    DrawTextW(dc, text, -1, &rect, DT_CENTER | DT_WORDBREAK | DT_NOPREFIX);
    SelectObject(dc, old);
}

static void Header(HDC dc) {
    const COLORREF accent = RGB(255, 209, 26);
    Box(dc, Px(26), Px(23), Px(52), Px(52), Px(16), accent);
    const int bars[] = {10, 22, 34, 18, 10};
    for (int i = 0; i < 5; i++)
        BoxOn(dc, Px(36 + i * 7), Px(49 - bars[i] / 2), Px(4), Px(bars[i]), Px(2), RGB(20, 20, 23), accent);
    Line(dc, 93, 19, 241, 33, g_title, Foreground(), L"AppYa Desktop", 0);
#ifdef APPYA_LITE
    Line(dc, 94, 52, 246, 23, g_small, Muted(), L"Установщик Lite " APPYA_VERSION_W L"  ·  " APPYA_BUILD_W, 0);
#else
    Line(dc, 94, 52, 246, 23, g_small, Muted(), L"Установщик " APPYA_VERSION_W L"  ·  " APPYA_BUILD_W, 0);
#endif

    bool ready = (g_page == DONE && !g_job->shortcutWarning && !g_job->modelWarning) || g_page == INFO ||
                 (g_page == DASHBOARD && g_job->status == INSTALLED);
    bool error = g_page == PROBLEM || g_page == CONFIRM_REMOVE;
    COLORREF badge = ready ? (g_bDarkMode ? RGB(30, 54, 45) : RGB(212, 244, 226))
        : error ? (g_bDarkMode ? RGB(66, 37, 42) : RGB(255, 221, 223))
        : (g_bDarkMode ? RGB(59, 50, 28) : RGB(255, 239, 192));
    COLORREF color = ready ? Positive() : error ? Negative() : Warning();
    Box(dc, Px(357), Px(32), Px(165), Px(34), Px(17), badge);
    Line(dc, 357, 32, 165, 34, g_smallBold, color, Badge(), DT_CENTER);
}

static bool ChangingEdition(void) {
    const AppYaEnvironment *env = &g_job->env;
    return env->installedEdition[0] && env->lite != (wcscmp(env->installedEdition, L"lite") == 0);
}

static void Dashboard(HDC dc) {
    const AppYaEnvironment *env = &g_job->env;
    Box(dc, Px(26), Px(97), Px(496), Px(145), Px(18), Surface());
    Line(dc, 45, 110, 260, 26, g_bold, Foreground(), L"Яндекс Музыка", 0);
    Line(dc, 297, 110, 206, 26, g_bold, Foreground(), env->appVersion[0] ? env->appVersion : L"Версия неизвестна", DT_RIGHT);
    Line(dc, 45, 136, 458, 21, g_small, Muted(), env->yandexDir, DT_PATH_ELLIPSIS);
    BoxOn(dc, Px(45), Px(169), Px(458), max(Px(1), 1), 0, g_bDarkMode ? RGB(55,55,61) : RGB(228,228,235), Surface());
    Line(dc, 45, 181, 210, 26, g_bold, Foreground(), env->installedEdition[0] ? (!wcscmp(env->installedEdition, L"lite") ? L"AppYa Lite" : L"AppYa Full") : L"AppYa Desktop", 0);
    wchar_t version[160];
    swprintf_s(version, ARRAYSIZE(version), L"%s%s%s",
        env->modVersion[0] ? env->modVersion : env->isPatched ? L"Неизвестная версия" : L"Не установлен",
        env->modBuild[0] ? L"   ·   " : L"", env->modBuild);
    Line(dc, 245, 181, 258, 26, g_bold, Foreground(), version, DT_RIGHT | DT_END_ELLIPSIS);
    const wchar_t *note = L"Выберите установку AppYa для этого плеера";
    switch (g_job->status) {
        case INSTALLED: note = L"Файлы совпадают с этой сборкой"; break;
        case CLIENT_UPDATED: note = L"После обновления плеера нужно подключить AppYa заново"; break;
        case NEEDS_REPAIR: note = L"Часть файлов отсутствует или отличается от установщика"; break;
        case DIFFERENT_BUILD:
            note = ChangingEdition()
                ? L"При смене версии настройки и тексты сохранятся"
                : L"В установщике другая версия или сборка AppYa";
            break;
        case NEWER_INSTALLED: note = L"Для переустановки откройте более новый установщик"; break;
        default: break;
    }
    Line(dc, 45, 207, 458, 21, g_small, g_job->status == INSTALLED ? Positive() : Muted(), note, DT_END_ELLIPSIS);
    COLORREF dot = env->isRunning ? Positive() : Muted();
    Box(dc, Px(31), Px(266), Px(8), Px(8), Px(4), dot);
    Line(dc, 48, 258, 225, 23, g_small, Muted(), env->isRunning ? L"Плеер запущен" : L"Плеер закрыт", 0);
    wchar_t checked[96];
    swprintf_s(checked, ARRAYSIZE(checked), L"Проверено в %s", g_checkedTime);
    Line(dc, 277, 258, 241, 23, g_small, Muted(), checked, DT_RIGHT);
    // Edition selection is independent of the native player and its settings.
#ifndef APPYA_LITE
    const bool lite = env->lite;
    Line(dc, 28, 293, 246, 24, g_bold, Foreground(), L"Версия AppYa", 0);
    wchar_t bytes[96];
    DWORD need = lite ? 0 : g_job->modelBytes;
    if (need) {
        swprintf_s(bytes, ARRAYSIZE(bytes), L"%s  %lu,%lu МБ", !g_job->downloadModels ? L"Позже" :
                   g_job->status == INSTALLED ? L"При переустановке" : L"Скачать",
                   need / 1000000, need / 100000 % 10);
    } else wcscpy_s(bytes, ARRAYSIZE(bytes), L"Скачать  0 МБ");
    Line(dc, 270, 293, 248, 24, g_bold, need ? Foreground() : Positive(), bytes, DT_RIGHT);
    Line(dc, 30, 371, 492, 23, g_small, Foreground(), lite ?
        L"Поиск текстов, ручные метки, произношение и эффекты." :
        need ? L"Фоновое распознавание. Сначала RU, EN и UK, другие языки позже." :
        L"Фоновое распознавание. Пакеты RU, EN и UK уже на диске.", 0);
    if (lite) Line(dc, 30, 397, 484, 22, g_small, Muted(), L"Без распознавания и загрузки моделей.", 0);
    else {
        Line(dc, 30, 393, 285, 20, g_small, Muted(), L"Глубокий анализ — отдельно", 0);
        Line(dc, 30, 412, 285, 20, g_small, Muted(), L"CPU ≈ 637 МБ   ·   CUDA ≈ 2,39 ГБ", 0);
    }
#endif
}

static void Notice(HDC dc) {
    const bool warning = g_page == CONFIRM_CLOSE || (g_page == DONE && (g_job->shortcutWarning || g_job->modelWarning));
    const bool danger = g_page == PROBLEM || g_page == CONFIRM_REMOVE;
    const COLORREF color = danger ? Negative() : warning || g_page == WORKING ? Warning() : Positive();
    Box(dc, Px(26), Px(97), Px(496), Px(178), Px(18), Surface());
    if (g_page == WORKING) {
        COLORREF rail = g_bDarkMode ? RGB(62, 62, 70) : RGB(225, 225, 232);
        BoxOn(dc, Px(123), Px(219), Px(302), Px(5), Px(3), rail, Surface());
        if (g_total) {
            wchar_t amount[96];
            DWORD percent = (DWORD)((ULONGLONG)100 * g_downloaded / g_total);
            swprintf_s(amount, ARRAYSIZE(amount), L"%lu,%lu из %lu,%lu МБ    ·    %lu%%",
                g_downloaded / 1000000, g_downloaded / 100000 % 10,
                g_total / 1000000, g_total / 100000 % 10, percent);
            BoxOn(dc, Px(123), Px(219), Px(302) * percent / 100, Px(5), Px(3), color, rail);
            Line(dc, 40, 230, 468, 25, g_smallBold, Foreground(), amount, DT_CENTER);
        } else BoxOn(dc, Px(123 + abs(210 - g_pulse)), Px(219), Px(92), Px(5), Px(3), color, rail);
        Line(dc, 40, 136, 468, 34, g_heading, Foreground(), PageTitle(), DT_CENTER);
        Line(dc, 40, 175, 468, 23, g_body, Muted(), g_step, DT_CENTER | DT_END_ELLIPSIS);
        return;
    }
    const int cx = Px(CLIENT_W / 2);
    BoxOn(dc, cx - Px(18), Px(113), Px(36), Px(36), Px(18), color, Surface());
    if (warning || danger || g_page == INFO) {
        Line(dc, 256, 112, 36, 36, g_heading, Surface(), g_page == INFO ? L"i" : L"!", DT_CENTER);
    } else {
        HPEN pen = CreatePen(PS_SOLID, Px(3), Surface());
        HGDIOBJ old = SelectObject(dc, pen);
        MoveToEx(dc, cx - Px(8), Px(131), NULL);
        LineTo(dc, cx - Px(2), Px(137));
        LineTo(dc, cx + Px(9), Px(125));
        SelectObject(dc, old);
        DeleteObject(pen);
    }
    Line(dc, 36, 152, 476, 33, g_heading, Foreground(), PageTitle(), DT_CENTER);
    const wchar_t *detail = g_job->error;
    wchar_t text[256];
    if (g_page == CONFIRM_CLOSE) {
        detail = g_action == ACTION_REMOVE
            ? L"Воспроизведение остановится. После закрытия плеера AppYa и его настройки будут удалены."
            : L"Чтобы обновить файлы, нужно закрыть плеер. Воспроизведение остановится. Настройки и скачанные треки сохранятся.";
    } else if (g_page == CONFIRM_REMOVE) {
        detail = L"Восстановим Яндекс Музыку. Настройки AppYa, авторизация и языковые пакеты будут удалены. Скачанные треки останутся.";
    } else if (g_page == INFO) {
        swprintf_s(text, ARRAYSIZE(text), L"Яндекс Музыка %s\nСовместимость с AppYa подтверждена.", g_job->env.appVersion);
        detail = text;
    } else if (g_page == DONE) {
        if (g_action == ACTION_REMOVE) detail = L"Яндекс Музыка восстановлена. Скачанные треки остались на диске.";
        else if (g_job->modelWarning) detail = g_job->skipDownload ?
            L"AppYa Full установлен. Остальные пакеты загрузятся при первом анализе." :
            L"AppYa Full установлен. Часть пакетов не загрузилась. При анализе плеер повторит попытку.";
        else if (g_job->shortcutWarning) detail = L"Файлы проверены. Создать ярлык в меню «Пуск» не удалось. Плеер можно запустить кнопкой ниже.";
        else {
            swprintf_s(text, ARRAYSIZE(text), L"AppYa " APPYA_VERSION_W L"   ·   Яндекс Музыка %s\n%s", g_job->env.appVersion,
                g_total ? L"Пакеты распознавания загружены и проверены." :
                g_job->env.lite ? L"Версия Lite установлена без голосовых моделей." :
                g_action == ACTION_INSTALL ? L"Файлы проверены. Можно запускать плеер." : L"Файлы проверены. Настройки сохранены.");
            detail = text;
        }
    }
    Wrap(dc, 53, 192, 442, 77, detail ? detail : L"Повторите проверку.", Muted());
}

static void PaintInstaller(HWND window, HDC dc) {
    RECT bounds;
    GetClientRect(window, &bounds);
    SetDCBrushColor(dc, Background());
    FillRect(dc, &bounds, GetStockObject(DC_BRUSH));
    Header(dc);
    if (g_page == DASHBOARD) Dashboard(dc);
    else Notice(dc);
}

static void PaintButton(const DRAWITEMSTRUCT *item) {
    const bool primary = item->CtlID == IDC_PRIMARY;
    const bool link = item->CtlID == IDC_REMOVE || item->CtlID == IDC_RECHECK;
    const bool pressed = (item->itemState & ODS_SELECTED) != 0;
    const bool destructive = g_page == CONFIRM_REMOVE || (g_page == CONFIRM_CLOSE && g_action == ACTION_REMOVE);
    COLORREF fill = g_bDarkMode ? RGB(50, 50, 57) : RGB(229, 229, 235);
    COLORREF ink = Foreground();
    bool selected = (item->CtlID == IDC_LITE && g_job->env.lite) || (item->CtlID == IDC_FULL && !g_job->env.lite);
    if (selected) {
        fill = g_bDarkMode ? RGB(66,55,22) : RGB(255,235,161);
        ink = Warning();
    } else if (primary) {
        fill = destructive ? (pressed ? RGB(223, 88, 91) : RGB(251, 130, 131)) :
            (pressed ? RGB(232, 181, 0) : RGB(255, 208, 26));
        ink = RGB(20, 20, 23);
    } else if (link) {
        fill = Background();
        ink = item->CtlID == IDC_REMOVE ? Negative() : Muted();
        if (pressed) ink = Foreground();
    } else if (pressed) fill = g_bDarkMode ? RGB(72, 72, 82) : RGB(211, 211, 222);
    RECT r = item->rcItem;
    HDC dc = item->hDC;
    SetDCBrushColor(dc, Background());
    FillRect(dc, &r, GetStockObject(DC_BRUSH));
    if (!link) Box(dc, 0, 0, r.right, r.bottom, Px(16), fill);
    wchar_t title[128];
    GetWindowTextW(item->hwndItem, title, ARRAYSIZE(title));
    if (selected) BoxOn(dc, Px(18), (r.bottom-Px(9))/2, Px(9), Px(9), Px(5), RGB(255,202,23), fill);
    if (pressed) OffsetRect(&r, 0, Px(1));
    Label(dc, r, link ? g_smallBold : g_bold, ink, title, DT_CENTER);
    if ((item->itemState & (ODS_FOCUS | ODS_NOFOCUSRECT)) == ODS_FOCUS) {
        InflateRect(&r, -Px(5), -Px(5));
        DrawFocusRect(dc, &r);
    }
}

static HFONT Font(int size, int weight) {
    return CreateFontW(-Px(size), 0, 0, 0, weight, FALSE, FALSE, FALSE, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
}

static void ReleaseFonts(void) {
    DeleteObject(g_title);
    DeleteObject(g_body);
    DeleteObject(g_bold);
    DeleteObject(g_small);
    DeleteObject(g_smallBold);
    DeleteObject(g_heading);
}

static void CreateFonts(void) {
    ReleaseFonts();
    g_title = Font(24, FW_BOLD);
    g_heading = Font(21, FW_BOLD);
    g_bold = Font(16, FW_SEMIBOLD);
    g_body = Font(15, FW_NORMAL);
    g_small = Font(14, FW_NORMAL);
    g_smallBold = Font(14, FW_SEMIBOLD);
}

static void Button(HWND window, int id, const wchar_t *label, int x, int y, int w, int h) {
    HWND button = GetDlgItem(window, id);
    if (!label) {
        ShowWindow(button, SW_HIDE);
        return;
    }
    SetWindowTextW(button, label);
    MoveWindow(button, Px(x), Px(y), Px(w), Px(h), FALSE);
    ShowWindow(button, SW_SHOWNA);
}

static void Layout(HWND window) {
    const wchar_t *primary = NULL, *secondary = NULL;
    bool remove = false, check = false, cancel = false;
    g_primary = g_secondary = ACTION_CHECK;
    if (g_page == DASHBOARD) {
        remove = g_job->env.isPatched || g_job->env.modVersion[0];
        check = true;
        switch (g_job->status) {
            case INSTALLED:
            case NEWER_INSTALLED:
                primary = L"Запустить Яндекс Музыку";
                g_primary = ACTION_LAUNCH;
                if (g_job->status == INSTALLED) {
                    secondary = L"Переустановить";
                    g_secondary = ACTION_REINSTALL;
                }
                break;
            case DIFFERENT_BUILD:
                primary = ChangingEdition()
                    ? (g_job->env.lite ? L"Перейти на Lite" : L"Перейти на Full") : L"Обновить AppYa";
                g_primary = ACTION_UPDATE;
                secondary = L"Запустить плеер";
                g_secondary = ACTION_LAUNCH;
                break;
            case NEEDS_REPAIR: case CLIENT_UPDATED:
                primary = L"Восстановить AppYa";
                g_primary = ACTION_REPAIR;
                break;
            default:
                primary = L"Установить AppYa";
                g_primary = ACTION_INSTALL;
        }
    } else if (g_page == CONFIRM_REMOVE || g_page == CONFIRM_CLOSE) {
        primary = g_page == CONFIRM_REMOVE ? L"Удалить AppYa" : L"Закрыть и продолжить";
        secondary = L"Отмена";
        cancel = true;
    } else if (g_page == DONE) {
        if (g_action == ACTION_REMOVE) primary = L"Готово";
        else {
            primary = L"Запустить Яндекс Музыку";
            secondary = L"Готово";
        }
    } else if (g_page == PROBLEM) {
        if (g_action == ACTION_INFO) primary = L"Закрыть";
        else { primary = L"Проверить снова"; secondary = L"Закрыть"; }
    } else if (g_page == INFO) primary = L"Готово";
    bool dashboard = g_page == DASHBOARD;
#ifndef APPYA_LITE
    const bool lite = g_job->env.lite;
    Button(window, IDC_LITE, dashboard ? L"Lite" : NULL, 26, 321, 243, 43);
    Button(window, IDC_FULL, dashboard ? L"Full" : NULL, 279, 321, 243, 43);
    Button(window, IDC_MODELS, dashboard && !lite && g_job->modelBytes ?
        (g_job->downloadModels ? L"Отложить загрузку" : L"Скачать при установке") : NULL, 320, 395, 202, 36);
    Button(window, IDC_SKIP, g_page == WORKING && g_total && !g_job->skipDownload ?
        L"Загрузить позже" : NULL, 159, 281, 230, 44);
#endif
    int top = dashboard ? CLIENT_H - 103 : 296;
    Button(window, IDC_PRIMARY, primary, 26, top, secondary ? 282 : 496, 52);
    Button(window, IDC_SECONDARY, secondary, 320, top, 202, 52);
    Button(window, IDC_RECHECK, check ? L"Проверить снова" : NULL, remove ? 47 : 174, top + 56, 200, 38);
    Button(window, IDC_REMOVE, remove ? L"Удалить AppYa" : NULL, 321, top + 56, 200, 38);
    SetWindowTextW(window, g_page == DASHBOARD ? L"AppYa Desktop" : PageTitle());
    if (primary) SetFocus(GetDlgItem(window, cancel ? IDC_SECONDARY : IDC_PRIMARY));
    RedrawWindow(window, NULL, NULL, RDW_INVALIDATE | RDW_ALLCHILDREN);
}

static DWORD WINAPI Work(void *param) {
    InstallerJob *job = param;
    RunInstallerJob(job);
    PostMessageW(job->owner, WM_APP_RESULT, 0, 0);
    return 0;
}

static void Start(HWND window, InstallerAction action, bool confirmed) {
    if (g_worker) return;
    g_total = g_downloaded = 0;
    InterlockedExchange(&g_job->skipDownload, 0);
    g_job->confirmedClose = confirmed;
    g_job->action = g_action = action;
    g_job->owner = window;
    g_page = WORKING;
    g_step = L"Подготовка";
    g_pulse = 0;
    Layout(window);
    SetTimer(window, 1, 30, NULL);
    g_worker = CreateThread(NULL, 0, Work, g_job, 0, NULL);
    if (!g_worker) {
        KillTimer(window, 1);
        g_job->error = L"Не удалось начать операцию. Перезапустите установщик.";
        g_result = 1;
        g_page = PROBLEM;
        Layout(window);
    }
}

static void Back(HWND window) {
    if (!g_scanned) {
        Start(window, ACTION_CHECK, false);
        return;
    }
    g_page = DASHBOARD;
    Layout(window);
}

static void Finished(HWND window) {
    KillTimer(window, 1);
    WaitForSingleObject(g_worker, INFINITE);
    CloseHandle(g_worker);
    g_worker = NULL;
    if (g_exiting) {
        DestroyWindow(window);
        return;
    }
    if (g_job->needsClose) {
        g_scanned = true;
        g_page = CONFIRM_CLOSE;
    } else if (!g_job->success) {
        g_page = PROBLEM;
        g_result = 1;
    } else if (g_action == ACTION_LAUNCH) {
        g_result = 0;
        DestroyWindow(window);
        return;
    } else {
        g_result = 0;
        g_scanned = true;
        g_page = g_action == ACTION_CHECK ? DASHBOARD : g_action == ACTION_INFO ? INFO : DONE;
    }
    g_lastChecked = GetTickCount();
    SYSTEMTIME now;
    GetLocalTime(&now);
    swprintf_s(g_checkedTime, ARRAYSIZE(g_checkedTime), L"%02u:%02u:%02u", now.wHour, now.wMinute, now.wSecond);
    Layout(window);
}

static void Command(HWND window, int id) {
    if (g_page == WORKING && g_total && (id == IDC_SKIP || id == IDCANCEL || (id == IDOK && GetFocus() == GetDlgItem(window, IDC_SKIP)))) {
        InterlockedExchange(&g_job->skipDownload, 1);
        g_step = L"Откладываю загрузку";
        Layout(window);
        return;
    }
    if (id == IDCANCEL) {
        if (g_page == CONFIRM_REMOVE || g_page == CONFIRM_CLOSE) Back(window);
        else SendMessageW(window, WM_CLOSE, 0, 0);
        return;
    }
    if (g_page == WORKING) return;
    if (id == IDOK) id = GetDlgCtrlID(GetFocus());
    if (id < IDC_PRIMARY || id > IDC_SKIP ||
        !(GetWindowLongW(GetDlgItem(window, id), GWL_STYLE) & WS_VISIBLE)) return;
    bool primary = id == IDC_PRIMARY;
    switch (g_page) {
        case DASHBOARD:
            if (id == IDC_LITE || id == IDC_FULL) {
                if (g_job->env.lite != (id == IDC_LITE)) {
                    g_job->editionChosen = true;
                    g_job->env.lite = id == IDC_LITE;
                    Start(window, ACTION_CHECK, false);
                }
            } else if (id == IDC_MODELS) {
                g_job->downloadModels = !g_job->downloadModels;
                Layout(window);
            } else if (id == IDC_REMOVE) {
                g_action = ACTION_REMOVE;
                g_page = CONFIRM_REMOVE;
                Layout(window);
            } else Start(window, primary ? g_primary : id == IDC_SECONDARY ? g_secondary : ACTION_CHECK, false);
            break;
        case CONFIRM_REMOVE:
        case CONFIRM_CLOSE:
            if (primary) Start(window, g_action, g_page == CONFIRM_CLOSE);
            else Back(window);
            break;
        case DONE:
            if (primary && g_action != ACTION_REMOVE) Start(window, ACTION_LAUNCH, false);
            else Back(window);
            break;
        case PROBLEM:
            if (primary && g_action != ACTION_INFO) Start(window, ACTION_CHECK, false);
            else DestroyWindow(window);
            break;
        case INFO:
            DestroyWindow(window);
            break;
        default: break;
    }
}

static LRESULT CALLBACK InstallerWndProc(HWND window, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_CREATE:
            for (int id = IDC_PRIMARY; id <= IDC_SKIP; ++id) {
                if (!CreateWindowW(L"BUTTON", L"", WS_TABSTOP | WS_CHILD | BS_OWNERDRAW,
                    0, 0, 0, 0, window, (HMENU)(INT_PTR)id, GetModuleHandleW(NULL), NULL)) return -1;
            }
            CreateFonts();
            g_action = g_job->action;
            if (g_job->error) {
                g_page = PROBLEM;
                g_result = 1;
                Layout(window);
            } else if (g_action == ACTION_REMOVE) {
                g_page = CONFIRM_REMOVE;
                Layout(window);
            } else Start(window, g_action, false);
            return 0;
        case WM_ACTIVATE:
            if (LOWORD(wParam) != WA_INACTIVE && g_page == DASHBOARD && g_scanned &&
                GetTickCount() - g_lastChecked > 10000) Start(window, ACTION_CHECK, false);
            break;
        case WM_APP_STEP:
            if (g_page == WORKING) {
                g_step = (const wchar_t *)lParam;
                InvalidateRect(window, NULL, FALSE);
            }
            return 0;
        case WM_APP_DOWNLOAD:
            if (g_page == WORKING && !g_job->skipDownload) {
                bool first = !g_total;
                g_total = (DWORD)lParam;
                g_downloaded = min(g_total, (DWORD)wParam);
                if (first) Layout(window);
                InvalidateRect(window, NULL, FALSE);
            }
            return 0;
        case WM_APP_RESULT:
            if (g_worker) Finished(window);
            return 0;
        case WM_TIMER: {
            if (g_total) return 0;
            g_pulse = (g_pulse + 10) % 420;
            RECT rail = {Px(122), Px(217), Px(428), Px(227)};
            InvalidateRect(window, &rail, FALSE);
            return 0;
        }
        case WM_DPICHANGED: {
            g_dpi = HIWORD(wParam);
            RECT *r = (RECT *)lParam;
            SetWindowPos(window, NULL, r->left, r->top, r->right - r->left, r->bottom - r->top,
                SWP_NOACTIVATE | SWP_NOZORDER);
            CreateFonts();
            Layout(window);
            return 0;
        }
        case WM_SETTINGCHANGE:
            g_bDarkMode = IsSystemDarkMode();
            ApplyWindowTheme(window);
            RedrawWindow(window, NULL, NULL, RDW_INVALIDATE | RDW_ALLCHILDREN);
            return 0;
        case WM_ERASEBKGND: return TRUE;
        case WM_PRINTCLIENT: PaintInstaller(window, (HDC)wParam); return 0;
        case WM_PAINT: {
            PAINTSTRUCT ps;
            HDC dc = BeginPaint(window, &ps);
            RECT client;
            GetClientRect(window, &client);
            HDC buffer = CreateCompatibleDC(dc);
            HBITMAP bitmap = CreateCompatibleBitmap(dc, client.right, client.bottom);
            if (buffer && bitmap) {
                HGDIOBJ old = SelectObject(buffer, bitmap);
                PaintInstaller(window, buffer);
                BitBlt(dc, 0, 0, client.right, client.bottom, buffer, 0, 0, SRCCOPY);
                SelectObject(buffer, old);
            } else PaintInstaller(window, dc);
            DeleteObject(bitmap);
            DeleteDC(buffer);
            EndPaint(window, &ps);
            return 0;
        }
        case WM_DRAWITEM:
            PaintButton((const DRAWITEMSTRUCT *)lParam);
            return TRUE;
        case WM_COMMAND:
            Command(window, LOWORD(wParam));
            return 0;
        case WM_CLOSE:
            if (g_worker) {
                if (g_total) Command(window, IDC_SKIP);
                if (g_action == ACTION_CHECK) {
                    g_exiting = true;
                    ShowWindow(window, SW_HIDE);
                }
                return 0;
            }
            DestroyWindow(window);
            return 0;
        case WM_DESTROY:
            ReleaseFonts();
            PostQuitMessage(0);
            return 0;
    }
    return DefWindowProcW(window, msg, wParam, lParam);
}

int ShowInstaller(HINSTANCE instance, InstallerJob *job, int show) {
    g_job = job;
#ifndef APPYA_LITE
    if (job->action == ACTION_CHECK) job->downloadModels = true;
#endif
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    InitCommonControls();
    g_bDarkMode = IsSystemDarkMode();
    g_dpi = GetDpiForSystem();
    WNDCLASSEXW wc = { sizeof(wc) };
    wc.lpfnWndProc = InstallerWndProc;
    wc.hInstance = instance;
    wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
    wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(IDI_APP_ICON));
    wc.hIconSm = (HICON)LoadImageW(instance, MAKEINTRESOURCEW(IDI_APP_ICON), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR);
    wc.lpszClassName = L"AppYaInstallerWindowClass";
    if (!RegisterClassExW(&wc)) return 1;
    RECT rc = {0, 0, Px(CLIENT_W), Px(CLIENT_H)};
    DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
    AdjustWindowRectExForDpi(&rc, style, FALSE, 0, g_dpi);
    int width = rc.right - rc.left, height = rc.bottom - rc.top;
    RECT work;
    SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
    int x = work.left + max(0, (work.right - work.left - width) / 2);
    int y = work.top + max(0, (work.bottom - work.top - height) / 2);
    HWND window = CreateWindowExW(0, wc.lpszClassName, L"AppYa Desktop", style, x, y, width, height,
        NULL, NULL, instance, NULL);
    if (!window) return 1;
    ApplyWindowTheme(window);
    ShowWindow(window, show);
    UpdateWindow(window);
    MSG message;
    while (GetMessageW(&message, NULL, 0, 0) > 0) {
        if (!IsDialogMessageW(window, &message)) {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
    return g_result;
}
