#ifndef APPYA_PATCHER_H
#define APPYA_PATCHER_H

#include <windows.h>
#include <stdbool.h>

#define SHA256_HEX_LEN 65
#define VERSION_STR_LEN 64
#define COMPACT_BACKUP_MAGIC "APPYABAK"

typedef struct {
    const wchar_t *appVersion;
    const char *originalAsarSha256;
    const char *patchedAsarSha256;
    const char *originalIndexSha256;
    const char *patchedIndexSha256;
    const wchar_t *patchStrategy;
} CompatibilityDescriptor;

typedef struct {
    wchar_t appVersion[VERSION_STR_LEN];
    char originalAsarSha256[SHA256_HEX_LEN];
    char patchedAsarSha256[SHA256_HEX_LEN];
    char originalIndexSha256[SHA256_HEX_LEN];
    char patchedIndexSha256[SHA256_HEX_LEN];
    char patchedHeaderSha256[SHA256_HEX_LEN];
    wchar_t patchStrategy[64];
    CompatibilityDescriptor desc;
} DynamicCompatibilityDescriptor;

#pragma pack(push, 1)
typedef struct {
    char magic[8];  // "APPYABAK"
    UINT32 version; // 2
    char originalSha256[SHA256_HEX_LEN];
    char originalIndexSha[SHA256_HEX_LEN];
    UINT32 origHeaderSize;
    UINT64 origIndexOffset;
    UINT32 bootstrapDelta;
    UINT64 originalFileSize;
    char originalExeHash[SHA256_HEX_LEN];
} CompactBackupHeader;
#pragma pack(pop)

typedef struct {
    wchar_t customFixtureDir[MAX_PATH];
    wchar_t customAppyaDir[MAX_PATH];
    bool lite; // Preserve the selected edition across repeated client scans.

    wchar_t appyaDir[MAX_PATH];
    wchar_t yandexDir[MAX_PATH];
    wchar_t exePath[MAX_PATH];
    wchar_t asarPath[MAX_PATH];
    wchar_t backupDir[MAX_PATH];
    wchar_t backupAsarPath[MAX_PATH];
    wchar_t modDir[MAX_PATH];
    wchar_t logsDir[MAX_PATH];
    wchar_t statePath[MAX_PATH];

    wchar_t appVersion[VERSION_STR_LEN];
    wchar_t modVersion[VERSION_STR_LEN];
    wchar_t modBuild[VERSION_STR_LEN];
    wchar_t installedEdition[VERSION_STR_LEN];
    bool clientUpdated;
    char originalSha256[SHA256_HEX_LEN];
    char currentSha256[SHA256_HEX_LEN];
    char patchedSha256[SHA256_HEX_LEN];

    bool isPatched;
    bool isHealthyPatched;
    bool isDamagedPatched;
    bool isSupported;
    bool isRunning;
    const CompatibilityDescriptor *matchedDesc;
    DynamicCompatibilityDescriptor dynamicDesc;
} AppYaEnvironment;

bool EnsureDirectoryRecursive(const wchar_t *path);
bool CalculateFileSha256(const wchar_t *filePath, char *hexOut);
bool CalculateBufferSha256(const void *data, size_t len, char *hexOut);
bool CheckElectronFuses(const wchar_t *exePath);
bool DetectYandexMusic(AppYaEnvironment *env);
bool ReadAsarPackageVersion(const wchar_t *asarPath, wchar_t *versionOut, size_t maxLen);
bool PatchExeHeaderHash(const wchar_t *exePath, const char *newHeaderHash, char *oldHashOut);
bool RestoreExeHeaderHash(const wchar_t *exePath, const char *originalHeaderHash);
bool DeriveCompatibilityDescriptor(const wchar_t *asarPath, DynamicCompatibilityDescriptor *dynOut);
bool CheckAsarIntegrityAndStatus(const wchar_t *asarPath, bool *isPatchedOut, bool *isHealthyOut, bool *isDamagedOut, bool *isSupportedOut, const CompatibilityDescriptor **descOut);
bool CreateAsarBackup(AppYaEnvironment *env);
bool PatchAsarAtomic(AppYaEnvironment *env);
bool RestoreAsarBackup(const AppYaEnvironment *env);
bool LoadState(AppYaEnvironment *env);
bool SaveStateAtomic(const AppYaEnvironment *env);

#endif // APPYA_PATCHER_H
