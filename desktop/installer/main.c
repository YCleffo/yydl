#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdbool.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <tlhelp32.h>
#include <commctrl.h>

#include "installer.h"
#include "mod_extractor.h"

#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "comctl32.lib")

#pragma comment(linker, "\"/manifestdependency:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\"")

// Only consider processes from this exact installation. Test clients never
// inspect or close a user's player.
static bool ClientRunning(const AppYaEnvironment *env, bool close) {
    if (env->customFixtureDir[0] || !env->exePath[0]) return false;
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return false;
    PROCESSENTRY32W entry = { sizeof(entry) };
    bool running = false;
    if (Process32FirstW(snap, &entry)) {
        do {
            if (_wcsicmp(entry.szExeFile, PathFindFileNameW(env->exePath))) continue;
            HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION |
                (close ? PROCESS_TERMINATE | SYNCHRONIZE : 0), FALSE, entry.th32ProcessID);
            if (!process) continue;
            wchar_t path[MAX_PATH];
            DWORD length = ARRAYSIZE(path);
            if (QueryFullProcessImageNameW(process, 0, path, &length) && !_wcsicmp(path, env->exePath)) {
                running = true;
                if (close && TerminateProcess(process, 0)) WaitForSingleObject(process, 1500);
            }
            CloseHandle(process);
        } while (Process32NextW(snap, &entry));
    }
    CloseHandle(snap);
    return running;
}

static bool CreateStartMenuShortcut(const wchar_t *targetExe, const wchar_t *iconPath) {
    CoInitialize(NULL);
    IShellLinkW *psl = NULL;
    HRESULT hr = CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER, &IID_IShellLinkW, (void **)&psl);
    if (FAILED(hr)) { CoUninitialize(); return false; }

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
                    if (fd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) RemoveDirectoryW(filePath);
                    else RemoveDirectoryRecursive(filePath);
                } else {
                    DeleteFileW(filePath);
                }
            }
        } while (FindNextFileW(hFind, &fd));
        FindClose(hFind);
    }
    RemoveDirectoryW(dirPath);
}

static void Step(const InstallerJob *job, const wchar_t *text) {
    if (job->owner) PostMessageW(job->owner, WM_APP_STEP, 0, (LPARAM)text);
}

static bool Failed(InstallerJob *job, const wchar_t *message) {
    job->error = message;
    return false;
}

