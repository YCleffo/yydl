#include <windows.h>
#include <dwmapi.h>
#include <powrprof.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

#pragma comment(lib, "PowrProf.lib")
#pragma comment(lib, "Uuid.lib")

// The offscreen renderer sends BGRA pixels over its private stdin pipe.
typedef struct {
    uint32_t width, height;
    uint32_t x, y, dirtyWidth, dirtyHeight;
    int32_t monitorX, monitorY;
} Frame;

typedef struct {
    HWND window;
    HDC dc;
    HBITMAP bitmap;
    HGDIOBJ previous;
    BYTE *pixels;
    SIZE size, display;
} Wallpaper;

static BOOL CALLBACK FindIconHost(HWND window, LPARAM result) {
    if (!FindWindowExW(window, NULL, L"SHELLDLL_DefView", NULL)) return TRUE;
    *(HWND *)result = window;
    return FALSE;
}

static HWND DesktopLayer(HWND *above) {
    HWND progman = FindWindowW(L"Progman", NULL);
    if (!progman) return NULL;

    // Windows 11 uses a layered icon view on the same parent as the wallpaper.
    HWND icons = FindWindowExW(progman, NULL, L"SHELLDLL_DefView", NULL);
    if (icons && (GetWindowLongPtrW(icons, GWL_EXSTYLE) & WS_EX_LAYERED)) {
        if (!FindWindowExW(progman, NULL, L"WorkerW", NULL)) {
            SendMessageTimeoutW(progman, 0x052C, 0xD, 1, SMTO_ABORTIFHUNG, 1000, NULL);
        }
        *above = icons;
        return progman;
    }

    // Older Explorer versions use a separate WorkerW behind the icon host.
    SendMessageTimeoutW(progman, 0x052C, 0, 0, SMTO_ABORTIFHUNG, 1000, NULL);
    HWND host = NULL;
    EnumWindows(FindIconHost, (LPARAM)&host);
    if (!host) return NULL;
    *above = HWND_BOTTOM;
    return FindWindowExW(NULL, host, L"WorkerW", NULL);
}

HWND ReadWallpaperWindow(HANDLE input) {
    if (GetFileType(input) != FILE_TYPE_PIPE) return NULL;
    DWORD pid, count, owner;
    HWND window;
    if (!ReadFile(input, &pid, sizeof(pid), &count, NULL) || count != sizeof(pid) ||
        !ReadFile(input, &window, sizeof(window), &count, NULL) || count != sizeof(window) ||
        !GetWindowThreadProcessId(window, &owner) || owner != pid) return NULL;
    wchar_t title[64];
    if (!GetWindowTextW(window, title, ARRAYSIZE(title)) || wcscmp(title, L"AppYa Wallpaper")) return NULL;
    return window;
}

// On a raised desktop the icons and the live surface have the same parent.
// Older Windows versions put the surface in a separate WorkerW below it.
HWND WallpaperIconHost(HWND live) {
    HWND host = GetParent(live);
    if (host && FindWindowExW(host, NULL, L"SHELLDLL_DefView", NULL)) return host;
    if (host) {
        wchar_t cls[32];
        if (!GetClassNameW(host, cls, ARRAYSIZE(cls)) || wcscmp(cls, L"WorkerW")) return NULL;
    }
    host = NULL;
    EnumWindows(FindIconHost, (LPARAM)&host);
    return host;
}

// Attach the hidden Electron window once. Chromium then presents directly to DWM.
int AttachWallpaper(void) {
    HWND window = ReadWallpaperWindow(GetStdHandle(STD_INPUT_HANDLE));
    if (!window || IsWindowVisible(window)) return 1;

    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    HWND above;
    HWND parent = DesktopLayer(&above);
    if (!parent) return 2;
    MONITORINFO monitor = { .cbSize = sizeof(monitor) };
    if (!GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &monitor)) return 2;
    RECT bounds = monitor.rcMonitor;
    MapWindowPoints(NULL, parent, (POINT *)&bounds, 2);
    LONG style = GetWindowLongW(window, GWL_STYLE);
    LONG extra = GetWindowLongW(window, GWL_EXSTYLE);
    SetWindowLongW(window, GWL_STYLE, (style & ~WS_POPUP) | WS_CHILD | WS_CLIPSIBLINGS);
    SetWindowLongW(window, GWL_EXSTYLE, (extra & ~WS_EX_APPWINDOW) | WS_EX_NOACTIVATE |
        WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT);
    // A formerly top-level window can have a null previous parent on success.
    SetParent(window, parent);
    if (GetParent(window) != parent) return 3;
    if (!SetWindowPos(window, above, bounds.left, bounds.top,
        bounds.right - bounds.left, bounds.bottom - bounds.top, SWP_NOACTIVATE | SWP_FRAMECHANGED)) return 4;
    return 0;
}

