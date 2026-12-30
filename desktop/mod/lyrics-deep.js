"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { Worker } = require("node:worker_threads");
const { verifiedAsset, downloadAsset } = require("./lyrics-cache");
const { validLanguage } = require("./lyrics-models");
const { mergePasses } = require("./lyrics-deep-lines");

const release = "https://github.com/ggml-org/whisper.cpp/releases/download/b5454/";
const sherpa = "https://github.com/k2-fsa/sherpa-onnx/releases/download/";
const assets = {
    "sherpa-1.13.8.tar.bz2": [19164933, "876e6b89b8cf84a3a1b375a397507f2cfe9c227c2a945411a11a668475fcb5d3",
        sherpa + "v1.13.8/sherpa-onnx-v1.13.8-win-x64-shared-MD-Release-no-tts.tar.bz2"],
    "spleeter-fp16.tar.bz2": [35271738, "d54561979bd2e08a51e7dbd99ac36bb47564e089eefd403636dbca93e811bba2",
        sherpa + "source-separation-models/sherpa-onnx-spleeter-2stems-fp16.tar.bz2"],
    "whisper.bin": [574041195, "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin"],
    "large.bin": [1081140203, "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1",
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-q5_0.bin"],
    "cpu.zip": [8928640, "6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb",
        release + "whisper-bin-x64.zip"],
    "cu12.zip": [684913404, "afef0b881c500958921c3f5523b50e59ee2ec9b6f5cbd25b324c51ed308a957a",
        release + "whisper-bin-win-cuda-12.4.0-x64.zip"],
};
const rate = 16000;
const reviewSpeed = .93;

function wav(samples, speed = 1) {
    const length = Math.round(samples.length / speed);
    const data = Buffer.alloc(44 + 2 * length);
    data.write("RIFF");
    data.writeUInt32LE(data.length - 8, 4);
    data.write("WAVEfmt ", 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(1, 22);
    data.writeUInt32LE(rate, 24);
    data.writeUInt32LE(2 * rate, 28);
    data.writeUInt16LE(2, 32);
    data.writeUInt16LE(16, 34);
    data.write("data", 36);
    data.writeUInt32LE(data.length - 44, 40);
    for (let i = 0; i < length; i++) {
        let sample = samples[i];
        if (speed !== 1) {
            const pos = i * speed, j = Math.floor(pos), fraction = pos - j;
            sample = Math.fround(samples[j] * (1 - fraction) + (samples[j + 1] || 0) * fraction);
        }
        data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), 44 + i * 2);
    }
    return data;
}

function originalClock(rows, speed) {
    for (const { offsets } of rows) {
        offsets.from = Math.round(offsets.from * speed);
        offsets.to = Math.round(offsets.to * speed);
    }
    return rows;
}

function command(file, args, signal, input, progress, lowPriority = false) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const child = spawn(file, args, { cwd: path.dirname(file), signal, windowsHide: true,
            stdio: [input ? "pipe" : "ignore", "ignore", "pipe"] });
        if (lowPriority && child.pid) {
            try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
        }
        let failure, gpu = false;
        child.on("error", error => { failure = error; });
        child.once("close", code => code || failure ? reject(failure || Error("Decoder failed")) : resolve(gpu));
        child.stderr.on("data", bytes => {
            const text = bytes.toString();
            if (/whisper_backend_init_gpu: device \d+: CUDA\d+/.test(text)) gpu = true;
            for (const match of text.matchAll(/progress\s*=\s*(\d+)%/g)) progress?.(+match[1]);
        });
        if (input) {
            child.stdin.on("error", error => { failure = error; });
            child.stdin.end(input);
        }
    });
}

function audioWorker(modDir, signal, data, transferList = []) {
    signal.throwIfAborted();
    const worker = new Worker(path.join(modDir, "lyrics-worker.js"), {
        workerData: { deep: true, ...data }, transferList,
    });
    const stop = () => worker.terminate();
    signal.addEventListener("abort", stop, { once: true });
    return new Promise((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.once("exit", () => reject(Error("Voice pass stopped")));
    }).finally(() => signal.removeEventListener("abort", stop));
}

