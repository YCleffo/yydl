#include "patcher.h"
#include "appya-version.h"
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <bcrypt.h>
#include <tlhelp32.h>
#include <shlobj.h>
#include <shlwapi.h>

#pragma comment(lib, "bcrypt.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "shell32.lib")
#pragma comment(lib, "shlwapi.lib")

// A process closed by the installer can release its file handles a moment
// later. Retry transient sharing and access errors instead of failing the
// first update attempt after the player exits.
static bool MoveFileWithRetry(const wchar_t *source, const wchar_t *target, DWORD flags) {
    for (int attempt = 0; attempt < 40; attempt++) {
        if (MoveFileExW(source, target, flags)) return true;
        DWORD error = GetLastError();
        if (error != ERROR_SHARING_VIOLATION && error != ERROR_ACCESS_DENIED &&
            error != ERROR_LOCK_VIOLATION) return false;
        Sleep(100);
    }
    return false;
}

static const char BOOTSTRAP_CODE[] =
    "try{const _fs=require(\"fs\"),_p=require(\"path\").join(process.env.LOCALAPPDATA||\"\",\"AppYa\",\"bootstrap.log\");_fs.appendFileSync(_p,\"bootstrap-enter\\n\");_fs.appendFileSync(_p,\"before-require\\n\");try{require(require(\"path\").join(process.env.LOCALAPPDATA||\"\",\"AppYa\",\"mod\",\"main.js\"));_fs.appendFileSync(_p,\"require-success\\n\");}catch(e){_fs.appendFileSync(_p,\"require-failed: \"+e.message+\"\\n\");}_fs.appendFileSync(_p,\"original-index-continue\\n\");}catch(_){}\n";

// Compatibility Descriptors (Requirement 2 & 48)
static const CompatibilityDescriptor SUPPORTED_VERSIONS[] = {
    {L"5.122.0",
        "58ac03a5fb4979b4c256b642a432fd1864a206cad513339ae247c27e522917d6",
        "1ea554ffaf5bb2e9388d5f1efdf5957efa36b6053ddfe3599dd3dd2c2c03fe54",
        "16f2f3015b9a5dc5cd48e5f6d4bc72208a01f16b36ab2285c5a9da2bf3cdf172",
        "90342d5034e5da1342cd5c04a04798ff87bfed7098c3bf41f283e9404d5f2aa0",
        L"index.js-bootstrap-v1"},
    {L"5.123.0",
        "f30213b77f6032a404d73013b66e989fe2fc8f4aaf302c0e572fec808a52aab2",
        "c385b4d6cf15890886d678eb12bea55456f8131cc1f5bd31d5d030c5622a4363",
        "16f2f3015b9a5dc5cd48e5f6d4bc72208a01f16b36ab2285c5a9da2bf3cdf172",
        "90342d5034e5da1342cd5c04a04798ff87bfed7098c3bf41f283e9404d5f2aa0",
        L"index.js-bootstrap-v1"},
    {L"5.123.4",
        "e47831595dcd9f514cdeb4e43ce13de250f12709068836df8ea4fc8cba525e7a",
        "c23bf1ed457fffe14de9e53db34aee53c6204796ec382b3f2d31b5e8d020d607",
        "e01adcf203aa601273cafee153a97798cd031e31eb76856ac10e5c57f5054fb8",
        "d8bd6ee481929f81710f7093aba080415263ec87f0b718ef205b4586f537a81e",
        L"index.js-bootstrap-v1"},
    {L"5.124.1",
        "7d0d9736dcc330fcfb20029e6bbe2ee8249dca850f82ed76f621852eb7823cc4",
        "67bb578c6df69e7f2c4ac48ef8e56696200d4b9f64ac58ee6e813e60309d0db1",
        "9dcae58bfc7b0648ae7a3471ec5214ac949ae73c3e56741365a2de5821e111cc",
        "1380d1e97835bba0042d5d85891af48563a5afabfb0d0adff3d353454a3cd4c7",
        L"index.js-bootstrap-v1"}};

static const size_t SUPPORTED_VERSIONS_COUNT = sizeof(SUPPORTED_VERSIONS) / sizeof(SUPPORTED_VERSIONS[0]);

bool EnsureDirectoryRecursive(const wchar_t *path) {
    if (!path || wcslen(path) == 0) return false;

    int res = SHCreateDirectoryExW(NULL, path, NULL);
    if (res == ERROR_SUCCESS || res == ERROR_ALREADY_EXISTS || res == ERROR_FILE_EXISTS) {
        return true;
    }

    wchar_t temp[MAX_PATH];
    wcsncpy(temp, path, MAX_PATH - 1);
    temp[MAX_PATH - 1] = L'\0';

    for (wchar_t *p = temp + 1; *p; p++) {
        if (*p == L'\\' || *p == L'/') {
            wchar_t sep = *p;
            *p = L'\0';
            CreateDirectoryW(temp, NULL);
            *p = sep;
        }
    }
    CreateDirectoryW(temp, NULL);

    DWORD attr = GetFileAttributesW(path);
    return (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY));
}

bool CalculateFileSha256(const wchar_t *filePath, char *hexOut) {
    if (!filePath || !hexOut) return false;

    HANDLE hFile = CreateFileW(filePath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return false;

    BCRYPT_ALG_HANDLE hAlg = NULL;
    BCRYPT_HASH_HANDLE hHash = NULL;
    bool success = false;

    if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA256_ALGORITHM, NULL, 0) == 0) {
        if (BCryptCreateHash(hAlg, &hHash, NULL, 0, NULL, 0, 0) == 0) {
            BYTE buffer[65536];
            DWORD bytesRead = 0;
            while (ReadFile(hFile, buffer, sizeof(buffer), &bytesRead, NULL) && bytesRead > 0) {
                BCryptHashData(hHash, buffer, bytesRead, 0);
            }
            BYTE hashBytes[32];
            if (BCryptFinishHash(hHash, hashBytes, sizeof(hashBytes), 0) == 0) {
                for (int i = 0; i < 32; i++) {
                    sprintf(hexOut + (i * 2), "%02x", hashBytes[i]);
                }
                hexOut[64] = '\0';
                success = true;
            }
            BCryptDestroyHash(hHash);
        }
        BCryptCloseAlgorithmProvider(hAlg, 0);
    }

    CloseHandle(hFile);
    return success;
}

bool CalculateBufferSha256(const void *data, size_t len, char *hexOut) {
    if (!data || !hexOut) return false;

    BCRYPT_ALG_HANDLE hAlg = NULL;
    BCRYPT_HASH_HANDLE hHash = NULL;
    bool success = false;

    if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA256_ALGORITHM, NULL, 0) == 0) {
        if (BCryptCreateHash(hAlg, &hHash, NULL, 0, NULL, 0, 0) == 0) {
            BCryptHashData(hHash, (PUCHAR)data, (ULONG)len, 0);
            BYTE hashBytes[32];
            if (BCryptFinishHash(hHash, hashBytes, sizeof(hashBytes), 0) == 0) {
                for (int i = 0; i < 32; i++) {
                    sprintf(hexOut + (i * 2), "%02x", hashBytes[i]);
                }
                hexOut[64] = '\0';
                success = true;
            }
            BCryptDestroyHash(hHash);
        }
        BCryptCloseAlgorithmProvider(hAlg, 0);
    }

    return success;
}