static LRESULT CALLBACK WallpaperProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
    if (message == WM_NCHITTEST) return HTTRANSPARENT;
    if (message == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
    if (message == WM_PAINT) {
        PAINTSTRUCT ps;
        HDC dc = BeginPaint(window, &ps);
        Wallpaper *wall = (Wallpaper *)GetWindowLongPtrW(window, GWLP_USERDATA);
        if (wall && (wall->size.cx != wall->display.cx || wall->size.cy != wall->display.cy)) {
            // capturePage can report a raster in DIP on a scaled display.
            SetStretchBltMode(dc, HALFTONE);
            SetBrushOrgEx(dc, 0, 0, NULL);
            StretchBlt(dc, 0, 0, wall->display.cx, wall->display.cy,
                wall->dc, 0, 0, wall->size.cx, wall->size.cy, SRCCOPY);
        } else if (wall) {
            RECT r = ps.rcPaint;
            BitBlt(dc, r.left, r.top, r.right - r.left, r.bottom - r.top,
                wall->dc, r.left, r.top, SRCCOPY);
        }
        EndPaint(window, &ps);
        return 0;
    }
    if (message == WM_DESTROY) PostQuitMessage(0);
    return DefWindowProcW(window, message, wParam, lParam);
}

static void ReleaseSurface(Wallpaper *wall) {
    if (wall->window) DestroyWindow(wall->window);
    if (wall->previous) SelectObject(wall->dc, wall->previous);
    if (wall->bitmap) DeleteObject(wall->bitmap);
    if (wall->dc) DeleteDC(wall->dc);
    *wall = (Wallpaper){0};
}

static bool CreateSurface(Wallpaper *wall, const Frame *frame, HWND live) {
    // The still is an opaque sibling immediately below this monitor's live
    // surface. It never replaces the OS wallpaper or captures desktop pixels.
    HWND above = live;
    HWND parent = live ? GetParent(live) : DesktopLayer(&above);
    if (!parent) return false;

    RECT bounds;
    if (live) {
        if (!GetWindowRect(live, &bounds)) return false;
    } else {
        POINT origin = {frame->monitorX, frame->monitorY};
        MONITORINFO monitor = { .cbSize = sizeof(monitor) };
        if (!GetMonitorInfoW(MonitorFromPoint(origin, MONITOR_DEFAULTTOPRIMARY), &monitor)) return false;
        bounds = monitor.rcMonitor;
    }
    MapWindowPoints(NULL, parent, (POINT *)&bounds, 2);
    wall->display = (SIZE){bounds.right - bounds.left, bounds.bottom - bounds.top};
    if (!live && (frame->width != (uint32_t)wall->display.cx || frame->height != (uint32_t)wall->display.cy)) return false;
    wall->size = (SIZE){(LONG)frame->width, (LONG)frame->height};

    wall->window = CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT | WS_EX_LAYERED,
        L"AppYaWallpaper", L"AppYa Wallpaper", WS_CHILD,
        bounds.left, bounds.top, wall->display.cx, wall->display.cy, parent, NULL, GetModuleHandleW(NULL), NULL);
    if (!wall->window || !SetWindowPos(wall->window, above, 0, 0, 0, 0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)) return false;

    BITMAPINFO info = {0};
    info.bmiHeader.biSize = sizeof(info.bmiHeader);
    info.bmiHeader.biWidth = wall->size.cx;
    info.bmiHeader.biHeight = -wall->size.cy;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    wall->dc = CreateCompatibleDC(NULL);
    if (!wall->dc) return false;
    wall->bitmap = CreateDIBSection(wall->dc, &info, DIB_RGB_COLORS, (void **)&wall->pixels, NULL, 0);
    if (!wall->bitmap) return false;
    wall->previous = SelectObject(wall->dc, wall->bitmap);
    if (!wall->previous) return false;
    // Explorer composites the child via WM_PAINT on the raised desktop.
    SetWindowLongPtrW(wall->window, GWLP_USERDATA, (LONG_PTR)wall);
    return SetLayeredWindowAttributes(wall->window, 0, 255, LWA_ALPHA) != FALSE;
}