// Run the two-stem network on the CPU alongside Whisper. Keep the native
// process in the parent so cancellation waits for it to close before cleanup.
async function prepareStems({ modDir, work, tar, prepare, pcm, side, offset, signal, progress }) {
    const assetsSignal = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
    const runtime = await prepare("sherpa-1.13.8.tar.bz2", "движок разделения вокала", assetsSignal);
    const models = await prepare("spleeter-fp16.tar.bz2", "Spleeter", assetsSignal);
    const dir = path.join(work, "stems");
    const exe = "sherpa-onnx-offline-source-separation.exe";
    await fs.promises.mkdir(dir);
    await command(tar, ["-xf", runtime, "-C", dir, "--strip-components", "2",
        "*/bin/" + exe, "*/bin/onnxruntime.dll", "*/bin/onnxruntime_providers_shared.dll"], signal);
    await command(tar, ["-xf", models, "-C", dir, "--strip-components", "1",
        "*/vocals.fp16.onnx", "*/accompaniment.fp16.onnx"], signal);
    // Clone here: the independent spectral pass later takes ownership of
    // both source buffers. Relative filenames also work in non-ASCII profiles.
    progress("Отделяю вокал от музыки · Spleeter");
    const mix = pcm.slice(0);
    const count = await audioWorker(modDir, signal, { dir, pcm, side });
    return async () => {
        const threads = Math.max(1, Math.min(3, os.availableParallelism() - 2));
        for (let i = 0; i < count; i++) {
            await command(path.join(dir, exe), ["--spleeter-vocals=vocals.fp16.onnx",
                "--spleeter-accompaniment=accompaniment.fp16.onnx", "--provider=cpu",
                "--num-threads=" + threads, "--input-wav=input" + i + ".wav",
                "--output-vocals-wav=vocals" + i + ".wav", "--output-accompaniment-wav=music.wav"],
            signal, null, null, true);
        }
        return audioWorker(modDir, signal, { dir, mix, offset }, [mix]);
    };
}

function languageFor({ language, title }) {
    if (validLanguage(language)) {
        const code = language.split("-")[0];
        if (/^[a-z]{2,3}$/.test(code)) return code === "yue" ? "zh" : code;
    }
    // A Latin title is not evidence that the vocal is English.
    return /[а-яё]/i.test(title) && !/[іїєґўқғәұңһөү]/i.test(title) ? "ru" : "auto";
}

