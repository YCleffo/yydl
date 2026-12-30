// Build-only utility. Use Windows' standard buffer-mode compression so the
// installer can extract one file at a time without shipping a codec.
#include <windows.h>
#include <compressapi.h>
#include <stdbool.h>
#include <stdio.h>

static bool Pack(const wchar_t *source, const wchar_t *target) {
    COMPRESSOR_HANDLE codec = NULL;
    FILE *input = NULL, *output = NULL;
    BYTE *data = NULL, *packed = NULL;
    SIZE_T capacity = 0, written = 0;
    bool ok = false;
    if (_wfopen_s(&input, source, L"rb") || fseek(input, 0, SEEK_END)) goto done;
    long length = ftell(input);
    if (length <= 0 || length > 16 * 1024 * 1024 || fseek(input, 0, SEEK_SET)) goto done;
    data = malloc(length);
    if (!data || fread(data, 1, length, input) != (size_t)length) goto done;
    if (!CreateCompressor(COMPRESS_ALGORITHM_LZMS, NULL, &codec)) goto done;
    if (Compress(codec, data, length, NULL, 0, &capacity) ||
        GetLastError() != ERROR_INSUFFICIENT_BUFFER || !capacity) goto done;
    packed = malloc(capacity);
    if (!packed || !Compress(codec, data, length, packed, capacity, &written)) goto done;
    if (_wfopen_s(&output, target, L"wb")) goto done;
    ok = fwrite(packed, 1, written, output) == written;
done:
    if (input) fclose(input);
    if (output && fclose(output)) ok = false;
    if (codec) CloseCompressor(codec);
    free(data);
    free(packed);
    return ok;
}

int wmain(int argc, wchar_t **argv) {
    if (argc < 3 || !(argc % 2)) return 1;
    for (int i = 1; i < argc; i += 2) {
        if (!Pack(argv[i], argv[i + 1])) {
            fwprintf(stderr, L"Cannot compress %s\n", argv[i]);
            return 1;
        }
    }
    return 0;
}