static bool ReadBytes(HANDLE pipe, void *dst, DWORD bytes) {
    BYTE *out = dst;
    while (bytes > 0) {
        DWORD read = 0;
        if (!ReadFile(pipe, out, bytes, &read, NULL) || !read) return false;
        bytes -= read;
        out += read;
    }
    return true;
}

// A maximized window covers the desktop work area. The taskbar may still be visible.
static BOOL CALLBACK CheckCoverage(HWND window, LPARAM data) {
    const RECT *area = (const RECT *)data;
    if (!IsWindowVisible(window) || IsIconic(window) || window == GetShellWindow()) return TRUE;
    LONG extra = GetWindowLongW(window, GWL_EXSTYLE);
    if (extra & (WS_EX_TRANSPARENT | WS_EX_LAYERED)) return TRUE;
    RECT bounds;
    if (!GetWindowRect(window, &bounds) || bounds.left > area->left || bounds.top > area->top ||
        bounds.right < area->right || bounds.bottom < area->bottom) return TRUE;

    wchar_t name[64];
    if (GetClassNameW(window, name, ARRAYSIZE(name)) &&
        (!wcscmp(name, L"WorkerW") || !wcscmp(name, L"Progman") || !wcscmp(name, L"Shell_TrayWnd"))) return TRUE;
    DWORD cloaked = 0;
    if (SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked) return TRUE;
    if (SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &bounds, sizeof(bounds))) &&
        (bounds.left > area->left || bounds.top > area->top ||
         bounds.right < area->right || bounds.bottom < area->bottom)) return TRUE;
    return FALSE;
}

// Powering the panel off and back on can leave the display list unchanged.
// Keep the power notifications separate from the 0/1 coverage replies. The
// first callback describes the current state, not a wake event.
typedef struct {
    HANDLE output;
    volatile LONG off;
} DisplayState;

static ULONG CALLBACK DisplayPowerChanged(PVOID context, ULONG type, PVOID setting) {
    const POWERBROADCAST_SETTING *change = setting;
    if (type != PBT_POWERSETTINGCHANGE || !change || change->DataLength != sizeof(DWORD) ||
        !IsEqualGUID(&change->PowerSetting, &GUID_SESSION_DISPLAY_STATUS)) return ERROR_SUCCESS;
    DisplayState *state = context;
    DWORD value, written;
    CopyMemory(&value, change->Data, sizeof(value));
    if (value > PowerMonitorDim) return ERROR_SUCCESS;
    LONG off = value == PowerMonitorOff;
    if (InterlockedExchange(&state->off, off) != off) {
        const BYTE message = off ? 3 : 2;
        WriteFile(state->output, &message, 1, &written, NULL);
    }
    return ERROR_SUCCESS;
}

// Only coverage bits and display transitions leave this process.
int WatchWallpaperVisibility(void) {
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
    if (GetFileType(input) != FILE_TYPE_PIPE || GetFileType(output) != FILE_TYPE_PIPE) return 1;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    DisplayState state = { .output = output };
    DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS callback = { DisplayPowerChanged, &state };
    HPOWERNOTIFY registration = NULL;
    DWORD status = PowerSettingRegisterNotification(&GUID_SESSION_DISPLAY_STATUS,
        DEVICE_NOTIFY_CALLBACK, &callback, &registration);
    POINT point;
    while (ReadBytes(input, &point, sizeof(point))) {
        MONITORINFO monitor = { .cbSize = sizeof(monitor) };
        HMONITOR display = MonitorFromPoint(point, MONITOR_DEFAULTTONULL);
        BYTE covered = display && GetMonitorInfoW(display, &monitor) &&
            !EnumWindows(CheckCoverage, (LPARAM)&monitor.rcWork);
        DWORD written;
        if (!WriteFile(output, &covered, 1, &written, NULL) || written != 1) break;
    }
    if (status == ERROR_SUCCESS) PowerSettingUnregisterNotification(registration);
    return 0;
}

