"use strict";

(() => {
    // A signature identifies the container. It does not establish that it has audio.
    function detectAudioContainer(input, { allowM4a = false } = {}) {
        const bytes = ArrayBuffer.isView(input)
            ? new Uint8Array(input.buffer, input.byteOffset, Math.min(32, input.byteLength))
            : new Uint8Array(input, 0, Math.min(32, input.byteLength));
        const start = String.fromCharCode(...bytes);
        if (start.startsWith("fLaC")) return "flac";
        if (start.startsWith("ID3")) return "mp3";
        if (mp3FrameSize(bytes)) return "mp3";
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

    function audioError() {
        return Object.assign(new Error("Missing or incomplete audio data"), { code: "MEDIA_RESPONSE_NOT_AUDIO" });
    }

    // Bitrates in kbit/s for MPEG-1 Layer III and MPEG-2/2.5 Layer III.
    const mpeg1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const mpeg2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

    function mp3FrameSize(bytes) {
        if (bytes.length < 4 || bytes[0] !== 0xff || (bytes[1] & 0xe6) !== 0xe2) return 0;
        const version = (bytes[1] >> 3) & 3;
        if (version === 1) return 0;
        const bitrate = (version === 3 ? mpeg1 : mpeg2)[bytes[2] >> 4];
        const baseRate = [44100, 48000, 32000][(bytes[2] >> 2) & 3];
        if (!bitrate || !baseRate) return 0;
        const sampleRate = baseRate / (version === 3 ? 1 : version === 2 ? 2 : 4);
        return Math.floor((version === 3 ? 144000 : 72000) * bitrate / sampleRate) + ((bytes[2] >> 1) & 1);
    }

    // Packed HLS audio can put an ID3 timestamp before each AAC or MPEG
    // segment. The tag itself does not identify the audio codec.
    async function skipId3(bytes, size, read) {
        let offset = 0;
        while (String.fromCharCode(...bytes.subarray(0, 3)) === "ID3") {
            const version = bytes[3];
            // ID3v2.2, 2.3 and 2.4 define the top 2, 3 and 4 flag bits respectively.
            if (bytes.length < 10 || ![2, 3, 4].includes(version) || bytes[4] === 0xff ||
                (bytes[5] & (0xff >> version)) || bytes.subarray(6, 10).some(n => n > 127)) throw audioError();
            const length = bytes.subarray(6, 10).reduce((n, b) => n * 128 + b, 0);
            const footer = version === 4 && (bytes[5] & 16);
            offset += 10 + length + (footer ? 10 : 0);
            if (offset >= size) throw audioError();
            if (footer) {
                const end = await read(offset - 10, 10);
                if (String.fromCharCode(...end.subarray(0, 3)) !== "3DI" ||
                    !bytes.subarray(3, 10).every((n, i) => n === end[i + 3])) throw audioError();
            }
            bytes = await read(offset, 10);
        }
        return { offset, head: bytes };
    }

    async function stripId3(bytes) {
        const { offset } = await skipId3(bytes, bytes.length, (from, length) => bytes.subarray(from, from + length));
        return offset ? bytes.subarray(offset) : bytes;
    }

    async function flacOffset(size, read, metadataLimit) {
        let offset = 4;
        for (;;) {
            const block = await read(offset, 4);
            if (block.length !== 4) throw audioError();
            const type = block[0] & 127;
            const length = (block[1] << 16) | (block[2] << 8) | block[3];
            if (offset === 4 ? type !== 0 || length !== 34 : type === 0 || type === 127) throw audioError();
            offset += 4 + length;
            if (offset >= size || offset > metadataLimit) throw audioError();
            if (block[0] & 128) break;
        }
        const frame = await read(offset, 2);
        if (frame[0] !== 0xff || (frame[1] & 0xfe) !== 0xf8 || size - offset < 8) throw audioError();
        return offset;
    }

    // read(offset, length) returns at most length bytes, from a buffer or a file.
    async function inspectAudio(size, read, { checkM4a, maxFlacMetadata = size } = {}) {
        const bytes = await read(0, 32);
        const codec = detectAudioContainer(bytes, { allowM4a: Boolean(checkM4a) });
        let start = 0;
        if (codec === "mp3") {
            const { offset, head } = await skipId3(bytes, size, read);
            start = offset;
            const length = mp3FrameSize(head);
            if (!length || length > size - start) throw audioError();
        }
        if (codec === "flac") start = await flacOffset(size, read, maxFlacMetadata);
        if (codec === "aac") {
            const header = bytes[1] & 1 ? 7 : 9; // optional two-byte CRC
            const length = ((bytes[3] & 3) << 11) | (bytes[4] << 3) | (bytes[5] >> 5);
            if (((bytes[2] >> 2) & 15) > 12 || length <= header || length > size) throw audioError();
        }
        if (codec === "m4a" && !await checkM4a()) throw audioError();
        return { codec, start };
    }

    const api = { detectAudioContainer, inspectAudio, stripId3 };
    Object.assign(globalThis.appYaCore ||= {}, api);
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