function createDeepRecognizer({ modDir = __dirname, folder = path.join(modDir, "models", "whisper-b5454"),
    system = path.join(process.env.SystemRoot || "C:\\Windows", "System32"), useCuda = () =>
        fs.existsSync(path.join(system, "nvcuda.dll")) } = {}) {
    let active;
    async function run(request, report, signal) {
        const { pcm, side, title, artist, first } = request;
        if (!(pcm instanceof ArrayBuffer) || pcm.byteLength % 4 || pcm.byteLength < rate * 2 ||
            pcm.byteLength > 601.5 * rate * 4 || (side != null && (!(side instanceof ArrayBuffer) ||
                side.byteLength !== pcm.byteLength)) || typeof title !== "string" || typeof artist !== "string")
            return { error: "Неподходящая запись" };
        const duration = pcm.byteLength / (rate * 4);
        const offset = Number.isFinite(first) ? Math.min(24, Math.max(0, first - .6), duration / 3) : 0;
        const prompt = (artist + " - " + title).replace(/[\x00-\x1f]/g, " ").slice(0, 160) + ".";
        const progress = (caption, percent) => { if (!signal.aborted) report({ caption, percent }); };
        async function prepare(name, label, assetSignal = signal) {
            const file = path.join(folder, name);
            assetSignal.throwIfAborted();
            progress("Проверяю " + label);
            if (!await verifiedAsset(file, assets[name], assetSignal)) {
                const caption = "Загружаю " + label + " · " + Math.ceil(assets[name][0] / 1e6) + " МБ";
                progress(caption, 0);
                await downloadAsset(file, assets[name][2], assets[name], assetSignal, p => progress(caption, p));
            }
            return file;
        }
        const model = await prepare("whisper.bin", "Whisper");
        const original = new Float32Array(pcm).subarray(Math.round(offset * rate));
        const input = wav(original);
        async function decode(cuda) {
            const zip = await prepare(cuda ? "cu12.zip" : "cpu.zip", cuda ? "движок CUDA" : "движок CPU");
            const work = await fs.promises.mkdtemp(path.join(folder, "run-"));
            const stop = new AbortController();
            let stem;
            try {
                // Never run a previously unpacked binary or a page-supplied path.
                progress("Подготавливаю движок");
                await command(path.join(system, "tar.exe"), ["-xf", zip, "-C", work,
                    "Release/whisper-cli.exe", "Release/*.dll"], signal);
                const cli = path.join(work, "Release", "whisper-cli.exe");
                async function pass(bytes, label, output, weights = model) {
                    const out = path.join(work, output);
                    progress(label, 0);
                    const gpu = await command(cli, ["-m", weights, "-t", "3", "-bs", "3", "-bo", "3", "-l",
                        languageFor(request), "-mc", "0", "-sns", "--prompt", prompt, "-ojf", "-of", out, "-pp",
                        "-ml", "46", "-sow", "-f", "-"], signal, bytes, p => progress(label, p));
                    signal.throwIfAborted();
                    const file = out + ".json";
                    if ((await fs.promises.stat(file)).size > 12 * 1024 * 1024) throw Error("Invalid output");
                    const { transcription } = JSON.parse(await fs.promises.readFile(file, "utf8"));
                    if (!Array.isArray(transcription)) throw Error("Missing transcript");
                    return { rows: transcription, gpu };
                }
                try {
                    const start = await prepareStems({ modDir, work, tar: path.join(system, "tar.exe"),
                        prepare, pcm, side, offset, signal: AbortSignal.any([signal, stop.signal]), progress });
                    stem = start().catch(() => null); // optional, even when offline
                } catch { signal.throwIfAborted(); }
                const main = await pass(input, "Глубокий анализ · " + (cuda ? "CUDA" : "CPU"), "mix");
                let extra = [], slow = [], large = [], isolated = [], vocalStart = offset;
                if (cuda && main.gpu) {
                    // Only change the offline copy. The worker transfers and detaches
                    // the original buffers, so take the slower reading first.
                    try {
                        const retry = await pass(wav(original, reviewSpeed), "Проверяю фразы на 93% скорости", "slow");
                        slow = originalClock(retry.rows, reviewSpeed);
                    } catch { signal.throwIfAborted(); }
                    try {
                        progress("Усиливаю голос в миксе");
                        const voice = await audioWorker(modDir, signal, { pcm, side }, side ? [pcm, side] : [pcm]);
                        const samples = new Float32Array(voice).subarray(Math.round(offset * rate));
                        extra = (await pass(wav(samples), "Сверяю вокал", "voice")).rows;
                    } catch { signal.throwIfAborted(); } // Preserve a successful mix pass.
                    try {
                        const weights = await prepare("large.bin", "Whisper Large v3");
                        large = (await pass(input, "Уточняю слова · Large v3", "large", weights)).rows;
                    } catch { signal.throwIfAborted(); }
                }
                try {
                    if (stem) progress("Проверяю отдельную дорожку вокала");
                    const voice = await stem;
                    signal.throwIfAborted();
                    if (voice) {
                        vocalStart = voice.start;
                        const samples = new Float32Array(voice.samples).subarray(Math.round(vocalStart * rate));
                        isolated = (await pass(wav(samples), "Сверяю слова по вокалу", "isolated")).rows;
                    }
                } catch { signal.throwIfAborted(); }
                if (!isolated.length) progress("Сверяю текст без отдельной дорожки");
                return mergePasses(main.rows, extra, { offset, duration, title, vocalStart }, slow, large, isolated);
            } finally {
                stop.abort();
                await stem;
                await fs.promises.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
            }
        }
        if (useCuda()) {
            try { return await decode(true); }
            catch { signal.throwIfAborted(); }
        }
        return decode(false);
    }
    return {
        async recognize(request, report = () => {}) {
            if (active) return { error: "Анализ другой записи ещё выполняется" };
            const owner = active = new AbortController();
            try {
                const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(3600000)]);
                return await run(request, report, signal);
            } catch {
                return owner.signal.aborted ? null : { error: "Не удалось запустить Whisper. Проверьте сеть и свободное место" };
            } finally {
                if (active === owner) active = null;
            }
        },
        close() { active?.abort(); active = null; },
    };
}

module.exports = { createDeepRecognizer, prepareStems, wav, languageFor, originalClock };