static bool DrawFrame(Wallpaper *wall, HANDLE input, const Frame *frame, HWND live) {
    if (!frame->width || !frame->height || frame->width > 16384 || frame->height > 16384 ||
        !frame->dirtyWidth || !frame->dirtyHeight ||
        frame->x >= frame->width || frame->y >= frame->height ||
        frame->dirtyWidth > frame->width - frame->x || frame->dirtyHeight > frame->height - frame->y)
        return false;
    if (!wall->window) {
        if (frame->width != frame->dirtyWidth || frame->height != frame->dirtyHeight) return false;
        if (!CreateSurface(wall, frame, live)) {
            fprintf(stderr, "Desktop surface %ld x %ld, frame %u x %u, error %lu\n",
                wall->size.cx, wall->size.cy, frame->width, frame->height, GetLastError());
            return false;
        }
    }
    if (frame->width != (uint32_t)wall->size.cx || frame->height != (uint32_t)wall->size.cy) return false;

    BYTE *dst = wall->pixels + 4 * (frame->y * frame->width + frame->x);
    const DWORD stride = frame->width * 4;
    if (frame->width == frame->dirtyWidth) {
        if (!ReadBytes(input, dst, stride * frame->dirtyHeight)) return false;
    } else {
        for (uint32_t i = 0; i < frame->dirtyHeight; ++i) {
            if (!ReadBytes(input, dst + i * stride, frame->dirtyWidth * 4)) return false;
        }
    }
    RECT dirty = {frame->x, frame->y, frame->x + frame->dirtyWidth, frame->y + frame->dirtyHeight};
    if (!(GetWindowLongW(wall->window, GWL_STYLE) & WS_VISIBLE)) {
        UINT flags = SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE;
        if (!SetWindowPos(wall->window, live, 0, 0, 0, 0, flags | (live ? 0 : SWP_NOZORDER))) return false;
    }
    InvalidateRect(wall->window, live ? NULL : &dirty, FALSE);
    UpdateWindow(wall->window);
    return true;
}

int RunWallpaper(BOOL still) {
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
    if (GetFileType(input) != FILE_TYPE_PIPE || GetFileType(output) != FILE_TYPE_PIPE) return 1;

    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    HWND live = still ? ReadWallpaperWindow(input) : NULL;
    if (still && (!live || !(GetWindowLongW(live, GWL_STYLE) & WS_CHILD))) return 1;
    WNDCLASSW cls = {
        .lpfnWndProc = WallpaperProc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"AppYaWallpaper"
    };
    if (!RegisterClassW(&cls)) return 1;
    Wallpaper wall = {0};
    int result = 0;
    for (;;) {
        MSG msg;
        while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) goto done;
            DispatchMessageW(&msg);
        }
        DWORD available = 0;
        if (!PeekNamedPipe(input, NULL, 0, NULL, &available, NULL)) break;
        if (!available && wall.window) {
            // Stills arrive on occlusion rather than at video frame rates.
            MsgWaitForMultipleObjects(0, NULL, FALSE, still ? 150 : 12, QS_ALLINPUT);
            continue;
        }
        Frame frame;
        if (!ReadBytes(input, &frame, sizeof(frame)) || !DrawFrame(&wall, input, &frame, live)) {
            result = 2;
            break;
        }
        DWORD written;
        if (!WriteFile(output, "1", 1, &written, NULL)) break;
    }
done:
    ReleaseSurface(&wall);
    return result;
}

int RunWallpaperLyrics(void);

int WallpaperCommand(const wchar_t *action) {
    if (!wcscmp(action, L"/wallpaper")) return RunWallpaper(FALSE);
    if (!wcscmp(action, L"/wallpaper-still")) return RunWallpaper(TRUE);
    if (!wcscmp(action, L"/wallpaper-visibility") || !wcscmp(action, L"/wallpaper-events"))
        return WatchWallpaperVisibility();
    if (!wcscmp(action, L"/wallpaper-window")) return AttachWallpaper();
    if (!wcscmp(action, L"/wallpaper-lyrics")) return RunWallpaperLyrics();
    return 1;
}

#ifdef APPYA_WALLPAPER_HOST
int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR action, int show) {
    return WallpaperCommand(action);
}
#endif