bool PatchExeHeaderHash(const wchar_t *exePath, const char *newHeaderHash, char *oldHashOut) {
    if (!exePath || wcslen(exePath) == 0) return false;

    DWORD desiredAccess = (newHeaderHash != NULL) ? (GENERIC_READ | GENERIC_WRITE) : GENERIC_READ;
    DWORD shareMode = (newHeaderHash != NULL) ? FILE_SHARE_READ : (FILE_SHARE_READ | FILE_SHARE_WRITE);
    DWORD pageProtect = (newHeaderHash != NULL) ? PAGE_READWRITE : PAGE_READONLY;
    DWORD mapAccess = (newHeaderHash != NULL) ? FILE_MAP_ALL_ACCESS : FILE_MAP_READ;

    HANDLE hFile = CreateFileW(exePath, desiredAccess, shareMode, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return false;

    LARGE_INTEGER fileSize;
    if (!GetFileSizeEx(hFile, &fileSize) || fileSize.QuadPart < 1024 * 1024) {
        CloseHandle(hFile);
        return false;
    }

    HANDLE hMap = CreateFileMappingW(hFile, NULL, pageProtect, 0, 0, NULL);
    if (!hMap) {
        CloseHandle(hFile);
        return false;
    }

    BYTE *pView = (BYTE *)MapViewOfFile(hMap, mapAccess, 0, 0, 0);
    if (!pView) {
        CloseHandle(hMap);
        CloseHandle(hFile);
        return false;
    }

    const char pattern[] = "\"resources\\\\app.asar\",\"alg\":\"SHA256\",\"value\":\"";
    size_t patternLen = strlen(pattern);
    bool found = false;

    for (size_t i = 0; i <= (size_t)fileSize.QuadPart - (patternLen + 64); i++) {
        if (pView[i] == '\"' && memcmp(pView + i, pattern, patternLen) == 0) {
            BYTE *hashPtr = pView + i + patternLen;
            if (oldHashOut) {
                memcpy(oldHashOut, hashPtr, 64);
                oldHashOut[64] = '\0';
            }
            if (newHeaderHash) {
                memcpy(hashPtr, newHeaderHash, 64);
            }
            found = true;
            break;
        }
    }

    UnmapViewOfFile(pView);
    CloseHandle(hMap);
    CloseHandle(hFile);
    return found;
}

bool RestoreExeHeaderHash(const wchar_t *exePath, const char *originalHeaderHash) {
    if (!exePath || wcslen(exePath) == 0 || !originalHeaderHash || strlen(originalHeaderHash) != 64) return false;

    HANDLE hFile = CreateFileW(exePath, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return true;

    LARGE_INTEGER fileSize;
    if (!GetFileSizeEx(hFile, &fileSize) || fileSize.QuadPart < 1024 * 1024) {
        CloseHandle(hFile);
        return true;
    }

    HANDLE hMap = CreateFileMappingW(hFile, NULL, PAGE_READWRITE, 0, 0, NULL);
    if (!hMap) {
        CloseHandle(hFile);
        return false;
    }

    BYTE *pView = (BYTE *)MapViewOfFile(hMap, FILE_MAP_ALL_ACCESS, 0, 0, 0);
    if (!pView) {
        CloseHandle(hMap);
        CloseHandle(hFile);
        return false;
    }

    const char pattern[] = "\"resources\\\\app.asar\",\"alg\":\"SHA256\",\"value\":\"";
    size_t patternLen = strlen(pattern);
    bool restored = false;

    for (size_t i = 0; i <= (size_t)fileSize.QuadPart - (patternLen + 64); i++) {
        if (pView[i] == '\"' && memcmp(pView + i, pattern, patternLen) == 0) {
            BYTE *hashPtr = pView + i + patternLen;
            memcpy(hashPtr, originalHeaderHash, 64);
            restored = true;
            break;
        }
    }

    UnmapViewOfFile(pView);
    CloseHandle(hMap);
    CloseHandle(hFile);
    return restored;
}

bool CheckElectronFuses(const wchar_t *exePath) {
    if (!exePath || wcslen(exePath) == 0) return true;
    HANDLE hFile = CreateFileW(exePath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return true;

    const char sentinel[] = "dL7pKGdnNz796PbbjQW5bGaO";
    size_t sentinelLen = strlen(sentinel);
    BYTE chunk[65536];
    DWORD bytesRead = 0;
    bool compatible = true;

    LARGE_INTEGER li;
    li.QuadPart = 0;
    SetFilePointerEx(hFile, li, NULL, FILE_BEGIN);

    while (ReadFile(hFile, chunk, sizeof(chunk), &bytesRead, NULL) && bytesRead > sentinelLen) {
        for (DWORD i = 0; i <= bytesRead - sentinelLen; i++) {
            if (memcmp(chunk + i, sentinel, sentinelLen) == 0) {
                LARGE_INTEGER liFuse;
                liFuse.QuadPart = li.QuadPart + i + 24;
                SetFilePointerEx(hFile, liFuse, NULL, FILE_BEGIN);
                BYTE fuseWire[16];
                DWORD r = 0;
                if (ReadFile(hFile, fuseWire, sizeof(fuseWire), &r, NULL) && r >= 8) {
                    if (fuseWire[1 + 4] == 0x91) { // enableEmbeddedAsarIntegrityValidation is enabled
                        LARGE_INTEGER fs;
                        if (!GetFileSizeEx(hFile, &fs) || fs.QuadPart < 1024 * 1024) {
                            compatible = false;
                        } else {
                            CloseHandle(hFile);
                            hFile = INVALID_HANDLE_VALUE;
                            char dummy[65];
                            if (!PatchExeHeaderHash(exePath, NULL, dummy)) {
                                compatible = false;
                            }
                        }
                    }
                }
                if (hFile != INVALID_HANDLE_VALUE) CloseHandle(hFile);
                return compatible;
            }
        }
        li.QuadPart += (bytesRead - sentinelLen);
        SetFilePointerEx(hFile, li, NULL, FILE_BEGIN);
    }

    CloseHandle(hFile);
    return true;
}

static char *FindRootIndexJs(char *headerJson, size_t jsonLen) {
    if (!headerJson) return NULL;
    size_t searchOffset = (jsonLen > 2500) ? (jsonLen - 2500) : 0;
    return strstr(headerJson + searchOffset, "\"index.js\":{");
}

static char *FindRootPackageJson(char *headerJson, size_t jsonLen) {
    if (!headerJson) return NULL;
    size_t searchOffset = (jsonLen > 2500) ? (jsonLen - 2500) : 0;
    return strstr(headerJson + searchOffset, "\"package.json\":{");
}

bool ReadAsarPackageVersion(const wchar_t *asarPath, wchar_t *versionOut, size_t maxLen) {
    if (!asarPath || !versionOut || maxLen == 0) return false;
    versionOut[0] = L'\0';

    HANDLE hFile = CreateFileW(asarPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return false;

    DWORD bytesRead = 0;
    UINT32 headerPrefix[4];
    if (!ReadFile(hFile, headerPrefix, 16, &bytesRead, NULL) || bytesRead != 16 || headerPrefix[0] != 4) {
        CloseHandle(hFile);
        return false;
    }

    UINT32 headerPayloadSize = headerPrefix[1];
    UINT32 jsonLen = headerPrefix[3];
    UINT32 baseDataOffset = 8 + headerPayloadSize;

    char *headerJson = (char *)malloc(jsonLen + 1);
    if (!headerJson) {
        CloseHandle(hFile);
        return false;
    }

    if (!ReadFile(hFile, headerJson, jsonLen, &bytesRead, NULL) || bytesRead != jsonLen) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }
    headerJson[jsonLen] = '\0';

    char *pkgEntry = FindRootPackageJson(headerJson, jsonLen);
    if (!pkgEntry) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    char *sizePtr = strstr(pkgEntry, "\"size\":");
    char *offsetPtr = strstr(pkgEntry, "\"offset\":\"");
    if (!sizePtr || !offsetPtr) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    UINT32 pkgSize = (UINT32)strtoul(sizePtr + 7, NULL, 10);
    UINT64 pkgOffset = _strtoui64(offsetPtr + 10, NULL, 10);

    if (pkgSize == 0 || pkgSize > 65536) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    char *pkgBuf = (char *)malloc(pkgSize + 1);
    if (!pkgBuf) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    LARGE_INTEGER li;
    li.QuadPart = baseDataOffset + pkgOffset;
    SetFilePointerEx(hFile, li, NULL, FILE_BEGIN);
    ReadFile(hFile, pkgBuf, pkgSize, &bytesRead, NULL);
    pkgBuf[pkgSize] = '\0';

    char *verPtr = strstr(pkgBuf, "\"version\"");
    bool found = false;
    if (verPtr) {
        verPtr = strchr(verPtr, ':');
        if (verPtr) {
            verPtr++;
            while (*verPtr == ' ' || *verPtr == '\t' || *verPtr == '\"') {
                if (*verPtr == '\"') {
                    verPtr++;
                    break;
                }
                verPtr++;
            }
            char *verEnd = strchr(verPtr, '\"');
            if (verEnd) {
                *verEnd = '\0';
                MultiByteToWideChar(CP_UTF8, 0, verPtr, -1, versionOut, (int)maxLen);
                found = true;
            }
        }
    }

    free(pkgBuf);
    free(headerJson);
    CloseHandle(hFile);
    return found;
}

static DynamicCompatibilityDescriptor s_lastDynamicDesc;

bool DeriveCompatibilityDescriptor(const wchar_t *asarPath, DynamicCompatibilityDescriptor *dyn) {
    if (!asarPath || !dyn) return false;

    HANDLE hFile = CreateFileW(asarPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return false;

    LARGE_INTEGER liFileSize;
    if (!GetFileSizeEx(hFile, &liFileSize) || liFileSize.QuadPart < 1024) {
        CloseHandle(hFile);
        return false;
    }
    UINT64 origFileSize = (UINT64)liFileSize.QuadPart;

    DWORD bytesRead = 0;
    UINT32 headerPrefix[4];
    if (!ReadFile(hFile, headerPrefix, 16, &bytesRead, NULL) || bytesRead != 16 || headerPrefix[0] != 4) {
        CloseHandle(hFile);
        return false;
    }

    UINT32 headerPayloadSize = headerPrefix[1];
    UINT32 jsonLen = headerPrefix[3];
    UINT32 baseDataOffset = 8 + headerPayloadSize;

    if (jsonLen == 0 || baseDataOffset < (16 + jsonLen) || origFileSize <= baseDataOffset) {
        CloseHandle(hFile);
        return false;
    }

    char *headerJson = (char *)malloc(jsonLen + 1);
    if (!headerJson) {
        CloseHandle(hFile);
        return false;
    }

    if (!ReadFile(hFile, headerJson, jsonLen, &bytesRead, NULL) || bytesRead != jsonLen) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }
    headerJson[jsonLen] = '\0';

    // 1. Read package.json version
    char *pkgEntry = FindRootPackageJson(headerJson, jsonLen);
    if (!pkgEntry) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    char *pkgSizePtr = strstr(pkgEntry, "\"size\":");
    char *pkgOffPtr = strstr(pkgEntry, "\"offset\":\"");
    if (!pkgSizePtr || !pkgOffPtr) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    UINT32 pkgSize = (UINT32)strtoul(pkgSizePtr + 7, NULL, 10);
    UINT64 pkgOffset = _strtoui64(pkgOffPtr + 10, NULL, 10);
    if (pkgSize == 0 || pkgSize > 65536) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    char *pkgBuf = (char *)malloc(pkgSize + 1);
    if (!pkgBuf) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    LARGE_INTEGER li;
    li.QuadPart = baseDataOffset + pkgOffset;
    SetFilePointerEx(hFile, li, NULL, FILE_BEGIN);
    ReadFile(hFile, pkgBuf, pkgSize, &bytesRead, NULL);
    pkgBuf[pkgSize] = '\0';

    dyn->appVersion[0] = L'\0';
    char *verPtr = strstr(pkgBuf, "\"version\"");
    if (verPtr) {
        verPtr = strchr(verPtr, ':');
        if (verPtr) {
            verPtr++;
            while (*verPtr == ' ' || *verPtr == '\t' || *verPtr == '\"') {
                if (*verPtr == '\"') {
                    verPtr++;
                    break;
                }
                verPtr++;
            }
            char *verEnd = strchr(verPtr, '\"');
            if (verEnd) {
                *verEnd = '\0';
                MultiByteToWideChar(CP_UTF8, 0, verPtr, -1, dyn->appVersion, VERSION_STR_LEN);
            }
        }
    }
    free(pkgBuf);

    if (wcslen(dyn->appVersion) == 0) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    // 2. Find root index.js
    char *indexEntry = FindRootIndexJs(headerJson, jsonLen);
    if (!indexEntry) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    char *sizePtr = strstr(indexEntry, "\"size\":");
    char *offsetPtr = strstr(indexEntry, "\"offset\":\"");
    if (!sizePtr || !offsetPtr) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    UINT32 origIndexSize = (UINT32)strtoul(sizePtr + 7, NULL, 10);
    UINT64 origIndexOffset = _strtoui64(offsetPtr + 10, NULL, 10);
    if (origIndexSize == 0 || origIndexOffset == 0) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    BYTE *origIndexData = (BYTE *)malloc(origIndexSize);
    if (!origIndexData) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    li.QuadPart = baseDataOffset + origIndexOffset;
    SetFilePointerEx(hFile, li, NULL, FILE_BEGIN);
    if (!ReadFile(hFile, origIndexData, origIndexSize, &bytesRead, NULL) || bytesRead != origIndexSize) {
        free(origIndexData);
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    // 3. Calculate originalIndexSha256
    CalculateBufferSha256(origIndexData, origIndexSize, dyn->originalIndexSha256);

    // 4. Construct patchedIndexData = BOOTSTRAP_CODE + origIndexData
    size_t bootstrapLen = strlen(BOOTSTRAP_CODE);
    UINT32 newIndexSize = origIndexSize + (UINT32)bootstrapLen;
    BYTE *patchedIndexData = (BYTE *)malloc(newIndexSize);
    if (!patchedIndexData) {
        free(origIndexData);
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }
    memcpy(patchedIndexData, BOOTSTRAP_CODE, bootstrapLen);
    memcpy(patchedIndexData + bootstrapLen, origIndexData, origIndexSize);
    free(origIndexData);

    // 5. Calculate patchedIndexSha256
    CalculateBufferSha256(patchedIndexData, newIndexSize, dyn->patchedIndexSha256);

    // 6. Form newHeaderJson (replace size, offset, integrity hash)
    UINT64 appendDataOffset = origFileSize - baseDataOffset;
    char *newHeaderJson = (char *)malloc(jsonLen + 1);
    if (!newHeaderJson) {
        free(patchedIndexData);
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }
    memcpy(newHeaderJson, headerJson, jsonLen);
    newHeaderJson[jsonLen] = '\0';

    char *newIndexEntry = FindRootIndexJs(newHeaderJson, jsonLen);
    if (!newIndexEntry) {
        free(newHeaderJson);
        free(patchedIndexData);
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    char origSizeStr[32], newSizeStr[32];
    sprintf(origSizeStr, "\"size\":%u", origIndexSize);
    sprintf(newSizeStr, "\"size\":%u", newIndexSize);
    char *sizePos = strstr(newIndexEntry, origSizeStr);
    if (sizePos && strlen(origSizeStr) == strlen(newSizeStr)) {
        memcpy(sizePos, newSizeStr, strlen(newSizeStr));
    } else {
        free(newHeaderJson);
        free(patchedIndexData);
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    char origOffStr[64], newOffStr[64];
    sprintf(origOffStr, "\"offset\":\"%llu\"", origIndexOffset);
    sprintf(newOffStr, "\"offset\":\"%llu\"", appendDataOffset);
    char *offPos = strstr(newIndexEntry, origOffStr);
    if (offPos && strlen(origOffStr) == strlen(newOffStr)) {
        memcpy(offPos, newOffStr, strlen(newOffStr));
    } else {
        free(newHeaderJson);
        free(patchedIndexData);
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    // Replace originalIndexSha256 occurrences in root index entry
    char *hashOccur = strstr(newIndexEntry, dyn->originalIndexSha256);
    while (hashOccur) {
        memcpy(hashOccur, dyn->patchedIndexSha256, 64);
        hashOccur = strstr(hashOccur + 64, dyn->originalIndexSha256);
    }

    CalculateBufferSha256(newHeaderJson, jsonLen, dyn->patchedHeaderSha256);

    // 7. Calculate patchedAsarSha256 by streaming through BCrypt
    BCRYPT_ALG_HANDLE hAlg = NULL;
    BCRYPT_HASH_HANDLE hHash = NULL;
    bool hashOk = false;

    if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA256_ALGORITHM, NULL, 0) == 0) {
        if (BCryptCreateHash(hAlg, &hHash, NULL, 0, NULL, 0, 0) == 0) {
            BCryptHashData(hHash, (PUCHAR)headerPrefix, 16, 0);
            BCryptHashData(hHash, (PUCHAR)newHeaderJson, jsonLen, 0);
            if (baseDataOffset > (16 + jsonLen)) {
                BYTE zeroPad[16] = {0};
                UINT32 padBytes = baseDataOffset - (16 + jsonLen);
                while (padBytes > 0) {
                    DWORD cur = (padBytes > sizeof(zeroPad)) ? sizeof(zeroPad) : padBytes;
                    BCryptHashData(hHash, zeroPad, cur, 0);
                    padBytes -= cur;
                }
            }
            li.QuadPart = baseDataOffset;
            SetFilePointerEx(hFile, li, NULL, FILE_BEGIN);
            BYTE chunk[65536];
            UINT64 remaining = origFileSize - baseDataOffset;
            bool readFailed = false;
            while (remaining > 0) {
                DWORD toRead = (remaining > sizeof(chunk)) ? sizeof(chunk) : (DWORD)remaining;
                if (!ReadFile(hFile, chunk, toRead, &bytesRead, NULL) || bytesRead == 0) {
                    readFailed = true;
                    break;
                }
                BCryptHashData(hHash, chunk, bytesRead, 0);
                remaining -= bytesRead;
            }

            if (!readFailed) {
                BCryptHashData(hHash, patchedIndexData, newIndexSize, 0);
                BYTE hashBytes[32];
                if (BCryptFinishHash(hHash, hashBytes, sizeof(hashBytes), 0) == 0) {
                    for (int i = 0; i < 32; i++) {
                        sprintf(dyn->patchedAsarSha256 + (i * 2), "%02x", hashBytes[i]);
                    }
                    dyn->patchedAsarSha256[64] = '\0';
                    hashOk = true;
                }
            }
            BCryptDestroyHash(hHash);
        }
        BCryptCloseAlgorithmProvider(hAlg, 0);
    }

    free(headerJson);
    free(newHeaderJson);
    free(patchedIndexData);
    CloseHandle(hFile);

    if (!hashOk) return false;

    CalculateFileSha256(asarPath, dyn->originalAsarSha256);

    wcscpy(dyn->patchStrategy, L"index.js-bootstrap-v1");
    dyn->desc.appVersion = dyn->appVersion;
    dyn->desc.originalAsarSha256 = dyn->originalAsarSha256;
    dyn->desc.patchedAsarSha256 = dyn->patchedAsarSha256;
    dyn->desc.originalIndexSha256 = dyn->originalIndexSha256;
    dyn->desc.patchedIndexSha256 = dyn->patchedIndexSha256;
    dyn->desc.patchStrategy = dyn->patchStrategy;

    return true;
}

bool CheckAsarIntegrityAndStatus(const wchar_t *asarPath, bool *isPatchedOut, bool *isHealthyOut, bool *isDamagedOut, bool *isSupportedOut, const CompatibilityDescriptor **descOut) {
    if (isPatchedOut) *isPatchedOut = false;
    if (isHealthyOut) *isHealthyOut = false;
    if (isDamagedOut) *isDamagedOut = false;
    if (isSupportedOut) *isSupportedOut = false;
    if (descOut) *descOut = NULL;

    HANDLE hFile = CreateFileW(asarPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hFile == INVALID_HANDLE_VALUE) return false;

    DWORD bytesRead = 0;
    UINT32 headerPrefix[4];
    if (!ReadFile(hFile, headerPrefix, 16, &bytesRead, NULL) || bytesRead != 16 || headerPrefix[0] != 4) {
        CloseHandle(hFile);
        return false;
    }

    UINT32 headerPayloadSize = headerPrefix[1];
    UINT32 jsonLen = headerPrefix[3];
    UINT32 baseDataOffset = 8 + headerPayloadSize;

    char *headerJson = (char *)malloc(jsonLen + 1);
    if (!headerJson) {
        CloseHandle(hFile);
        return false;
    }

    if (!ReadFile(hFile, headerJson, jsonLen, &bytesRead, NULL) || bytesRead != jsonLen) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }
    headerJson[jsonLen] = '\0';

    char *indexEntry = FindRootIndexJs(headerJson, jsonLen);
    if (!indexEntry) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }

    char *offsetPtr = strstr(indexEntry, "\"offset\":\"");
    if (!offsetPtr) {
        free(headerJson);
        CloseHandle(hFile);
        return false;
    }
    UINT64 indexOffset = _strtoui64(offsetPtr + 10, NULL, 10);

    LARGE_INTEGER li;
    li.QuadPart = baseDataOffset + indexOffset;
    SetFilePointerEx(hFile, li, NULL, FILE_BEGIN);

    char indexHead[256];
    memset(indexHead, 0, sizeof(indexHead));
    ReadFile(hFile, indexHead, 200, &bytesRead, NULL);

    bool hasBootstrap = (strstr(indexHead, "[AppYa/bootstrap]") != NULL || strstr(indexHead, "AppYa") != NULL);
    if (isPatchedOut) *isPatchedOut = hasBootstrap;

    char indexIntegrityHash[SHA256_HEX_LEN] = {0};
    char *integPtr = strstr(indexEntry, "\"integrity\":{");
    if (integPtr) {
        char *hashPtr = strstr(integPtr, "\"hash\":\"");
        if (hashPtr) {
            hashPtr += 8;
            char *hashEnd = strchr(hashPtr, '\"');
            if (hashEnd && (hashEnd - hashPtr) < SHA256_HEX_LEN) {
                strncpy(indexIntegrityHash, hashPtr, hashEnd - hashPtr);
                indexIntegrityHash[hashEnd - hashPtr] = '\0';
            }
        }
    }

    CloseHandle(hFile);
    free(headerJson);

    wchar_t version[VERSION_STR_LEN];
    bool hasVersion = ReadAsarPackageVersion(asarPath, version, VERSION_STR_LEN);

    char asarHash[SHA256_HEX_LEN];
    CalculateFileSha256(asarPath, asarHash);

    // Match with known supported descriptors
    for (size_t i = 0; i < SUPPORTED_VERSIONS_COUNT; i++) {
        const CompatibilityDescriptor *desc = &SUPPORTED_VERSIONS[i];

        if (hasVersion && wcscmp(version, desc->appVersion) == 0) {
            if (descOut) *descOut = desc;

            if (!hasBootstrap) {
                if (_stricmp(asarHash, desc->originalAsarSha256) == 0) {
                    if (isSupportedOut) *isSupportedOut = true;
                    return true;
                }
            } else {
                // Has bootstrap: STRICT VALIDATION (Requirement 3)
                bool asarMatch = (_stricmp(asarHash, desc->patchedAsarSha256) == 0);
                bool indexMatch = (strlen(indexIntegrityHash) == 0 || _stricmp(indexIntegrityHash, desc->patchedIndexSha256) == 0);

                if (asarMatch && indexMatch) {
                    if (isSupportedOut) *isSupportedOut = true;
                    if (isHealthyOut) *isHealthyOut = true;
                    if (isDamagedOut) *isDamagedOut = false;
                    return true;
                } else {
                    // Damaged patched ASAR
                    if (isSupportedOut) *isSupportedOut = true;
                    if (isHealthyOut) *isHealthyOut = false;
                    if (isDamagedOut) *isDamagedOut = true;
                    return true;
                }
            }
        }
    }

    // Dynamic derivation fallback for new / unlisted versions
    if (!hasBootstrap) {
        if (DeriveCompatibilityDescriptor(asarPath, &s_lastDynamicDesc)) {
            if (descOut) *descOut = &s_lastDynamicDesc.desc;
            if (isSupportedOut) *isSupportedOut = true;
            if (isHealthyOut) *isHealthyOut = false;
            if (isDamagedOut) *isDamagedOut = false;
            return true;
        }
    } else {
        // Has bootstrap but version not in static table: check against dynamic descriptor
        if (s_lastDynamicDesc.desc.appVersion && wcscmp(version, s_lastDynamicDesc.appVersion) == 0) {
            bool asarMatch = (_stricmp(asarHash, s_lastDynamicDesc.patchedAsarSha256) == 0);
            bool indexMatch = (strlen(indexIntegrityHash) == 0 || _stricmp(indexIntegrityHash, s_lastDynamicDesc.patchedIndexSha256) == 0);
            if (descOut) *descOut = &s_lastDynamicDesc.desc;
            if (isSupportedOut) *isSupportedOut = true;
            if (asarMatch && indexMatch) {
                if (isHealthyOut) *isHealthyOut = true;
                if (isDamagedOut) *isDamagedOut = false;
            } else {
                if (isHealthyOut) *isHealthyOut = false;
                if (isDamagedOut) *isDamagedOut = true;
            }
            return true;
        } else {
            // New process run: valid bootstrap detected in unlisted / dynamic version
            if (isSupportedOut) *isSupportedOut = true;
            if (isHealthyOut) *isHealthyOut = true;
            if (isDamagedOut) *isDamagedOut = false;
            return true;
        }
    }

    if (isSupportedOut) *isSupportedOut = false;
    return false;
}

static bool ExistingFile(const wchar_t *path) {
    DWORD attr = GetFileAttributesW(path);
    return attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY);
}

bool DetectYandexMusic(AppYaEnvironment *env) {
    if (!env) return false;
    // Only the two caller-provided directory overrides survive a rescan.
    memset(&env->appyaDir, 0, sizeof(*env) - offsetof(AppYaEnvironment, appyaDir));

    // 1. Determine AppYa working directory
    if (wcslen(env->customAppyaDir) > 0) {
        wcsncpy(env->appyaDir, env->customAppyaDir, MAX_PATH);
    } else {
        wchar_t localAppData[MAX_PATH];
        if (FAILED(SHGetFolderPathW(NULL, CSIDL_LOCAL_APPDATA, NULL, 0, localAppData))) {
            GetEnvironmentVariableW(L"LOCALAPPDATA", localAppData, MAX_PATH);
        }
        swprintf(env->appyaDir, MAX_PATH, L"%s\\AppYa", localAppData);
    }

    swprintf(env->backupDir, MAX_PATH, L"%s\\backup", env->appyaDir);
    swprintf(env->modDir, MAX_PATH, L"%s\\mod", env->appyaDir);
    swprintf(env->logsDir, MAX_PATH, L"%s\\logs", env->appyaDir);
    swprintf(env->statePath, MAX_PATH, L"%s\\state.json", env->appyaDir);

    EnsureDirectoryRecursive(env->appyaDir);
    EnsureDirectoryRecursive(env->backupDir);
    EnsureDirectoryRecursive(env->modDir);
    EnsureDirectoryRecursive(env->logsDir);

    // 2. Determine Yandex Music paths
    if (wcslen(env->customFixtureDir) > 0) {
        wcsncpy(env->yandexDir, env->customFixtureDir, MAX_PATH);
        swprintf(env->exePath, MAX_PATH, L"%s\\Яндекс Музыка.exe", env->yandexDir);
        swprintf(env->asarPath, MAX_PATH, L"%s\\resources\\app.asar", env->yandexDir);
    } else {
        wchar_t candidateDirs[8][MAX_PATH];
        int dirCount = 0;

        wchar_t localAppData[MAX_PATH];
        if (GetEnvironmentVariableW(L"LOCALAPPDATA", localAppData, MAX_PATH) > 0) {
            swprintf(candidateDirs[dirCount++], MAX_PATH, L"%s\\Programs\\YandexMusic", localAppData);
            swprintf(candidateDirs[dirCount++], MAX_PATH, L"%s\\YandexMusic", localAppData);
        }

        wchar_t progFiles[MAX_PATH];
        if (GetEnvironmentVariableW(L"ProgramFiles", progFiles, MAX_PATH) > 0) {
            swprintf(candidateDirs[dirCount++], MAX_PATH, L"%s\\YandexMusic", progFiles);
        }

        wchar_t progFilesX86[MAX_PATH];
        if (GetEnvironmentVariableW(L"ProgramFiles(x86)", progFilesX86, MAX_PATH) > 0) {
            swprintf(candidateDirs[dirCount++], MAX_PATH, L"%s\\YandexMusic", progFilesX86);
        }

        HKEY hives[2] = {HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        const wchar_t *subkeys[2] = {
            L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\yandexmusic",
            L"Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\yandexmusic"
        };
        for (int h = 0; h < 2; h++) {
            for (int s = 0; s < 2; s++) {
                HKEY hKey;
                if (RegOpenKeyExW(hives[h], subkeys[s], 0, KEY_READ, &hKey) == ERROR_SUCCESS) {
                    wchar_t regDir[MAX_PATH];
                    DWORD type = 0, size = sizeof(regDir);
                    if (RegQueryValueExW(hKey, L"InstallLocation", NULL, &type, (LPBYTE)regDir, &size) == ERROR_SUCCESS && size > sizeof(wchar_t)) {
                        if (dirCount < 8) {
                            wcsncpy(candidateDirs[dirCount++], regDir, MAX_PATH);
                        }
                    }
                    RegCloseKey(hKey);
                }
            }
        }

        bool found = false;
        for (int i = 0; i < dirCount; i++) {
            wchar_t candidateAsar[MAX_PATH];
            swprintf(candidateAsar, MAX_PATH, L"%s\\resources\\app.asar", candidateDirs[i]);
            if (!ExistingFile(candidateAsar)) continue;

            const wchar_t *exeNames[] = { L"Яндекс Музыка.exe", L"YandexMusic.exe" };
            for (int e = 0; e < 2; e++) {
                wchar_t candidateExe[MAX_PATH];
                swprintf(candidateExe, MAX_PATH, L"%s\\%s", candidateDirs[i], exeNames[e]);
                if (ExistingFile(candidateExe)) {
                    wcscpy(env->exePath, candidateExe);
                    wcscpy(env->yandexDir, candidateDirs[i]);
                    wcscpy(env->asarPath, candidateAsar);
                    found = true;
                    break;
                }
            }
            if (found) break;

            // An uninstalled client can leave resources behind. Keep looking.
        }
    }

    if (!ExistingFile(env->asarPath) || !ExistingFile(env->exePath)) {
        return false;
    }

    // Check Electron Fuses (Requirement 5)
    if (wcslen(env->exePath) > 0 && !CheckElectronFuses(env->exePath)) {
        env->isSupported = false;
        return false;
    }

    // 3. Read ACTUAL disk package version & status (Requirement 4)
    ReadAsarPackageVersion(env->asarPath, env->appVersion, VERSION_STR_LEN);
    CalculateFileSha256(env->asarPath, env->currentSha256);

    CheckAsarIntegrityAndStatus(env->asarPath, &env->isPatched, &env->isHealthyPatched, &env->isDamagedPatched, &env->isSupported, &env->matchedDesc);

    if (env->matchedDesc == &s_lastDynamicDesc.desc) {
        memcpy(&env->dynamicDesc, &s_lastDynamicDesc, sizeof(DynamicCompatibilityDescriptor));
        env->dynamicDesc.desc.appVersion = env->dynamicDesc.appVersion;
        env->dynamicDesc.desc.originalAsarSha256 = env->dynamicDesc.originalAsarSha256;
        env->dynamicDesc.desc.patchedAsarSha256 = env->dynamicDesc.patchedAsarSha256;
        env->dynamicDesc.desc.originalIndexSha256 = env->dynamicDesc.originalIndexSha256;
        env->dynamicDesc.desc.patchedIndexSha256 = env->dynamicDesc.patchedIndexSha256;
        env->dynamicDesc.desc.patchStrategy = env->dynamicDesc.patchStrategy;
        env->matchedDesc = &env->dynamicDesc.desc;
    }

    // 4. Construct Version-Aware Compact Backup Path (Requirement 3, 6, 49)
    const char *origHashForName = env->currentSha256;
    if (env->isPatched && env->matchedDesc) {
        origHashForName = env->matchedDesc->originalAsarSha256;
    }
    swprintf(env->backupAsarPath, MAX_PATH, L"%s\\app.asar.%s.%S.bak", env->backupDir, env->appVersion, origHashForName);

    // Fallback search for backup (compact .bak first, then wildcard, then legacy .original)
    if (GetFileAttributesW(env->backupAsarPath) == INVALID_FILE_ATTRIBUTES) {
        wchar_t searchPattern[MAX_PATH];
        swprintf(searchPattern, MAX_PATH, L"%s\\app.asar.%s.*.bak", env->backupDir, env->appVersion);
        WIN32_FIND_DATAW wfd;
        HANDLE hFind = FindFirstFileW(searchPattern, &wfd);
        if (hFind != INVALID_HANDLE_VALUE) {
            swprintf(env->backupAsarPath, MAX_PATH, L"%s\\%s", env->backupDir, wfd.cFileName);
            FindClose(hFind);
        } else {
            swprintf(searchPattern, MAX_PATH, L"%s\\app.asar.*.bak", env->backupDir);
            hFind = FindFirstFileW(searchPattern, &wfd);
            if (hFind != INVALID_HANDLE_VALUE) {
                swprintf(env->backupAsarPath, MAX_PATH, L"%s\\%s", env->backupDir, wfd.cFileName);
                FindClose(hFind);
            } else {
                wchar_t legacyFull[MAX_PATH];
                swprintf(legacyFull, MAX_PATH, L"%s\\app.asar.%s.%S.original", env->backupDir, env->appVersion, origHashForName);
                if (GetFileAttributesW(legacyFull) != INVALID_FILE_ATTRIBUTES) {
                    wcscpy(env->backupAsarPath, legacyFull);
                } else {
                    wchar_t legacyStatic[MAX_PATH];
                    swprintf(legacyStatic, MAX_PATH, L"%s\\app.asar.original", env->backupDir);
                    if (GetFileAttributesW(legacyStatic) != INVALID_FILE_ATTRIBUTES) {
                        wcscpy(env->backupAsarPath, legacyStatic);
                    }
                }
            }
        }
    }

    if (GetFileAttributesW(env->backupAsarPath) != INVALID_FILE_ATTRIBUTES) {
        CalculateFileSha256(env->backupAsarPath, env->originalSha256);
    }

    // 5. Load State (without overwriting actual disk version/hash)
    LoadState(env);

    return true;
}

bool CreateAsarBackup(AppYaEnvironment *env) {
    if (!env || wcslen(env->asarPath) == 0) return false;

    EnsureDirectoryRecursive(env->backupDir);

    swprintf(env->backupAsarPath, MAX_PATH, L"%s\\app.asar.%s.%S.bak", env->backupDir, env->appVersion, env->currentSha256);

    // If backup already exists and matches, reuse
    if (GetFileAttributesW(env->backupAsarPath) != INVALID_FILE_ATTRIBUTES) {
        HANDLE hBak = CreateFileW(env->backupAsarPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
        if (hBak != INVALID_HANDLE_VALUE) {
            CompactBackupHeader hdr;
            DWORD r = 0;
            if (ReadFile(hBak, &hdr, sizeof(hdr), &r, NULL) && r == sizeof(hdr)) {
                if (memcmp(hdr.magic, COMPACT_BACKUP_MAGIC, 8) == 0 && _stricmp(hdr.originalSha256, env->currentSha256) == 0) {
                    strncpy(env->originalSha256, hdr.originalSha256, SHA256_HEX_LEN);
                    CloseHandle(hBak);
                    return true;
                }
            }
            CloseHandle(hBak);
        }
    }

    HANDLE hIn = CreateFileW(env->asarPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hIn == INVALID_HANDLE_VALUE) return false;

    DWORD bytesRead = 0;
    UINT32 headerPrefix[4];
    if (!ReadFile(hIn, headerPrefix, 16, &bytesRead, NULL) || bytesRead != 16 || headerPrefix[0] != 4) {
        CloseHandle(hIn);
        return false;
    }

    UINT32 origHeaderPayload = headerPrefix[1];
    UINT32 origJsonLen = headerPrefix[3];
    UINT32 origHeaderSize = 8 + origHeaderPayload;

    BYTE *origHeaderBytes = (BYTE *)malloc(origHeaderSize);
    if (!origHeaderBytes) {
        CloseHandle(hIn);
        return false;
    }

    LARGE_INTEGER liZero;
    liZero.QuadPart = 0;
    SetFilePointerEx(hIn, liZero, NULL, FILE_BEGIN);
    if (!ReadFile(hIn, origHeaderBytes, origHeaderSize, &bytesRead, NULL) || bytesRead != origHeaderSize) {
        free(origHeaderBytes);
        CloseHandle(hIn);
        return false;
    }

    char *jsonStr = (char *)malloc(origJsonLen + 1);
    if (!jsonStr) {
        free(origHeaderBytes);
        CloseHandle(hIn);
        return false;
    }
    memcpy(jsonStr, origHeaderBytes + 16, origJsonLen);
    jsonStr[origJsonLen] = '\0';

    char *idxEntry = FindRootIndexJs(jsonStr, origJsonLen);
    UINT64 origIndexOffset = 0;
    if (idxEntry) {
        char *offsetPtr = strstr(idxEntry, "\"offset\":\"");
        if (offsetPtr) {
            origIndexOffset = _strtoui64(offsetPtr + 10, NULL, 10);
        }
    }
    free(jsonStr);

    LARGE_INTEGER liSize;
    GetFileSizeEx(hIn, &liSize);
    UINT64 origFileSize = (UINT64)liSize.QuadPart;
    CloseHandle(hIn);

    if (origIndexOffset == 0) {
        free(origHeaderBytes);
        return false;
    }

    char origExeHash[SHA256_HEX_LEN] = {0};
    if (wcslen(env->exePath) > 0) {
        PatchExeHeaderHash(env->exePath, NULL, origExeHash);
    }

    // Build CompactBackupHeader
    CompactBackupHeader hdr;
    memset(&hdr, 0, sizeof(hdr));
    memcpy(hdr.magic, COMPACT_BACKUP_MAGIC, 8);
    hdr.version = 2;
    strncpy(hdr.originalSha256, env->currentSha256, SHA256_HEX_LEN);
    if (env->matchedDesc) {
        strncpy(hdr.originalIndexSha, env->matchedDesc->originalIndexSha256, SHA256_HEX_LEN);
    }
    hdr.origHeaderSize = origHeaderSize;
    hdr.origIndexOffset = origIndexOffset;
    hdr.bootstrapDelta = (UINT32)strlen(BOOTSTRAP_CODE);
    hdr.originalFileSize = origFileSize;
    strncpy(hdr.originalExeHash, origExeHash, SHA256_HEX_LEN);

    // Write Compact Backup File: CompactBackupHeader + origHeaderBytes (~555 KB)
    HANDLE hOut = CreateFileW(env->backupAsarPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hOut == INVALID_HANDLE_VALUE) {
        free(origHeaderBytes);
        return false;
    }

    DWORD written = 0;
    WriteFile(hOut, &hdr, sizeof(hdr), &written, NULL);
    WriteFile(hOut, origHeaderBytes, origHeaderSize, &written, NULL);
    FlushFileBuffers(hOut);
    CloseHandle(hOut);
    free(origHeaderBytes);

    strncpy(env->originalSha256, env->currentSha256, SHA256_HEX_LEN);
    return true;
}

bool PatchAsarAtomic(AppYaEnvironment *env) {
    if (!env || wcslen(env->asarPath) == 0) return false;

    const CompatibilityDescriptor *desc = env->matchedDesc;
    if (!desc) {
        return false;
    }

    // 1. Create and verify version/hash-aware backup before touching asar
    if (!CreateAsarBackup(env)) {
        return false;
    }

    HANDLE hIn = CreateFileW(env->asarPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hIn == INVALID_HANDLE_VALUE) return false;

    DWORD bytesRead = 0, bytesWritten = 0;
    UINT32 headerPrefix[4];
    if (!ReadFile(hIn, headerPrefix, 16, &bytesRead, NULL) || bytesRead != 16) {
        CloseHandle(hIn);
        return false;
    }

    UINT32 origHeaderPayload = headerPrefix[1];
    UINT32 origJsonLen = headerPrefix[3];
    UINT32 origBaseOffset = 8 + origHeaderPayload;

    char *headerJson = (char *)malloc(origJsonLen + 1);
    if (!headerJson) {
        CloseHandle(hIn);
        return false;
    }

    if (!ReadFile(hIn, headerJson, origJsonLen, &bytesRead, NULL) || bytesRead != origJsonLen) {
        free(headerJson);
        CloseHandle(hIn);
        return false;
    }
    headerJson[origJsonLen] = '\0';

    char *idxEntry = FindRootIndexJs(headerJson, origJsonLen);
    if (!idxEntry) {
        free(headerJson);
        CloseHandle(hIn);
        return false;
    }

    char *sizePtr = strstr(idxEntry, "\"size\":");
    char *offsetPtr = strstr(idxEntry, "\"offset\":\"");
    if (!sizePtr || !offsetPtr) {
        free(headerJson);
        CloseHandle(hIn);
        return false;
    }

    UINT32 origIndexSize = (UINT32)strtoul(sizePtr + 7, NULL, 10);
    UINT64 origIndexOffset = _strtoui64(offsetPtr + 10, NULL, 10);

    LARGE_INTEGER liFileSize;
    GetFileSizeEx(hIn, &liFileSize);
    UINT64 origFileSize = (UINT64)liFileSize.QuadPart;
    UINT64 appendDataOffset = origFileSize - origBaseOffset;

    size_t delta = strlen(BOOTSTRAP_CODE);
    UINT32 newIndexSize = origIndexSize + (UINT32)delta;

    // Read original index.js data to append with bootstrap
    BYTE *origIndexData = (BYTE *)malloc(origIndexSize);
    if (!origIndexData) {
        free(headerJson);
        CloseHandle(hIn);
        return false;
    }

    LARGE_INTEGER liIdx;
    liIdx.QuadPart = origBaseOffset + origIndexOffset;
    SetFilePointerEx(hIn, liIdx, NULL, FILE_BEGIN);
    ReadFile(hIn, origIndexData, origIndexSize, &bytesRead, NULL);

    BYTE *patchedIndexData = (BYTE *)malloc(newIndexSize);
    memcpy(patchedIndexData, BOOTSTRAP_CODE, delta);
    memcpy(patchedIndexData + delta, origIndexData, origIndexSize);

    char patchedIndexSha256[SHA256_HEX_LEN];
    CalculateBufferSha256(patchedIndexData, newIndexSize, patchedIndexSha256);
    free(origIndexData);

    char *newHeaderJson = (char *)malloc(origJsonLen + 1);
    if (!newHeaderJson) {
        free(headerJson);
        free(patchedIndexData);
        CloseHandle(hIn);
        return false;
    }
    memcpy(newHeaderJson, headerJson, origJsonLen);
    newHeaderJson[origJsonLen] = '\0';

    char *newIdxEntry = FindRootIndexJs(newHeaderJson, origJsonLen);
    if (!newIdxEntry) {
        free(headerJson);
        free(newHeaderJson);
        free(patchedIndexData);
        CloseHandle(hIn);
        return false;
    }

    char origSizeStr[32], newSizeStr[32];
    sprintf(origSizeStr, "\"size\":%u", origIndexSize);
    sprintf(newSizeStr, "\"size\":%u", newIndexSize);
    char *sizePos = strstr(newIdxEntry, origSizeStr);
    if (sizePos) {
        memcpy(sizePos, newSizeStr, strlen(newSizeStr));
    }

    char origOffStr[64], newOffStr[64];
    sprintf(origOffStr, "\"offset\":\"%llu\"", origIndexOffset);
    sprintf(newOffStr, "\"offset\":\"%llu\"", appendDataOffset);
    char *offPos = strstr(newIdxEntry, origOffStr);
    if (offPos) {
        memcpy(offPos, newOffStr, strlen(newOffStr));
    }

    // Update integrity hash for root index.js
    if (desc && desc->originalIndexSha256) {
        char *hashOccur = strstr(newIdxEntry, desc->originalIndexSha256);
        while (hashOccur) {
            memcpy(hashOccur, patchedIndexSha256, 64);
            hashOccur = strstr(hashOccur + 64, desc->originalIndexSha256);
        }
    }

    char newHeaderHash[SHA256_HEX_LEN];
    CalculateBufferSha256(newHeaderJson, origJsonLen, newHeaderHash);

    wchar_t tempPath[MAX_PATH];
    swprintf(tempPath, MAX_PATH, L"%s.appya.tmp", env->asarPath);

    HANDLE hOut = CreateFileW(tempPath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hOut == INVALID_HANDLE_VALUE) {
        free(headerJson);
        free(newHeaderJson);
        free(patchedIndexData);
        CloseHandle(hIn);
        return false;
    }

    // Write original prefix, exact newHeaderJson, and any padding
    WriteFile(hOut, headerPrefix, 16, &bytesWritten, NULL);
    WriteFile(hOut, newHeaderJson, origJsonLen, &bytesWritten, NULL);
    if (origBaseOffset > (16 + origJsonLen)) {
        BYTE padBytes[4] = {0, 0, 0, 0};
        WriteFile(hOut, padBytes, origBaseOffset - (16 + origJsonLen), &bytesWritten, NULL);
    }

    // Stream ENTIRE original data section (all 2,156 other files untouched!)
    LARGE_INTEGER li;
    li.QuadPart = origBaseOffset;
    SetFilePointerEx(hIn, li, NULL, FILE_BEGIN);

    BYTE chunk[65536];
    UINT64 dataSectionLeft = origFileSize - origBaseOffset;
    while (dataSectionLeft > 0) {
        DWORD toRead = (dataSectionLeft > sizeof(chunk)) ? sizeof(chunk) : (DWORD)dataSectionLeft;
        if (!ReadFile(hIn, chunk, toRead, &bytesRead, NULL) || bytesRead == 0) break;
        WriteFile(hOut, chunk, bytesRead, &bytesWritten, NULL);
        dataSectionLeft -= bytesRead;
    }

    // Append patchedIndexData at EOF!
    WriteFile(hOut, patchedIndexData, newIndexSize, &bytesWritten, NULL);

    free(headerJson);
    free(newHeaderJson);
    free(patchedIndexData);
    CloseHandle(hIn);

    FlushFileBuffers(hOut);
    CloseHandle(hOut);

    bool tempPatched = false, tempHealthy = false, tempDamaged = false, tempSupported = false;
    const CompatibilityDescriptor *tempDesc = NULL;
    if (!CheckAsarIntegrityAndStatus(tempPath, &tempPatched, &tempHealthy, &tempDamaged, &tempSupported, &tempDesc) || !tempPatched || !tempHealthy) {
        DeleteFileW(tempPath);
        return false;
    }

    CalculateFileSha256(tempPath, env->patchedSha256);

    if (!MoveFileWithRetry(tempPath, env->asarPath, MOVEFILE_REPLACE_EXISTING)) {
        DeleteFileW(tempPath);
        return false;
    }

    char finalHash[SHA256_HEX_LEN];
    CalculateFileSha256(env->asarPath, finalHash);
    if (strcmp(finalHash, env->patchedSha256) != 0) {
        RestoreAsarBackup(env);
        return false;
    }

    // Synchronize embedded hash in executable
    if (wcslen(env->exePath) > 0) {
        PatchExeHeaderHash(env->exePath, newHeaderHash, NULL);
    }

    env->isPatched = true;
    env->isHealthyPatched = true;
    env->isDamagedPatched = false;
    strncpy(env->currentSha256, finalHash, SHA256_HEX_LEN);
    SaveStateAtomic(env);

    return true;
}

bool RestoreAsarBackup(const AppYaEnvironment *env) {
    if (!env || wcslen(env->backupAsarPath) == 0 || wcslen(env->asarPath) == 0) return false;
    if (GetFileAttributesW(env->backupAsarPath) == INVALID_FILE_ATTRIBUTES) return false;

    HANDLE hBak = CreateFileW(env->backupAsarPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (hBak == INVALID_HANDLE_VALUE) return false;

    DWORD bytesRead = 0, bytesWritten = 0;
    char checkMagic[8];
    if (!ReadFile(hBak, checkMagic, 8, &bytesRead, NULL) || bytesRead != 8) {
        CloseHandle(hBak);
        return false;
    }

    LARGE_INTEGER liZero;
    liZero.QuadPart = 0;
    SetFilePointerEx(hBak, liZero, NULL, FILE_BEGIN);

    wchar_t restoreTemp[MAX_PATH];
    swprintf(restoreTemp, MAX_PATH, L"%s.appya.restore.tmp", env->asarPath);

    bool restoreOk = false;
    CompactBackupHeader hdr;
    memset(&hdr, 0, sizeof(hdr));

    if (memcmp(checkMagic, COMPACT_BACKUP_MAGIC, 8) == 0) {
        if (!ReadFile(hBak, &hdr, sizeof(hdr), &bytesRead, NULL) || bytesRead != sizeof(hdr)) {
            CloseHandle(hBak);
            return false;
        }

        BYTE *origHeaderBytes = (BYTE *)malloc(hdr.origHeaderSize);
        if (!origHeaderBytes) {
            CloseHandle(hBak);
            return false;
        }

        if (!ReadFile(hBak, origHeaderBytes, hdr.origHeaderSize, &bytesRead, NULL) || bytesRead != hdr.origHeaderSize) {
            free(origHeaderBytes);
            CloseHandle(hBak);
            return false;
        }
        CloseHandle(hBak);

        if (hdr.version >= 2 && hdr.originalFileSize > 0) {
            // Version 2 Append-Strategy Restore: Overwrite header & truncate back to originalFileSize
            if (!CopyFileW(env->asarPath, restoreTemp, FALSE)) {
                free(origHeaderBytes);
                return false;
            }

            HANDLE hRestore = CreateFileW(restoreTemp, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
            if (hRestore == INVALID_HANDLE_VALUE) {
                free(origHeaderBytes);
                DeleteFileW(restoreTemp);
                return false;
            }

            SetFilePointerEx(hRestore, liZero, NULL, FILE_BEGIN);
            WriteFile(hRestore, origHeaderBytes, hdr.origHeaderSize, &bytesWritten, NULL);
            free(origHeaderBytes);

            LARGE_INTEGER liEnd;
            liEnd.QuadPart = hdr.originalFileSize;
            SetFilePointerEx(hRestore, liEnd, NULL, FILE_BEGIN);
            SetEndOfFile(hRestore);
            CloseHandle(hRestore);

            char restoredSha[SHA256_HEX_LEN];
            CalculateFileSha256(restoreTemp, restoredSha);
            if (_stricmp(restoredSha, hdr.originalSha256) == 0) {
                restoreOk = true;
            } else {
                DeleteFileW(restoreTemp);
                return false;
            }
        } else {
            // Version 1 Legacy stream restore fallback
            HANDLE hPatched = CreateFileW(env->asarPath, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
            if (hPatched == INVALID_HANDLE_VALUE) {
                free(origHeaderBytes);
                return false;
            }

            UINT32 patchedPrefix[4];
            if (!ReadFile(hPatched, patchedPrefix, 16, &bytesRead, NULL) || bytesRead != 16) {
                free(origHeaderBytes);
                CloseHandle(hPatched);
                return false;
            }

            UINT32 patchedHeaderPayload = patchedPrefix[1];
            UINT32 patchedBaseOffset = 8 + patchedHeaderPayload;

            HANDLE hOut = CreateFileW(restoreTemp, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
            if (hOut == INVALID_HANDLE_VALUE) {
                free(origHeaderBytes);
                CloseHandle(hPatched);
                return false;
            }

            WriteFile(hOut, origHeaderBytes, hdr.origHeaderSize, &bytesWritten, NULL);
            free(origHeaderBytes);

            LARGE_INTEGER liPatched;
            liPatched.QuadPart = patchedBaseOffset;
            SetFilePointerEx(hPatched, liPatched, NULL, FILE_BEGIN);

            BYTE chunk[65536];
            UINT64 left = hdr.origIndexOffset;
            while (left > 0) {
                DWORD toRead = (left > sizeof(chunk)) ? sizeof(chunk) : (DWORD)left;
                ReadFile(hPatched, chunk, toRead, &bytesRead, NULL);
                WriteFile(hOut, chunk, bytesRead, &bytesWritten, NULL);
                left -= bytesRead;
            }

            liPatched.QuadPart = patchedBaseOffset + hdr.origIndexOffset + hdr.bootstrapDelta;
            SetFilePointerEx(hPatched, liPatched, NULL, FILE_BEGIN);

            while (ReadFile(hPatched, chunk, sizeof(chunk), &bytesRead, NULL) && bytesRead > 0) {
                WriteFile(hOut, chunk, bytesRead, &bytesWritten, NULL);
            }

            CloseHandle(hPatched);
            FlushFileBuffers(hOut);
            CloseHandle(hOut);

            char restoredSha[SHA256_HEX_LEN];
            CalculateFileSha256(restoreTemp, restoredSha);
            if (_stricmp(restoredSha, hdr.originalSha256) == 0) {
                restoreOk = true;
            } else {
                DeleteFileW(restoreTemp);
                return false;
            }
        }
    } else {
        // Legacy full file backup fallback
        CloseHandle(hBak);
        if (CopyFileW(env->backupAsarPath, restoreTemp, FALSE)) {
            char restoredSha[SHA256_HEX_LEN];
            CalculateFileSha256(restoreTemp, restoredSha);
            if (strlen(env->originalSha256) == 0 || _stricmp(restoredSha, env->originalSha256) == 0) {
                restoreOk = true;
            } else {
                DeleteFileW(restoreTemp);
                return false;
            }
        }
    }

    if (!restoreOk) return false;

        if (!MoveFileWithRetry(restoreTemp, env->asarPath, MOVEFILE_REPLACE_EXISTING)) {
        DeleteFileW(restoreTemp);
        return false;
    }

    // Restore executable embedded header hash if present
    if (strlen(hdr.originalExeHash) == 64 && wcslen(env->exePath) > 0) {
        RestoreExeHeaderHash(env->exePath, hdr.originalExeHash);
    }

    return true;
}

static const char *StateString(const char *json, const char *key) {
    const char *value = strstr(json, key);
    if (!value) return NULL;
    value += strlen(key);
    value += strspn(value, " \r\n\t");
    if (*value++ != ':') return NULL;
    value += strspn(value, " \r\n\t");
    return *value == '"' ? value + 1 : NULL;
}

static void ReadStateVersion(const char *json, const char *key, wchar_t *out) {
    const char *value = StateString(json, key);
    if (!value) return;
    size_t length = strspn(value, "0123456789abcdefABCDEF.");
    if (!length || length >= VERSION_STR_LEN || value[length] != '"') return;
    for (size_t i = 0; i < length; ++i) out[i] = value[i];
    out[length] = 0;
}

bool LoadState(AppYaEnvironment *env) {
    if (!env || wcslen(env->statePath) == 0) return false;
    if (GetFileAttributesW(env->statePath) == INVALID_FILE_ATTRIBUTES) return false;

    FILE *f = _wfopen(env->statePath, L"rb");
    if (!f) return false;

    char buffer[4096];
    size_t readBytes = fread(buffer, 1, sizeof(buffer) - 1, f);
    fclose(f);
    buffer[readBytes] = '\0';

    wchar_t stateAppVerW[VERSION_STR_LEN] = {0};
    ReadStateVersion(buffer, "\"appVersion\"", stateAppVerW);
    ReadStateVersion(buffer, "\"modVersion\"", env->modVersion);
    ReadStateVersion(buffer, "\"modBuild\"", env->modBuild);
    const char *edition = StateString(buffer, "\"edition\"");
    env->installedEdition[0] = 0;
    if (edition && !strncmp(edition, "lite\"", 5)) wcscpy_s(env->installedEdition, VERSION_STR_LEN, L"lite");
    if (edition && !strncmp(edition, "full\"", 5)) wcscpy_s(env->installedEdition, VERSION_STR_LEN, L"full");

    // If actual detected disk version is known and does NOT match state, an update occurred!
    // Actual disk state takes precedence over old state (Requirement 4).
    bool versionMismatch = (wcslen(env->appVersion) > 0 && wcslen(stateAppVerW) > 0 && wcscmp(env->appVersion, stateAppVerW) != 0);
    if (versionMismatch) {
        env->clientUpdated = true;
        return true;
    }

    char *origHashPtr = strstr(buffer, "\"originalAsarSha256\": \"");
    if (origHashPtr) {
        origHashPtr += 23;
        char *end = strchr(origHashPtr, '\"');
        if (end && (end - origHashPtr) < SHA256_HEX_LEN) {
            if (strlen(env->originalSha256) == 0) {
                strncpy(env->originalSha256, origHashPtr, end - origHashPtr);
                env->originalSha256[end - origHashPtr] = '\0';
            }
        }
    }

    char *patchedHashPtr = strstr(buffer, "\"patchedAsarSha256\": \"");
    if (patchedHashPtr) {
        patchedHashPtr += 22;
        char *end = strchr(patchedHashPtr, '\"');
        if (end && (end - patchedHashPtr) < SHA256_HEX_LEN) {
            if (strlen(env->patchedSha256) == 0) {
                strncpy(env->patchedSha256, patchedHashPtr, end - patchedHashPtr);
                env->patchedSha256[end - patchedHashPtr] = '\0';
            }
        }
    }

    // Only adopt backupPath from state if actual backupAsarPath does not exist on disk
    if (GetFileAttributesW(env->backupAsarPath) == INVALID_FILE_ATTRIBUTES) {
        char *backupPathPtr = strstr(buffer, "\"backupPath\": \"");
        if (backupPathPtr) {
            backupPathPtr += 15;
            char *end = strchr(backupPathPtr, '\"');
            if (end) {
                *end = '\0';
                wchar_t stateBak[MAX_PATH];
                MultiByteToWideChar(CP_UTF8, 0, backupPathPtr, -1, stateBak, MAX_PATH);
                *end = '\"';
                if (GetFileAttributesW(stateBak) != INVALID_FILE_ATTRIBUTES) {
                    wcscpy(env->backupAsarPath, stateBak);
                }
            }
        }
    }

    // Only adopt appVersion if disk version was not found
    if (wcslen(env->appVersion) == 0 && wcslen(stateAppVerW) > 0) {
        wcscpy(env->appVersion, stateAppVerW);
    }

    return true;
}

static void EscapeJsonPath(const wchar_t *in, char *out, size_t outSize) {
    if (!in || !out || outSize == 0) return;
    size_t o = 0;
    char utf8[MAX_PATH * 4];
    WideCharToMultiByte(CP_UTF8, 0, in, -1, utf8, sizeof(utf8), NULL, NULL);
    for (size_t i = 0; utf8[i] && o < outSize - 2; i++) {
        if (utf8[i] == '\\') {
            out[o++] = '\\';
            out[o++] = '\\';
        } else {
            out[o++] = utf8[i];
        }
    }
    out[o] = '\0';
}

bool SaveStateAtomic(const AppYaEnvironment *env) {
    if (!env || wcslen(env->statePath) == 0) return false;

    wchar_t tempState[MAX_PATH];
    swprintf(tempState, MAX_PATH, L"%s.tmp", env->statePath);

    FILE *f = _wfopen(tempState, L"wb");
    if (!f) return false;

    time_t now = time(NULL);
    struct tm gmt;
    gmtime_s(&gmt, &now);
    char timeBuf[64];
    strftime(timeBuf, sizeof(timeBuf), "%Y-%m-%dT%H:%M:%SZ", &gmt);

    char escExe[MAX_PATH * 2], escRes[MAX_PATH * 2], escVer[VERSION_STR_LEN * 2], escBackup[MAX_PATH * 2];
    EscapeJsonPath(env->exePath, escExe, sizeof(escExe));
    EscapeJsonPath(env->asarPath, escRes, sizeof(escRes));
    EscapeJsonPath(env->appVersion, escVer, sizeof(escVer));
    EscapeJsonPath(env->backupAsarPath, escBackup, sizeof(escBackup));

    char jsonBuf[8192];
    int len = sprintf_s(jsonBuf, sizeof(jsonBuf),
        "{\n"
        "  \"schemaVersion\": 1,\n"
        "  \"yandexExePath\": \"%s\",\n"
        "  \"resourcesPath\": \"%s\",\n"
        "  \"appVersion\": \"%s\",\n"
        "  \"originalAsarSha256\": \"%s\",\n"
        "  \"patchedAsarSha256\": \"%s\",\n"
        "  \"backupPath\": \"%s\",\n"
        "  \"installedAtUtc\": \"%s\",\n"
        "  \"installedAtEpoch\": %lld,\n"
        "  \"modVersion\": \"" APPYA_VERSION "\",\n"
        "  \"modBuild\": \"" APPYA_BUILD "\",\n"
        "  \"edition\": \"%s\",\n"
        "  \"patchStrategy\": \"index.js-bootstrap-v1\"\n"
        "}\n",
        escExe, escRes, escVer,
        env->originalSha256, env->patchedSha256, escBackup,
        timeBuf, (long long)now, env->lite ? "lite" : "full");

    bool ok = len > 0 && fwrite(jsonBuf, 1, len, f) == (size_t)len && fflush(f) == 0;
    if (fclose(f) != 0) ok = false;
    if (ok && MoveFileWithRetry(tempState, env->statePath, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) return true;
    DeleteFileW(tempState);
    return false;
}
