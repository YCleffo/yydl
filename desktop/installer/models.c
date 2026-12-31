#include "installer.h"
#include <stdio.h>

#ifdef APPYA_LITE
DWORD MissingModelBytes(const AppYaEnvironment *env) { (void)env; return 0; }
bool DownloadModels(InstallerJob *job) { (void)job; return true; }
#else
#include <winhttp.h>
#pragma comment(lib, "winhttp.lib")

typedef struct {
    const wchar_t *name;
    DWORD bytes;
    const char *digest;
} ModelFile;
#include "starter-models.h"

static bool Cached(const wchar_t *path, const ModelFile *model) {
    WIN32_FILE_ATTRIBUTE_DATA stat;
    char sha[SHA256_HEX_LEN];
    return GetFileAttributesExW(path, GetFileExInfoStandard, &stat) && !stat.nFileSizeHigh &&
        stat.nFileSizeLow == model->bytes && CalculateFileSha256(path, sha) && !strcmp(sha, model->digest);
}

// The offline TinyASR archive already contains the starter set. Check
// its index and file bounds, without reading a gigabyte at every launch.
// The worker independently verifies the actual bytes before decoding.
static bool Offline(const AppYaEnvironment *env) {
    wchar_t path[MAX_PATH];
    if (swprintf_s(path, MAX_PATH, L"%s\\tinyasr.asar", env->modDir) <= 0) return false;
    FILE *file = _wfopen(path, L"rb");
    if (!file) return false;
    DWORD head[4];
    char *json = NULL;
    bool found = false;
    if (fread(head, sizeof(head), 1, file) != 1 || head[0] != 4 || head[3] > 1024*1024 ||
        head[1] < head[3] + 8 || head[1] > head[3] + 11) goto done;
    json = calloc(1, head[3] + 1);
    if (!json || fread(json, 1, head[3], file) != head[3] || _fseeki64(file, 0, SEEK_END)) goto done;
    __int64 size = _ftelli64(file) - 8 - head[1];
    for (size_t i = 0; i < ARRAYSIZE(kModels); ++i) {
        char prefix[144];
        sprintf_s(prefix, sizeof(prefix), "\"%S\":{\"size\":%lu,\"offset\":\"", kModels[i].name, kModels[i].bytes);
        char *entry = strstr(json, prefix);
        if (!entry) goto done;
        char *end = NULL;
        unsigned __int64 offset = _strtoui64(entry + strlen(prefix), &end, 10);
        char *digest = strstr(entry, kModels[i].digest);
        if (!end || *end != '"' || size < kModels[i].bytes || offset > (unsigned __int64)(size - kModels[i].bytes) ||
            !digest || digest - entry > 200) goto done;
    }
    found = true;
done:
    free(json);
    fclose(file);
    return found;
}

DWORD MissingModelBytes(const AppYaEnvironment *env) {
    if (Offline(env)) return 0;
    DWORD total = 0;
    for (size_t i = 0; i < ARRAYSIZE(kModels); ++i) {
        wchar_t path[MAX_PATH];
        if (swprintf_s(path, MAX_PATH, L"%s\\models\\%s", env->modDir, kModels[i].name) <= 0 ||
            !Cached(path, &kModels[i])) total += kModels[i].bytes;
    }
    return total;
}

static void Progress(InstallerJob *job, DWORD received) {
    if (job->owner) PostMessageW(job->owner, WM_APP_DOWNLOAD, received, job->modelBytes);
}

static bool FetchModel(HINTERNET connection, InstallerJob *job, const ModelFile *model,
                       const wchar_t *folder, const wchar_t *path, DWORD base) {
    wchar_t resource[512], temp[MAX_PATH] = {0};
    if (swprintf_s(resource, ARRAYSIZE(resource), MODEL_BASE L"%s", model->name) <= 0) return false;
    HINTERNET request = WinHttpOpenRequest(connection, L"GET", resource, NULL,
        WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
    if (!request) return false;
    bool ok = false;
    HANDLE file = INVALID_HANDLE_VALUE;
    DWORD code = 0, length = sizeof(code), received = 0, last = 0;
    BYTE buffer[65536];
    DWORD policy = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP;
    DWORD disabled = WINHTTP_DISABLE_COOKIES;
    WinHttpSetOption(request, WINHTTP_OPTION_DISABLE_FEATURE, &disabled, sizeof(disabled));
    if (!WinHttpSetOption(request, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof(policy)) ||
        !WinHttpSendRequest(request, WINHTTP_NO_ADDITIONAL_HEADERS, 0, NULL, 0, 0, 0) ||
        !WinHttpReceiveResponse(request, NULL) ||
        !WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            NULL, &code, &length, NULL) || code != 200 || job->skipDownload) goto done;
    if (!GetTempFileNameW(folder, L"mdl", 0, temp)) goto done;
    file = CreateFileW(temp, GENERIC_WRITE, 0, NULL, TRUNCATE_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE) goto done;
    while (!job->skipDownload) {
        DWORD count = 0, written = 0;
        if (!WinHttpReadData(request, buffer, sizeof(buffer), &count)) goto done;
        if (!count) break;
        if (count > model->bytes - received || !WriteFile(file, buffer, count, &written, NULL) ||
            written != count) goto done;
        received += count;
        // Reserve the last step for verification and the atomic rename.
        if (received - last >= 131072 && received < model->bytes) {
            Progress(job, base + received);
            last = received;
        }
    }
    CloseHandle(file);
    file = INVALID_HANDLE_VALUE;
    ok = !job->skipDownload && received == model->bytes && Cached(temp, model) &&
        MoveFileExW(temp, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
done:
    if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
    if (!ok && temp[0]) DeleteFileW(temp);
    WinHttpCloseHandle(request);
    return ok;
}

bool DownloadModels(InstallerJob *job) {
    wchar_t folder[MAX_PATH], path[MAX_PATH];
    if (swprintf_s(folder, MAX_PATH, L"%s\\models", job->env.modDir) <= 0 ||
        !EnsureDirectoryRecursive(folder)) return false;
    Progress(job, 0);
    HINTERNET session = WinHttpOpen(L"AppYa/" APPYA_VERSION_W, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
        WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!session) return false;
    WinHttpSetTimeouts(session, 6000, 8000, 12000, 15000);
    HINTERNET connection = WinHttpConnect(session, MODEL_HOST, INTERNET_DEFAULT_HTTPS_PORT, 0);
    DWORD loaded = 0;
    bool ok = connection != NULL;
    for (size_t i = 0; ok && i < ARRAYSIZE(kModels); ++i) {
        const ModelFile *model = &kModels[i];
        if (swprintf_s(path, MAX_PATH, L"%s\\%s", folder, model->name) <= 0) { ok = false; break; }
        if (Cached(path, model)) continue;
        ok = !job->skipDownload && FetchModel(connection, job, model, folder, path, loaded);
        if (ok) {
            loaded += model->bytes;
            Progress(job, loaded);
        }
    }
    if (connection) WinHttpCloseHandle(connection);
    WinHttpCloseHandle(session);
    return ok;
}
#endif
