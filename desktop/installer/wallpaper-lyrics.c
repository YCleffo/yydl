#define COBJMACROS
#include <windows.h>
#include <windowsx.h>
#include <oleacc.h>
#include <stdbool.h>
#include <stdlib.h>

#pragma comment(lib, "oleacc.lib")
#pragma comment(lib, "oleaut32.lib")
#pragma comment(lib, "uuid.lib")

HWND ReadWallpaperWindow(HANDLE input);
HWND WallpaperIconHost(HWND live);

// Only the lyrics rectangle gets an input surface. No global mouse hook,
// foreground activation or interception of other windows' input.
typedef struct {
    RECT bounds;
    DWORD revision;
} Layout;

typedef struct {
    DWORD revision;
    LONG wheel, y;
} Action;

typedef struct {
    HWND window, list;
    HANDLE output;
    Layout layout;
    bool over;
    POINT down;
    bool pressed;
} Lyrics;

static bool ApplyRegion(Lyrics *view) {
    RECT area = view->layout.bounds;
    HRGN region = CreateRectRgn(0, 0, area.right - area.left, area.bottom - area.top);
    if (!region) return false;
    bool valid = false;
    IAccessible *icons = NULL;
    // Use the desktop list's own accessibility coordinates. Never read
    // labels, paths, messages or pixels from its items.
    if (!IsWindow(view->list)) goto done;
    if (GetWindowLongW(view->list, GWL_STYLE) & WS_VISIBLE) {
        if (FAILED(AccessibleObjectFromWindow(view->list, (DWORD)OBJID_CLIENT, &IID_IAccessible, (void **)&icons)) ||
            !icons) goto done;
        long count;
        if (IAccessible_get_accChildCount(icons, &count) != S_OK || count < 0 || count > 2048) goto done;
        for (long i = 1; i <= count; i++) {
            VARIANT item = {0};
            item.vt = VT_I4;
            item.lVal = i;
            long left, top, w, h;
            if (IAccessible_accLocation(icons, &left, &top, &w, &h, item) != S_OK || w <= 0 || h <= 0) goto done;
            RECT icon = { left, top, left + w, top + h }, intersection;
            InflateRect(&icon, 3, 3);
            if (!IntersectRect(&intersection, &icon, &area)) continue;
            OffsetRect(&intersection, -area.left, -area.top);
            HRGN hole = CreateRectRgnIndirect(&intersection);
            if (!hole) goto done;
            int result = CombineRgn(region, region, hole, RGN_DIFF);
            DeleteObject(hole);
            if (result == ERROR) goto done;
        }
    }
    valid = SetWindowRgn(view->window, region, FALSE) != 0;
done:
    if (icons) IAccessible_Release(icons);
    if (!valid) DeleteObject(region);
    return valid;
}

static LRESULT CALLBACK LyricsProc(HWND window, UINT msg, WPARAM wp, LPARAM lp) {
    Lyrics *view = (Lyrics *)GetWindowLongPtrW(window, GWLP_USERDATA);
    if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
    if (msg == WM_DESTROY) PostQuitMessage(0);
    if (!view) return DefWindowProcW(window, msg, wp, lp);
    if (msg == WM_MOUSEMOVE && !view->over) {
        TRACKMOUSEEVENT watch = { sizeof(watch), TME_LEAVE, window };
        view->over = TrackMouseEvent(&watch) != FALSE;
        // Rebuild holes on entry in case icons moved while the cursor was away.
        if (!ApplyRegion(view)) DestroyWindow(window);
        return 0;
    }
    if (msg == WM_MOUSELEAVE) {
        view->over = view->pressed = false;
        return 0;
    }
    if (msg == WM_LBUTTONDOWN) {
        view->pressed = true;
        view->down.x = GET_X_LPARAM(lp);
        view->down.y = GET_Y_LPARAM(lp);
        return 0;
    }
    if (msg == WM_MOUSEWHEEL || msg == WM_LBUTTONUP) {
        POINT point = { GET_X_LPARAM(lp), GET_Y_LPARAM(lp) };
        LONG delta = 0;
        if (msg == WM_MOUSEWHEEL) {
            delta = GET_WHEEL_DELTA_WPARAM(wp);
            if (!delta || !ScreenToClient(window, &point)) return 0;
        } else if (!view->pressed ||
            abs(view->down.x - point.x) > GetSystemMetrics(SM_CXDRAG) ||
            abs(view->down.y - point.y) > GetSystemMetrics(SM_CYDRAG)) {
            view->pressed = false;
            return 0;
        }
        view->pressed = false;
        HRGN region = CreateRectRgn(0, 0, 0, 0);
        if (!region) return 0;
        bool inside = GetWindowRgn(window, region) != ERROR && PtInRegion(region, point.x, point.y);
        DeleteObject(region);
        if (!inside) return 0;
        Action action = { view->layout.revision, delta, point.y };
        DWORD written;
        if (!WriteFile(view->output, &action, sizeof(action), &written, NULL) || written != sizeof(action))
            DestroyWindow(window);
        return 0;
    }
    return DefWindowProcW(window, msg, wp, lp);
}

