#ifndef APPYA_MOD_EXTRACTOR_H
#define APPYA_MOD_EXTRACTOR_H

#define IDI_APP_ICON 1

#define IDR_MAIN_JS 101
#define IDR_PRELOAD_JS 102
#define IDR_RENDERER_JS 103
#define IDR_STYLES_CSS 109
#define IDR_EQUALIZER_JS 110
#define IDR_WALLPAPER_VIEW_JS 114
#define IDR_WALLPAPER_HTML 115
#define IDR_LYRICS_WORKER_JS 116
#define IDR_TINYASR_RUNTIME 117
#define IDR_LYRICS_ENGINE 118
#define IDR_WALLPAPER_HOST 119
#define IDR_TINYASR_LICENSES 120

#ifndef RC_INVOKED
#include <windows.h>
#include <stdbool.h>

bool ModFilesMatch(const wchar_t *targetDir, bool lite);
bool ExtractModFiles(const wchar_t *targetDir, bool lite);
#endif
#endif
