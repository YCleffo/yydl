#include <windows.h>
#include <compressapi.h>
#include <stdio.h>
#include <stdbool.h>
#include "mod_extractor.h"
#include "appya-version.h"
#include "patcher.h"

#pragma comment(lib, "cabinet.lib")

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
#ifndef APPYA_LITE
    {IDR_LYRICS_WORKER_JS, L"lyrics-worker.js"},
    {IDR_TINYASR_RUNTIME, L"tinyasr.wasm"},
    {IDR_TINYASR_LICENSES, L"TinyASR-LICENSES.txt"},
    {IDR_LYRICS_ENGINE, L"lyrics-engine.exe"},
#endif
    {IDR_WALLPAPER_HOST, L"wallpaper-host.exe"},
};

static bool FileMatches(const wchar_t *path, const BYTE *data, DWORD size) {
    HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
    if (file == INVALID_HANDLE_VALUE) return false;
    LARGE_INTEGER length;
    bool matches = GetFileSizeEx(file, &length) && length.QuadPart == size;
    BYTE buffer[16384];
    for (DWORD offset = 0; matches && offset < size;) {
        DWORD count = min(size - offset, (DWORD)sizeof(buffer)), actual = 0;
        matches = ReadFile(file, buffer, count, &actual, NULL) && actual == count &&
            memcmp(buffer, data + offset, count) == 0;
        offset += count;
    }
    CloseHandle(file);
    return matches;
}

static bool ReplaceWithRetry(const wchar_t *source, const wchar_t *target, DWORD flags) {
    for (int attempt = 0; attempt < 40; attempt++) {
        if (MoveFileExW(source, target, flags)) return true;
        DWORD error = GetLastError();
        if (error != ERROR_SHARING_VIOLATION && error != ERROR_ACCESS_DENIED &&
            error != ERROR_LOCK_VIOLATION) return false;
        Sleep(100);
    }
    return false;
}

static bool ReplaceResource(const wchar_t *folder, const wchar_t *path, const BYTE *data, DWORD size) {
    wchar_t temp[MAX_PATH];
    if (!GetTempFileNameW(folder, L"aya", 0, temp)) return false;
    HANDLE file = CreateFileW(temp, GENERIC_WRITE, 0, NULL, TRUNCATE_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    bool ok = false;
    if (file != INVALID_HANDLE_VALUE) {
        DWORD written = 0;
        ok = WriteFile(file, data, size, &written, NULL) && written == size;
        if (!CloseHandle(file)) ok = false;
    }
    if (ok && ReplaceWithRetry(temp, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) return true;
    DeleteFileW(temp);
    return false;
}

// Keep optional language files and matching binaries untouched on repair.
static bool ProcessResource(const wchar_t *folder, ResourceMapping item, bool install, bool lite) {
    if (lite && (item.resourceId == IDR_LYRICS_WORKER_JS || item.resourceId == IDR_TINYASR_RUNTIME ||
        item.resourceId == IDR_TINYASR_LICENSES || item.resourceId == IDR_LYRICS_ENGINE)) return true;
    wchar_t path[MAX_PATH];
    if (swprintf_s(path, MAX_PATH, L"%s\\%s", folder, item.filename) <= 0) return false;
    HMODULE module = GetModuleHandleW(NULL);
    HRSRC res = FindResourceW(module, MAKEINTRESOURCEW(item.resourceId), RT_RCDATA);
    if (!res) return false;
    HGLOBAL packed = LoadResource(module, res);
    DWORD length = SizeofResource(module, res);
    void *bytes = packed ? LockResource(packed) : NULL;
    DECOMPRESSOR_HANDLE codec = NULL;
    if (!bytes || !length || !CreateDecompressor(COMPRESS_ALGORITHM_LZMS, NULL, &codec)) return false;
    SIZE_T size = 0, actual = 0;
    bool ok = false;
    if (!Decompress(codec, bytes, length, NULL, 0, &size) &&
        GetLastError() == ERROR_INSUFFICIENT_BUFFER && size && size <= 16 * 1024 * 1024) {
        BYTE *data = malloc(size);
        if (data && Decompress(codec, bytes, length, data, size, &actual) && actual == size) {
            BYTE *payload = data;
#ifndef APPYA_LITE
            if (item.resourceId == IDR_MAIN_JS || item.resourceId == IDR_PRELOAD_JS ||
                item.resourceId == IDR_RENDERER_JS) {
                DWORD header[2] = {0};
                if (size >= sizeof(header)) memcpy(header, data, sizeof(header));
                DWORD full = header[0], common = header[1];
                if (!full || common > full || full > size - sizeof(header)) size = 0;
                else {
                    payload += sizeof(header);
                    SIZE_T tail = size - sizeof(header) - full;
                    if (lite) memmove(payload + common, payload + full, tail);
                    size = lite ? common + tail : full;
                }
            }
#endif
            if (size) {
                ok = FileMatches(path, payload, (DWORD)size);
                if (!ok && install) ok = ReplaceResource(folder, path, payload, (DWORD)size);
            }
        }
        free(data);
    }
    CloseDecompressor(codec);
    return ok;
}

bool ModFilesMatch(const wchar_t *targetDir, bool lite) {
    if (!targetDir) return false;
    for (size_t i = 0; i < ARRAYSIZE(MOD_RESOURCES); i++)
        if (!ProcessResource(targetDir, MOD_RESOURCES[i], false, lite)) return false;
    return true;
}

bool ExtractModFiles(const wchar_t *targetDir, bool lite) {
    if (!targetDir) return false;
    EnsureDirectoryRecursive(targetDir);
    for (size_t i = 0; i < ARRAYSIZE(MOD_RESOURCES); i++)
        if (!ProcessResource(targetDir, MOD_RESOURCES[i], true, lite)) return false;

    // Remove files from earlier versions only after all new resources are in place.
    const wchar_t *obsolete[] = {
        L"lyrics-worker.js", L"tinyasr.wasm", L"TinyASR-LICENSES.txt", L"lyrics-engine.exe",
        L"api.js", L"downloader.js", L"id3.js", L"oauth.js", L"storage.js",
        L"wallpaper.js", L"wallpaper-player.js", L"yandex-download-common.js"
    };
    for (size_t i = lite ? 0 : 4; i < ARRAYSIZE(obsolete); i++) {
        wchar_t destFile[MAX_PATH];
        if (swprintf_s(destFile, MAX_PATH, L"%s\\%s", targetDir, obsolete[i]) > 0) {
            if (!DeleteFileW(destFile) && GetLastError() != ERROR_FILE_NOT_FOUND && i < 4) return false;
        }
    }
    return true;
}
