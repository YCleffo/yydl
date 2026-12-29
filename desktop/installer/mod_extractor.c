#include <windows.h>
#include <stdio.h>
#include <stdbool.h>
#include "mod_extractor.h"
#include "patcher.h"

typedef struct {
    int resourceId;
    const wchar_t *filename;
} ResourceMapping;

static const ResourceMapping MOD_RESOURCES[] = {
    {IDR_MAIN_JS, L"main.js"},
    {IDR_PRELOAD_JS, L"preload.js"},
    {IDR_RENDERER_JS, L"renderer.js"},
    {IDR_STYLES_CSS, L"styles.css"},
    {IDR_EQUALIZER_JS, L"equalizer.js"},
    {IDR_WALLPAPER_VIEW_JS, L"wallpaper-view.js"},
    {IDR_WALLPAPER_HTML, L"wallpaper.html"},
    {IDR_LYRICS_WORKER_JS, L"lyrics-worker.js"},
    {IDR_TINYASR_ASAR, L"tinyasr.asar"},
    {IDR_LYRICS_ENGINE, L"lyrics-engine.exe"},
};

static bool ReadResource(HMODULE hMod, int resId, const void **ptr, DWORD *size) {
    HRSRC hRes = FindResourceW(hMod, MAKEINTRESOURCEW(resId), RT_RCDATA);
    if (!hRes) return false;

    HGLOBAL hData = LoadResource(hMod, hRes);
    if (!hData) return false;

    *size = SizeofResource(hMod, hRes);
    *ptr = LockResource(hData);
    return *ptr && *size;
}

// Compare only the shipped files. User preferences and the session live separately.
bool ModFilesMatch(const wchar_t *targetDir) {
    HMODULE module = GetModuleHandleW(NULL);
    for (size_t i = 0; i < ARRAYSIZE(MOD_RESOURCES); i++) {
        wchar_t path[MAX_PATH];
        const void *ptr;
        DWORD size;
        if (!ReadResource(module, MOD_RESOURCES[i].resourceId, &ptr, &size) ||
            swprintf_s(path, MAX_PATH, L"%s\\%s", targetDir, MOD_RESOURCES[i].filename) <= 0) return false;
        HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
        if (file == INVALID_HANDLE_VALUE) return false;
        LARGE_INTEGER length;
        bool matches = GetFileSizeEx(file, &length) && length.QuadPart == size;
        BYTE buffer[8192];
        for (DWORD offset = 0; matches && offset < size;) {
            DWORD count = min(size - offset, (DWORD)sizeof(buffer)), actual = 0;
            matches = ReadFile(file, buffer, count, &actual, NULL) && actual == count &&
                memcmp(buffer, (const BYTE *)ptr + offset, count) == 0;
            offset += count;
        }
        CloseHandle(file);
        if (!matches) return false;
    }
    return true;
}

static bool ExtractSingleResource(HMODULE hMod, int resId, const wchar_t *destPath) {
    const void *ptr;
    DWORD size;
    if (!ReadResource(hMod, resId, &ptr, &size)) return false;

    HANDLE hFile = CreateFileW(destPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return false;

    DWORD written = 0;
    BOOL ok = WriteFile(hFile, ptr, size, &written, NULL);
    CloseHandle(hFile);

    return ok && (written == size);
}

bool ExtractModFiles(const wchar_t *targetDir) {
    if (!targetDir) return false;

    EnsureDirectoryRecursive(targetDir);

    HMODULE hMod = GetModuleHandleW(NULL);
    size_t count = sizeof(MOD_RESOURCES) / sizeof(MOD_RESOURCES[0]);

    for (size_t i = 0; i < count; i++) {
        wchar_t destFile[MAX_PATH];
        swprintf_s(destFile, MAX_PATH, L"%s\\%s", targetDir, MOD_RESOURCES[i].filename);
        if (!ExtractSingleResource(hMod, MOD_RESOURCES[i].resourceId, destFile)) {
            return false;
        }
    }

    // Remove files from earlier versions only after all new resources are in place.
    const wchar_t *obsolete[] = {
        L"api.js", L"downloader.js", L"id3.js", L"oauth.js", L"storage.js",
        L"wallpaper.js", L"wallpaper-player.js", L"yandex-download-common.js"
    };
    for (size_t i = 0; i < ARRAYSIZE(obsolete); i++) {
        wchar_t destFile[MAX_PATH];
        if (swprintf_s(destFile, MAX_PATH, L"%s\\%s", targetDir, obsolete[i]) > 0) {
            DeleteFileW(destFile);
        }
    }
    return true;
}
