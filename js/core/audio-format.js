"use strict";

(() => {
    // The browser has the whole response. A streaming writer only needs its first 32 bytes.
    function detectAudioContainer(input, { allowM4a = false } = {}) {
        const bytes = ArrayBuffer.isView(input)
            ? new Uint8Array(input.buffer, input.byteOffset, Math.min(32, input.byteLength))
            : new Uint8Array(input, 0, Math.min(32, input.byteLength));
        const start = String.fromCharCode(...bytes);
        if (start.startsWith("fLaC")) return "flac";
        if (start.startsWith("ID3")) return "mp3";
        if (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2 &&
            (bytes[1] & 0x18) !== 8 && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 12) !== 12)
            return "mp3";
        if (allowM4a) {
            if (start.slice(4, 8) === "ftyp" && /^(M4A |M4B |isom|iso[2-9]|mp4[12])/.test(start.slice(8)))
                return "m4a";
            // Raw AAC with an ADTS header is not an MPEG-4 container.
            if (bytes.length >= 7 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0)
                return "aac";
        }
        const document = !bytes.length || /^[\s\u00ef\u00bb\u00bf]*[<{\[]/.test(start);
        throw Object.assign(new Error(document ? "Expected audio, received a document" : "Unsupported audio header"),
            { code: document ? "MEDIA_RESPONSE_NOT_AUDIO" : "AUDIO_FORMAT_UNSUPPORTED" });
    }

    (globalThis.appYaCore ||= {}).detectAudioContainer = detectAudioContainer;
    if (typeof module !== "undefined" && module.exports) module.exports = { detectAudioContainer };
})();
