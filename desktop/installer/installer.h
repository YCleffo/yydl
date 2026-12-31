#ifndef APPYA_INSTALLER_H
#define APPYA_INSTALLER_H

#include <windows.h>
#include <stdbool.h>
#include "patcher.h"
#include "appya-version.h"

typedef enum {
    ACTION_CHECK, ACTION_INSTALL, ACTION_UPDATE, ACTION_REINSTALL, ACTION_REPAIR,
    ACTION_REMOVE, ACTION_LAUNCH, ACTION_INFO
} InstallerAction;

typedef enum {
    CLIENT_MISSING, CLIENT_UNSUPPORTED, NOT_INSTALLED, CLIENT_UPDATED,
    NEEDS_REPAIR, DIFFERENT_BUILD, NEWER_INSTALLED, INSTALLED
} InstallStatus;

typedef struct {
    AppYaEnvironment env;
    InstallerAction action;
    InstallStatus status;
    HWND owner;
    bool confirmedClose;
    bool needsClose;
    bool shortcutWarning;
    bool success;
    bool editionChosen;
    bool downloadModels;
    bool modelWarning;
    volatile LONG skipDownload;
    DWORD modelBytes;
    const wchar_t *error;
} InstallerJob;

#define WM_APP_STEP (WM_APP + 1)
#define WM_APP_RESULT (WM_APP + 2)
#define WM_APP_DOWNLOAD (WM_APP + 3)
DWORD MissingModelBytes(const AppYaEnvironment *env);
bool DownloadModels(InstallerJob *job);

void RunInstallerJob(InstallerJob *job);
int ShowInstaller(HINSTANCE instance, InstallerJob *job, int show);
#endif