static bool PositionLyrics(Lyrics *view, HWND host, Layout layout) {
    RECT area = layout.bounds, bounds;
    if (!GetWindowRect(host, &bounds) || area.left < bounds.left || area.top < bounds.top ||
        area.right > bounds.right || area.bottom > bounds.bottom || area.right <= area.left || area.bottom <= area.top)
        return false;
    int w = area.right - area.left, h = area.bottom - area.top;
    HMONITOR screen = MonitorFromRect(&area, MONITOR_DEFAULTTONULL);
    MONITORINFO monitor = { .cbSize = sizeof(monitor) };
    if (!screen || !GetMonitorInfoW(screen, &monitor) ||
        w > monitor.rcMonitor.right - monitor.rcMonitor.left ||
        h > (monitor.rcMonitor.bottom - monitor.rcMonitor.top) / 2) return false;
    MapWindowPoints(NULL, host, (POINT *)&area, 2);
    view->layout = layout;
    view->pressed = false;
    if (!ApplyRegion(view)) return false;
    return SetWindowPos(view->window, HWND_TOP, area.left, area.top, w, h,
        SWP_NOACTIVATE | SWP_SHOWWINDOW) != FALSE;
}

int RunWallpaperLyrics(void) {
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
    if (GetFileType(output) != FILE_TYPE_PIPE) return 1;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    HWND live = ReadWallpaperWindow(input);
    if (!live) return 1;
    HWND host = WallpaperIconHost(live);
    HWND icons = host ? FindWindowExW(host, NULL, L"SHELLDLL_DefView", NULL) : NULL;
    HWND list = icons ? FindWindowExW(icons, NULL, L"SysListView32", NULL) : NULL;
    if (!list) return 2;
    WNDCLASSW cls = {
        .lpfnWndProc = LyricsProc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"AppYaLyrics",
        .hbrBackground = (HBRUSH)GetStockObject(BLACK_BRUSH), .hCursor = LoadCursorW(NULL, IDC_HAND)
    };
    if (!RegisterClassW(&cls) || FAILED(CoInitializeEx(NULL, COINIT_APARTMENTTHREADED))) return 3;
    int result = 4;
    Lyrics view = { .list = list, .output = output };
    view.window = CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED, cls.lpszClassName,
        L"AppYa Lyrics", WS_CHILD, 0, 0, 0, 0, host, NULL, cls.hInstance, NULL);
    if (!view.window || !SetLayeredWindowAttributes(view.window, 0, 1, LWA_ALPHA)) goto done;
    SetWindowLongPtrW(view.window, GWLP_USERDATA, (LONG_PTR)&view);
    result = 0;
    while (IsWindow(live) && IsWindow(view.window)) {
        MSG msg;
        while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) goto done;
            DispatchMessageW(&msg);
        }
        DWORD available = 0;
        if (!PeekNamedPipe(input, NULL, 0, NULL, &available, NULL)) break;
        if (available < sizeof(Layout)) {
            MsgWaitForMultipleObjects(0, NULL, FALSE, 100, QS_ALLINPUT);
            continue;
        }
        Layout layout;
        DWORD count;
        if (!ReadFile(input, &layout, sizeof(layout), &count, NULL) || count != sizeof(layout) ||
            !PositionLyrics(&view, host, layout)) {
            result = 5;
            break;
        }
    }
done:
    if (view.window && IsWindow(view.window)) DestroyWindow(view.window);
    CoUninitialize();
    return result;
}