// Check lengths first. An older installer can contain more than 1 GB of
// optional models and must not be reread on the main window's startup.
static bool Launcher(const AppYaEnvironment *env, bool install) {
    wchar_t src[MAX_PATH], dest[MAX_PATH], staged[MAX_PATH];
    DWORD length = GetModuleFileNameW(NULL, src, MAX_PATH);
    if (!length || length >= MAX_PATH ||
        swprintf_s(dest, MAX_PATH, L"%s\\AppYa.exe", env->appyaDir) <= 0) return false;
    if (!_wcsicmp(src, dest)) return true;
    WIN32_FILE_ATTRIBUTE_DATA a, b;
    if (GetFileAttributesExW(src, GetFileExInfoStandard, &a) &&
        GetFileAttributesExW(dest, GetFileExInfoStandard, &b) &&
        a.nFileSizeHigh == b.nFileSizeHigh && a.nFileSizeLow == b.nFileSizeLow) {
        char x[SHA256_HEX_LEN], y[SHA256_HEX_LEN];
        if (CalculateFileSha256(src, x) && CalculateFileSha256(dest, y) && strcmp(x, y) == 0) return true;
    }
    if (!install || !GetTempFileNameW(env->appyaDir, L"aya", 0, staged)) return false;
    if (CopyFileW(src, staged, FALSE)) {
        for (int attempt = 0; attempt < 40; attempt++) {
            if (MoveFileExW(staged, dest, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) return true;
            DWORD error = GetLastError();
            if (error != ERROR_SHARING_VIOLATION && error != ERROR_ACCESS_DENIED &&
                error != ERROR_LOCK_VIOLATION) break;
            Sleep(100);
        }
    }
    DeleteFileW(staged);
    return false;
}

static int CompareVersion(const wchar_t *a, const wchar_t *b) {
    for (int i = 0; i < 4; ++i) {
        wchar_t *left, *right;
        unsigned long x = wcstoul(a, &left, 10), y = wcstoul(b, &right, 10);
        if (x != y) return x > y ? 1 : -1;
        a = *left == L'.' ? left + 1 : left;
        b = *right == L'.' ? right + 1 : right;
    }
    return 0;
}

static InstallStatus Status(const AppYaEnvironment *env) {
    if (!env->isSupported) return CLIENT_UNSUPPORTED;
    if (env->clientUpdated || (!env->isPatched && env->modVersion[0])) return CLIENT_UPDATED;
    if (!env->isPatched && !env->isDamagedPatched) return NOT_INSTALLED;
    if (!env->isHealthyPatched || !env->modVersion[0]) return NEEDS_REPAIR;
    int diff = CompareVersion(env->modVersion, APPYA_VERSION_W);
    if (diff > 0) return NEWER_INSTALLED;
    if (diff < 0 || wcscmp(env->modBuild, APPYA_BUILD_W) != 0) return DIFFERENT_BUILD;
    if (env->installedEdition[0] && env->lite != (wcscmp(env->installedEdition, L"lite") == 0))
        return DIFFERENT_BUILD;
    return ModFilesMatch(env->modDir, env->lite) && Launcher(env, false) ? INSTALLED : NEEDS_REPAIR;
}

static void SelectEdition(InstallerJob *job) {
#ifdef APPYA_LITE
    job->env.lite = true;
#else
    AppYaEnvironment *env = &job->env;
    if (job->editionChosen) return;
    if (env->installedEdition[0]) env->lite = wcscmp(env->installedEdition, L"lite") == 0;
    else if (env->modVersion[0]) {
        // Earlier releases had no edition field. Distinguish Lite from
        // a damaged Full installation with a missing executable.
        wchar_t path[MAX_PATH];
        env->lite = true;
        const wchar_t *files[] = { L"lyrics-worker.js", L"tinyasr.wasm", L"lyrics-engine.exe" };
        for (int i = 0; i < ARRAYSIZE(files); i++) {
            if (swprintf_s(path, MAX_PATH, L"%s\\%s", env->modDir, files[i]) <= 0 || PathFileExistsW(path))
                env->lite = false;
        }
    }
#endif
}

static bool Inspect(InstallerJob *job) {
    AppYaEnvironment *env = &job->env;
    Step(job, L"Проверяю версию и файлы Яндекс Музыки");
    if (!DetectYandexMusic(env)) {
        job->status = env->yandexDir[0] && PathFileExistsW(env->asarPath) && PathFileExistsW(env->exePath) &&
            !PathIsDirectoryW(env->asarPath) && !PathIsDirectoryW(env->exePath) ? CLIENT_UNSUPPORTED : CLIENT_MISSING;
        return Failed(job, job->status == CLIENT_MISSING
            ? L"Установите Яндекс Музыку для Windows, затем повторите проверку."
            : L"Не удалось проверить файлы плеера. Обновите Яндекс Музыку и повторите проверку.");
    }
    Step(job, L"Сравниваю файлы AppYa с этой сборкой");
    SelectEdition(job);
    job->status = Status(env);
    if (job->owner && job->action == ACTION_CHECK) job->modelBytes = MissingModelBytes(env);
    env->isRunning = ClientRunning(env, false);
    if (job->status == CLIENT_UNSUPPORTED)
        return Failed(job, L"Эта версия плеера пока не поддерживается. Файлы Яндекс Музыки не изменены.");
    return true;
}

static bool Install(InstallerJob *job) {
    AppYaEnvironment *env = &job->env;
    if (env->isDamagedPatched) {
        Step(job, L"Восстанавливаю плеер из резервной копии");
        if (!RestoreAsarBackup(env) || !DetectYandexMusic(env) || !env->isSupported || env->isPatched)
            return Failed(job, L"Не удалось подтвердить исходные файлы плеера. Переустановите Яндекс Музыку и повторите установку AppYa.");
    }
    if (env->isPatched && !env->isHealthyPatched)
        return Failed(job, L"В файлах плеера обнаружены другие изменения. Установите официальную Яндекс Музыку и повторите попытку.");
    Step(job, L"Устанавливаю изменённые файлы AppYa");
    if (!ExtractModFiles(env->modDir, env->lite))
        return Failed(job, L"Не удалось записать файлы AppYa. Закройте плеер, проверьте свободное место и повторите попытку.");
    if (!env->isHealthyPatched) {
        Step(job, L"Создаю резервную копию и подключаю AppYa");
        if (!PatchAsarAtomic(env))
            return Failed(job, L"Не удалось подключить AppYa. Закройте Яндекс Музыку и проверьте доступ к папке плеера.");
    }
    Step(job, L"Проверяю программу запуска и сохраняю версию");
    if (!Launcher(env, true))
        return Failed(job, L"Не удалось обновить AppYa.exe. Закройте другие окна установщика и повторите попытку.");
    if (!env->customFixtureDir[0]) {
        wchar_t launcher[MAX_PATH];
        swprintf_s(launcher, MAX_PATH, L"%s\\AppYa.exe", env->appyaDir);
        job->shortcutWarning = !CreateStartMenuShortcut(launcher, env->exePath);
    }
    if (!env->patchedSha256[0] && env->isHealthyPatched)
        strcpy_s(env->patchedSha256, SHA256_HEX_LEN, env->currentSha256);
    if (!SaveStateAtomic(env))
        return Failed(job, L"Файлы записаны, но сохранить сведения о версии не удалось. Проверьте доступ к папке AppYa.");
    if (!Inspect(job)) return false;
    if (job->status != INSTALLED)
        return Failed(job, L"После записи файлы отличаются от этой сборки. Повторите проверку, чтобы восстановить установку.");
    return true;
}

static bool Launch(InstallerJob *job) {
    AppYaEnvironment *env = &job->env;
    if (!DetectYandexMusic(env)) return Failed(job, L"Яндекс Музыка не найдена. Проверьте установку приложения.");
    SelectEdition(job);
    if (!env->isPatched && env->isSupported) {
        // The previous player process can still be finishing its shutdown
        // right after the user closes it. Give it a moment before deciding
        // that automatic recovery must be skipped.
        for (int attempt = 0; attempt < 30 && ClientRunning(env, false); attempt++) Sleep(100);
        if (!ClientRunning(env, false)) {
            Step(job, L"Восстанавливаю AppYa после обновления плеера");
            if (!Install(job)) return false;
        }
    }
    STARTUPINFOW si = { sizeof(si) };
    PROCESS_INFORMATION pi = {0};
    if (!CreateProcessW(env->exePath, NULL, NULL, NULL, FALSE, 0, NULL, env->yandexDir, &si, &pi))
        return Failed(job, L"Не удалось запустить Яндекс Музыку. Проверьте папку плеера и повторите попытку.");
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    return true;
}

static bool Uninstall(InstallerJob *job) {
    AppYaEnvironment *env = &job->env;
    Step(job, L"Восстанавливаю исходные файлы Яндекс Музыки");
    if (!env->isPatched && !env->isDamagedPatched && !env->modVersion[0])
        return Failed(job, L"AppYa не установлен. Обновите сведения о плеере.");
    if ((env->isPatched || env->isDamagedPatched) && !RestoreAsarBackup(env))
        return Failed(job, L"Не удалось восстановить Яндекс Музыку из резервной копии. Файлы AppYa сохранены.");
    Step(job, L"Удаляю компоненты и настройки AppYa");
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
    if (env->isPatched || env->isDamagedPatched) DeleteFileW(env->backupAsarPath);

    wchar_t appyaExe[MAX_PATH];
    swprintf(appyaExe, MAX_PATH, L"%s\\AppYa.exe", env->appyaDir);
    DeleteFileW(appyaExe);

    if (PathFileExistsW(env->modDir) || PathFileExistsW(env->statePath) ||
        PathFileExistsW(settingsPath) || PathFileExistsW(tokenPath))
        return Failed(job, L"Плеер восстановлен, но часть файлов AppYa осталась на диске. Проверьте доступ к папке AppYa.");
    job->status = NOT_INSTALLED;
    env->modVersion[0] = env->modBuild[0] = 0;
    env->isPatched = env->isHealthyPatched = env->isDamagedPatched = false;
    return true;
}

void RunInstallerJob(InstallerJob *job) {
    job->error = NULL;
    job->success = job->needsClose = job->shortcutWarning = job->modelWarning = false;
    if (job->action == ACTION_LAUNCH) {
        job->success = Launch(job);
        return;
    }
    if (!Inspect(job)) return;
    if (job->action == ACTION_CHECK || job->action == ACTION_INFO) {
        job->success = true;
        return;
    }
    if (job->env.isRunning) {
        if (!job->confirmedClose) {
            job->needsClose = true;
            return;
        }
        Step(job, L"Закрываю Яндекс Музыку");
        ClientRunning(&job->env, true);
        for (int attempt = 0; attempt < 20 && ClientRunning(&job->env, false); attempt++) Sleep(100);
        if (ClientRunning(&job->env, false)) {
            Failed(job, L"Яндекс Музыка всё ещё открыта. Выйдите из приложения через значок в трее и повторите попытку.");
            return;
        }
        job->env.isRunning = false;
    }
    job->success = job->action == ACTION_REMOVE ? Uninstall(job) : Install(job);
    if (job->success && job->action != ACTION_REMOVE && !job->env.lite && job->downloadModels) {
        job->modelBytes = MissingModelBytes(&job->env);
        if (job->modelBytes) {
            Step(job, L"Загружаю пакеты распознавания");
            job->modelWarning = !DownloadModels(job);
            job->modelBytes = MissingModelBytes(&job->env);
        }
    }
}

static bool Flag(const wchar_t *arg, const wchar_t *name) {
    if (*arg == L'/') ++arg;
    else if (wcsncmp(arg, L"--", 2) == 0) arg += 2;
    else return false;
    return !_wcsicmp(arg, name);
}

static bool ParseOptions(InstallerJob *job, bool *quiet) {
    int argc = 0;
    wchar_t **args = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!args) return false;
    bool valid = true;
    for (int i = 1; i < argc; ++i) {
        const wchar_t *arg = args[i];
        if (Flag(arg, L"quiet") || Flag(arg, L"silent")) *quiet = true;
        else if (Flag(arg, L"derive") || Flag(arg, L"keys")) job->action = ACTION_INFO;
        else if (Flag(arg, L"lite")) { job->env.lite = true; job->editionChosen = true; }
#ifndef APPYA_LITE
        else if (Flag(arg, L"full")) { job->env.lite = false; job->editionChosen = true; }
        else if (Flag(arg, L"with-models")) job->downloadModels = true;
#else
        else if (Flag(arg, L"full") || Flag(arg, L"with-models")) { valid = false; break; }
#endif
        else if (Flag(arg, L"install")) job->action = ACTION_INSTALL;
        else if (Flag(arg, L"update")) job->action = ACTION_UPDATE;
        else if (Flag(arg, L"repair")) job->action = ACTION_REPAIR;
        else if (Flag(arg, L"uninstall")) job->action = ACTION_REMOVE;
        else if (Flag(arg, L"launch")) job->action = ACTION_LAUNCH;
        else if (Flag(arg, L"fixture") || Flag(arg, L"appya-dir")) {
            if (++i >= argc || !args[i][0] || wcslen(args[i]) >= MAX_PATH - 48) { valid = false; break; }
            wcscpy_s(Flag(arg, L"fixture") ? job->env.customFixtureDir : job->env.customAppyaDir, MAX_PATH, args[i]);
        }
    }
    LocalFree(args);
    return valid;
}

