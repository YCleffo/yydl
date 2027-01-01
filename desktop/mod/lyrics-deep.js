"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFile } = require("node:child_process");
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

function originalClock(rows, speed, shift = 0) {
    for (const row of rows) {
        for (const { offsets } of [row, ...(row.tokens || [])]) {
            if (!offsets || offsets.from < 0 || offsets.to < 0) continue;
            offsets.from = Math.round(offsets.from * speed + shift * 1000);
            offsets.to = Math.round(offsets.to * speed + shift * 1000);
        }
    }
    return rows;
}

function command(file, args, signal, input, progress, lowPriority = false, onGpu) {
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
            if (!gpu && /whisper_backend_init_gpu: device \d+: CUDA\d+/.test(text)) {
                gpu = true;
                onGpu?.();
            }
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

// Leave space for the player and the larger Whisper model. Without a
// reliable memory reading, avoid starting five native decoders at once.
function decoderLimit(freeMB, ramMB = os.freemem() / 1048576, cores = os.availableParallelism()) {
    const memory = Number.isFinite(freeMB) ? Math.floor((freeMB - 1700) / 1650) : 2;
    return Math.max(1, Math.min(5, memory, Math.floor((ramMB - 1400) / 900), Math.floor(cores / 2)));
}

function gpuCapacity(system, signal, background = false) {
    return new Promise(resolve => {
        execFile(path.join(system, "nvidia-smi.exe"), ["-i", "0", "--query-gpu=memory.free",
            "--format=csv,noheader,nounits"], { windowsHide: true, timeout: 2000, signal }, (error, stdout) => {
            const free = error ? NaN : Number(stdout.trim());
            resolve(background && free < 3300 ? 0 : decoderLimit(free));
        });
    });
}

function decoderQueue(limit, signal) {
    const waiting = [];
    let running = 0;
    return async task => {
        if (running >= limit) await new Promise(resolve => waiting.push(resolve));
        else running++;
        try {
            signal.throwIfAborted();
            return await task();
        } finally {
            if (waiting.length) waiting.shift()();
            else running--;
        }
    };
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
        if (request.background) {
            const sample = () => os.cpus().reduce(([idle, total], { times }) =>
                [idle + times.idle, total + Object.values(times).reduce((a, b) => a + b)], [0, 0]);
            const [idle, total] = sample();
            await new Promise(resolve => setTimeout(resolve, 200));
            const [nextIdle, nextTotal] = sample();
            if (os.freemem() < 3 * 1024 ** 3 || nextIdle - idle < (nextTotal - total) * .3)
                return { deferred: true };
        }
        const cudaAvailable = useCuda();
        const backgroundLimit = request.background && cudaAvailable ? await gpuCapacity(system, signal, true) : null;
        if (backgroundLimit === 0) return { deferred: true };
        const duration = pcm.byteLength / (rate * 4);
        const offset = Number.isFinite(first) ? Math.min(24, Math.max(0, first - .6), duration / 3) : 0;
        const prompt = (artist + " - " + title).replace(/[\x00-\x1f]/g, " ").slice(0, 160) + ".";
        const progress = (caption, percent, detail) => { if (!signal.aborted) report({ caption, percent, detail }); };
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
        const original = new Float32Array(pcm).subarray(Math.round(offset * rate));
        const input = wav(original);
        async function decode(cuda) {
            signal.throwIfAborted();
            await fs.promises.mkdir(folder, { recursive: true });
            const work = await fs.promises.mkdtemp(path.join(folder, "run-"));
            const stop = new AbortController();
            const attempt = AbortSignal.any([signal, stop.signal]);
            const tar = path.join(system, "tar.exe");
            const cli = path.join(work, "Release", "whisper-cli.exe");
            const jobs = [];
            const track = promise => {
                jobs.push(promise);
                return promise;
            };
            const optional = promise => track(promise.catch(() => null));
            // Each pass owns its output path. Aggregate progress in one place
            // so two decoders cannot reset each other's percentage.
            const stages = new Map();
            let reported = 0;
            const status = (name, percent, done = false) => {
                if (name.startsWith("detail")) {
                    progress("Уточняю спорные фразы", percent, "Фрагмент " + name.slice(6));
                    return;
                }
                stages.set(name, { percent, done });
                const all = [...stages.values()];
                const running = all.filter(stage => !stage.done).length;
                const total = cuda ? 5 : 2;
                const sum = all.reduce((n, stage) => n + stage.percent, 0);
                const caption = "Глубокий анализ · " + (cuda ? "CUDA" : "CPU");
                reported = Math.max(reported, Math.min(99, Math.floor(sum / total)));
                progress(caption, reported,
                    "Готово " + (all.length - running) + " из " + total + " · В работе " + running);
            };
            const prepareHere = (name, label) => prepare(name, label, attempt);
            let enable;
            const gpuReady = new Promise(resolve => { enable = resolve; });
            try {
                // Stems, spectral filtering and the runtime unpacker run independently.
                // Keep the source buffers attached for both workers and CPU recovery.
                const stem = optional(prepareStems({ modDir, work, tar, prepare, pcm, side, offset,
                    signal: attempt, progress }).then(start => start()));
                const capacity = cuda ? backgroundLimit ?? track(gpuCapacity(system, attempt)) : 1;
                const filtered = cuda ? optional(audioWorker(modDir, attempt, { pcm, side })) : null;
                const unpack = track(prepareHere(cuda ? "cu12.zip" : "cpu.zip", cuda ? "движок CUDA" : "движок CPU")
                    .then(zip => command(tar, ["-xf", zip, "-C", work,
                        "Release/whisper-cli.exe", "Release/*.dll"], attempt)));
                const [model, limit] = await Promise.all([track(prepareHere("whisper.bin", "Whisper")), capacity, unpack]);
                const schedule = decoderQueue(request.background ? Math.min(2, limit) : limit, attempt);
                const language = languageFor(request);
                async function pass(bytes, output, weights = model, local = false) {
                    const out = path.join(work, output);
                    const notify = local ? undefined : p => status(output, p, p === 100);
                    notify?.(0);
                    const gpu = await command(cli, ["-m", weights, "-t", "3", "-bs", "3", "-bo", "3", "-l",
                        local ? "auto" : language, "-mc", "0", "-sns", ...local ? [] : ["--prompt", prompt],
                        "-ojf", "-of", out, "-pp", "-ml", "46", "-sow", "-f", "-"], attempt, bytes, notify,
                        request.background || output !== "mix", output === "mix" && cuda ? () => enable(true) : null);
                    attempt.throwIfAborted();
                    const file = out + ".json";
                    if ((await fs.promises.stat(file)).size > 12 * 1024 * 1024) throw Error("Invalid output");
                    const { transcription, result } = JSON.parse(await fs.promises.readFile(file, "utf8"));
                    if (!Array.isArray(transcription)) throw Error("Missing transcript");
                    notify?.(100);
                    return { rows: transcription, gpu, language: result?.language };
                }
                // Confirm GPU initialization from stderr, not just the driver DLL.
                // This releases the reviews while the first pass is still decoding.
                const primary = track(schedule(() => pass(input, "mix")));
                primary.then(result => enable(cuda && result.gpu), () => enable(false));
                const reviews = {};
                const retry = [];
                function review(name, makeInput) {
                    const task = async () => {
                        const data = await makeInput();
                        if (!data) return;
                        const read = async () => {
                            try {
                                const result = await pass(data.bytes, name, data.weights);
                                reviews[name] = result.rows;
                            } finally {
                                if (!reviews[name]) stages.delete(name);
                            }
                        };
                        try { await schedule(read); }
                        catch {
                            attempt.throwIfAborted();
                            if (limit > 1) retry.push(read);
                        }
                    };
                    return optional(task());
                }
                let vocalStart = offset, vocals;
                const hasGpu = await gpuReady;
                const checks = [review("isolated", async () => {
                    const voice = await stem;
                    if (!voice) return;
                    vocalStart = voice.start;
                    vocals = voice.vocals;
                    return { bytes: wav(new Float32Array(voice.samples).subarray(Math.round(vocalStart * rate))) };
                })];
                if (hasGpu) {
                    checks.push(review("large", async () => ({
                        bytes: input, weights: await prepareHere("large.bin", "Whisper Large v3"),
                    })));
                    checks.push(review("slow", () => ({ bytes: wav(original, reviewSpeed) })));
                    checks.push(review("voice", async () => {
                        const voice = await filtered;
                        if (voice) return { bytes: wav(new Float32Array(voice).subarray(Math.round(offset * rate))) };
                    }));
                }
                const [main] = await Promise.all([primary, ...checks]);
                for (const read of retry) await optional(read());
                attempt.throwIfAborted();
                const slow = originalClock(reviews.slow || [], reviewSpeed);
                const merge = extra => mergePasses(main.rows, reviews.voice || [], {
                    offset, duration, title, vocalStart, vocals,
                    language: validLanguage(request.language) ? request.language : main.language, ...extra,
                }, slow, reviews.large, reviews.isolated);
                const disputes = [], reviewRows = [], sections = [];
                const initial = merge({ disputes, sections });
                // Reset language and prompt for each damaged section. A short,
                // pitch-restored copy can help slowed recordings. The source,
                // playback and the clock of all other passes stay untouched.
                const selected = sections.slice(0, hasGpu && !request.background ? 6 : 2);
                let completed = 0;
                const reportSection = () => progress("Проверяю язык вокала", Math.floor(completed * 100 / selected.length),
                    "Фрагментов проверено " + completed + " из " + selected.length);
                if (selected.length) reportSection();
                const local = await Promise.all(selected.map((section, i) => optional(schedule(async () => {
                    const { start, end } = section;
                    const clip = original.subarray(Math.round((start - offset) * rate), Math.round((end - offset) * rate));
                    const speed = /slowed|slow[\s-]*version|замедлен/i.test(title) || section.priority === 3 ? 1.1 : 1;
                    try {
                        const result = await pass(wav(clip, speed), "section" + i, model, true);
                        return { start, end, language: result.language, rows: originalClock(result.rows, speed, start) };
                    } finally {
                        completed++;
                        reportSection();
                    }
                }))));
                attempt.throwIfAborted();
                // Bound the extra cost to two non-overlapping sections of at most
                // ten seconds. Only a corroborated reading can affect the final text.
                const ranges = [];
                for (const part of disputes.sort((a, b) => b.priority - a.priority)) {
                    const start = Math.max(offset, part.start - 1), end = Math.min(duration, part.end + 1);
                    if ([...selected, ...ranges].some(range => end > range.start && start < range.end)) continue;
                    ranges.push({ start, end });
                    if (ranges.length === 2) break;
                }
                for (const [i, range] of ranges.sort((a, b) => a.start - b.start).entries()) {
                    attempt.throwIfAborted();
                    const clip = original.subarray(Math.round((range.start - offset) * rate), Math.round((range.end - offset) * rate));
                    const result = await optional(pass(wav(clip), "detail" + (i + 1)));
                    if (result) reviewRows.push(...originalClock(result.rows, 1, range.start));
                }
                attempt.throwIfAborted();
                progress(reviews.isolated?.length ? "Сверяю результаты" : "Сверяю текст без отдельной дорожки", 100);
                return reviewRows.length || local.length ? merge({ reviewRows, local: local.filter(Boolean) }) : initial;
            } finally {
                stop.abort();
                await Promise.allSettled(jobs);
                await fs.promises.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
            }
        }
        if (cudaAvailable) {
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

module.exports = { createDeepRecognizer, decoderQueue, decoderLimit, prepareStems, wav, languageFor, originalClock };