static bool Output(DWORD channel, const char *text) {
    HANDLE out = GetStdHandle(channel);
    if ((!out || out == INVALID_HANDLE_VALUE) && AttachConsole(ATTACH_PARENT_PROCESS)) out = GetStdHandle(channel);
    DWORD written;
    return out && out != INVALID_HANDLE_VALUE && WriteFile(out, text, (DWORD)strlen(text), &written, NULL);
}

static void PrintStatus(const InstallerJob *job) {
    const char *names[] = {"missing", "unsupported", "available", "client-updated", "repair", "different", "newer", "installed"};
    char message[768];
    sprintf_s(message, sizeof(message),
        "{\"status\":\"%s\",\"client\":\"%S\",\"version\":\"" APPYA_VERSION "\",\"build\":\"" APPYA_BUILD
        "\",\"installedVersion\":\"%S\",\"installedBuild\":\"%S\"}\n",
        names[job->status], job->env.appVersion, job->env.modVersion, job->env.modBuild);
    Output(STD_OUTPUT_HANDLE, message);
}

int WallpaperCommand(const wchar_t *action);

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR command, int show) {
    if (!wcsncmp(command, L"/wallpaper", 10)) return WallpaperCommand(command);
    InstallerJob job = {0};
    bool quiet = false;
    if (!ParseOptions(&job, &quiet)) return 1;
    HANDLE lock = CreateMutexW(NULL, FALSE, L"Local\\AppYaInstallerMutex");
    if (!lock || GetLastError() == ERROR_ALREADY_EXISTS) {
        if (lock) CloseHandle(lock);
        if (!quiet) {
            HWND window = FindWindowW(L"AppYaInstallerWindowClass", NULL);
            if (window) {
                if (IsIconic(window)) ShowWindow(window, SW_RESTORE);
                SetForegroundWindow(window);
            } else {
                job.error = L"Другая операция AppYa ещё выполняется. Дождитесь завершения и повторите попытку.";
                job.action = ACTION_INFO;
                ShowInstaller(instance, &job, show);
            }
        }
        return 2;
    }
    int result = 0;
    bool interactive = !quiet;
    if (job.action == ACTION_INFO) {
        DetectYandexMusic(&job.env);
        DynamicCompatibilityDescriptor dyn = {0};
        if (job.env.asarPath[0] && DeriveCompatibilityDescriptor(job.env.asarPath, &dyn)) {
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

            if (Output(STD_OUTPUT_HANDLE, jsonOut)) interactive = false;
        } else {
            result = 1;
            if (Output(STD_ERROR_HANDLE, "Error: Failed to derive compatibility descriptor from ASAR.\n")) interactive = false;
            job.error = L"Не удалось определить версию и совместимость плеера.";
        }
    } else if (quiet || job.action == ACTION_LAUNCH) {
        job.confirmedClose = quiet;
        RunInstallerJob(&job);
        result = job.success ? 0 : 1;
        if (job.action == ACTION_CHECK) PrintStatus(&job);
        if (job.success) interactive = false;
    }
    if (interactive) result = ShowInstaller(instance, &job, show);
    CloseHandle(lock);
    return result;
}
