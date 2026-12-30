"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { randomUUID } = require("node:crypto");
const { tagAudioBuffer, coverMime } = require("../../js/core/audio-tagger.js");
const { inspectAudio } = require("../../js/core/audio-format.js");
const { maxBytes: maxLyricsBytes } = require("./lyrics-limits.js");
const ID3Writer = require("../../js/vendor/browser-id3-writer.6.0.0.js");
const rules = require("../../js/sites/yandex/download-common.js");
const { TaskQueue, DownloadBatch } = require("../../js/core/download-queue.js");
require("../../js/core/media.js");
require("../../js/core/filename-builder.js");

function abortable(operation, signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        Promise.resolve().then(operation).then(resolve, reject)
            .finally(() => signal.removeEventListener("abort", abort));
    });
}

function sanitizePathComponent(name, fallback = "unnamed") {
    if (!name || typeof name !== "string") return fallback;
    return globalThis.appYaCore.sanitizeFilename(name, 120, { replacement: "_", fallback });
}

function ensureTargetDirectory(base, target) {
    const resolved = path.resolve(target);
    const relative = path.relative(base, resolved);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
        throw Object.assign(new Error("Invalid output path"), { code: "INVALID_PATH" });
    fs.mkdirSync(resolved, { recursive: true });
    return resolved;
}

function resolveCollision(targetFilePath) {
    if (!fs.existsSync(targetFilePath)) return targetFilePath;

    const dir = path.dirname(targetFilePath);
    const ext = path.extname(targetFilePath);
    const base = path.basename(targetFilePath, ext);

    let counter = 1;
    while (true) {
        const suffix = ` (${counter})${ext}`;
        const stem = globalThis.appYaCore.sanitizeFilename(base, 120 - suffix.length);
        const candidate = path.join(dir, stem + suffix);
        if (!fs.existsSync(candidate)) return candidate;
        counter++;
    }
}

async function readCover(url, signal) {
    if (!url) return null;
    const timeout = AbortSignal.timeout(8000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
        const response = await fetch(url, { signal: combined });
        if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) return null;
        const chunks = [];
        let length = 0;
        for await (const chunk of response.body) {
            length += chunk.byteLength;
            if (length > 5 * 1024 * 1024) return null;
            chunks.push(chunk);
        }
        const data = Buffer.concat(chunks);
        coverMime(data);
        return data;
    } catch {
        signal?.throwIfAborted();
        return null;
    }
}

// Inspect ranges on the open temporary file. Only FLAC metadata needs to be
// retained while the original frames are streamed to the tagged file.
async function inspectFile(filename, size, signal) {
    const file = await fs.promises.open(filename, "r");
    try {
        async function read(offset, length) {
            signal?.throwIfAborted();
            const bytes = Buffer.alloc(Math.min(length, size - offset));
            let done = 0;
            while (done < bytes.length) {
                const { bytesRead } = await file.read(bytes, done, bytes.length - done, offset + done);
                if (!bytesRead) throw Object.assign(new Error("Incomplete temporary file"), { code: "WRITE_FAILED" });
                done += bytesRead;
            }
            return bytes;
        }
        const { codec, start } = await inspectAudio(size, read, {
            maxFlacMetadata: 16 * 1024 * 1024,
            async checkM4a() {
                const { hasAudioPacket } = await import("./m4a.mjs");
                return hasAudioPacket(size, read);
            },
        });
        const header = codec === "flac" ? await read(0, start) : Buffer.alloc(0);
        return { codec, start, header };
    } finally {
        await file.close();
    }
}

async function writeTags(file, target, { codec, start, header }, metadata, signal, size) {
    const tags = Buffer.from(tagAudioBuffer(header, metadata, codec, ID3Writer));
    await fs.promises.writeFile(target, tags, { signal });
    await pipeline(fs.createReadStream(file, { start }), fs.createWriteStream(target, { flags: "a" }), { signal });
    return size - start + tags.length;
}

function cancellationError() {
    return Object.assign(new Error("Job cancelled"), { code: "CANCELLED" });
}

class DownloadQueue {
    constructor(options = {}) {
        this.tasks = new TaskQueue({ concurrency: options.concurrency || 4 });
        this.onProgress = options.onProgress || (() => { });
        this.jobs = new Map();
        this.history = [];
        this._jobCounter = 1;
        this._finished = 0;
        this.lastGeneration = 0;
    }

    setConcurrency(n) {
        this.tasks.concurrency = Math.max(1, Math.min(16, Number(n) || 4));
        this._tick();
    }

    createJob(type, total) {
        const now = Date.now();
        const id = `job_${now}_${this._jobCounter++}`;
        this.lastGeneration = Math.max(now * 1024, this.lastGeneration + 1);
        const job = Object.assign(new DownloadBatch(total), {
            id, type, active: 0, createdAt: now, generation: this.lastGeneration, revision: 0,
        });
        this.jobs.set(id, job);
        return job;
    }

    enqueue(jobId, taskFn, entry) {
        const job = this.jobs.get(jobId);
        if (!job) return Promise.reject(new Error("Unknown download job"));
        if (job.cancelled) return Promise.reject(cancellationError());
        return new Promise((resolve, reject) => {
            const taskId = randomUUID();
            this.tasks.enqueue({ taskId, job, taskFn, entry, resolve, reject });
            job.accept(taskId);
            this._tick();
            if (!job.active && job.accepted === job.total) this._notify(jobId);
        });
    }

    cancelJob(jobId) {
        const job = this.jobs.get(jobId);
        if (!job?.pending) return false;
        for (const item of this.tasks.removePending(candidate => candidate.job === job)) {
            this.tasks.release(item);
            job.finish(item.taskId, "cancelled");
            item.reject(cancellationError());
        }
        for (const item of this.tasks.active.values()) {
            if (item.job !== job) continue;
            job.finish(item.taskId, "cancelled");
            item.controller.abort(cancellationError());
        }
        this._notify(jobId);
        return true;
    }

    _tick() {
        let item;
        while ((item = this.tasks.take())) {
            item.controller = new AbortController();
            item.job.active++;
            item.job.startedAt ||= Date.now();
            this._notify(item.job.id);
            this._run(item);
        }
    }

    async _run(item) {
        const { job, taskId, controller } = item;
        try {
            await Promise.resolve();
            controller.signal.throwIfAborted();
            const result = await item.taskFn(controller.signal);
            controller.signal.throwIfAborted();
            if (result?.warning) job.warning = result.warning;
            job.finish(taskId, "completed");
            item.resolve(result);
        } catch (error) {
            if (controller.signal.aborted) {
                item.reject(cancellationError());
            } else {
                job.finish(taskId, "failed");
                job.errorCode = error?.code || "NETWORK_ERROR";
                if (item.entry) job.failures.push(item.entry);
                item.reject(error);
            }
        } finally {
            job.active--;
            this.tasks.release(item);
            this._notify(job.id);
            this._tick();
        }
    }

    _snapshot(job) {
        const queued = job.pending && !job.active;
        return {
            jobId: job.id, type: job.type, active: job.active, createdAt: job.createdAt,
            generation: job.generation, revision: job.revision, finishedOrder: job.finishedOrder, ...job.summary,
            trackId: job.trackId || null, title: job.title || "", folder: job.targetDir,
            percent: job.type !== "single" ? Math.floor((job.completed + job.failed + job.cancelled) * 100 / job.total)
                : Number.isFinite(job.percent) ? job.percent : null,
            bytesReceived: job.bytesReceived || 0,
            phase: queued ? "queued" : job.phase || "preparing",
            retryable: Boolean(job.failed && !job.pending && !job.retried),
            errorCode: job.errorCode || "", warning: job.warning || "",
            ...(job.status === "completed" && job.savedFile ? { savedFile: job.savedFile } : {}),
        };
    }

    _notify(jobId) {
        const job = this.jobs.get(jobId);
        if (!job) return;
        job.revision++;
        if (!job.pending && !job.active && !job.archived) {
            job.archived = true;
            job.finishedOrder = ++this._finished;
            this.history.push(job.id);
            if (this.history.length > 20) this.jobs.delete(this.history.shift());
            job.onFinished?.();
            delete job.onFinished;
        }
        try { this.onProgress(this._snapshot(job)); } catch (_) { }
    }

    getState() {
        return Array.from(this.jobs.values(), job => this._snapshot(job));
    }
}

class DownloadManager {
    constructor(api, storage, options = {}) {
        this.api = api;
        this.storage = storage;
        this.audioIdleMs = options.audioIdleMs || 30000;
        this.metadataTimeoutMs = options.metadataTimeoutMs || 35000;
        this.singleTracks = new Map();
        this.collections = new Map();
        this.prefetchedAudio = new Map();
        this.prefetchingAudio = new Map();
        this.localAudio = new Map((storage.readAudioIndex?.() || []).filter(pair =>
            Array.isArray(pair) && rules.trackId(pair[0]) && typeof pair[1]?.path === "string" &&
            path.isAbsolute(pair[1].path) && /\.(?:mp3|flac|m4a|aac)$/i.test(pair[1].path)));
        this.onAudioReady = options.onAudioReady;
        this.defaultMusicDir =
            options.defaultMusicDir ||
            path.join(process.env.USERPROFILE || ".", "Music");
        this.queue = new DownloadQueue({
            concurrency: this.storage.getSettings().downloadCount || 4,
            onProgress: options.onProgress,
        });
    }

    rememberLyricsAudio(id, filename, { size, dev, ino, mtimeMs }) {
        this.localAudio.delete(id);
        this.prefetchedAudio.delete(id);
        if (size <= maxLyricsBytes) {
            this.localAudio.set(id, { path: filename, size, dev, ino, mtimeMs });
            if (this.localAudio.size > 256) this.localAudio.delete(this.localAudio.keys().next().value);
        }
        // A cache or notification failure cannot undo a successful save.
        try { this.storage.saveAudioIndex?.(this.localAudio); } catch { }
        if (this.localAudio.has(id)) {
            try { this.onAudioReady?.(id); } catch { }
        }
    }

    // Older releases had no index. Try only the exact, unambiguous single
    // track name in the configured library. Never accept paths from a page.
    async findLibraryTrack(metadata) {
        const { artist, title } = metadata || {};
        if (![artist, title].every(s => typeof s === "string" && s.trim() && s.length <= 240)) return null;
        const base = path.resolve(this.storage.getSettings().downloadFolder || this.defaultMusicDir);
        if (base.startsWith("\\\\")) return null;
        const core = globalThis.appYaCore;
        const matches = await Promise.all(["mp3", "flac", "m4a", "aac", "wav", "ogg", "opus"].map(async ext => {
            const name = core.sanitizePath(core.buildMediaPath({ author: artist, title, kind: "audio", ext }),
                { preserveExtension: true });
            if (path.basename(name) !== name || name.includes(":")) return null;
            const filename = path.join(base, name);
            const stat = await fs.promises.lstat(filename).catch(() => null);
            if (!stat?.isFile() || stat.size > maxLyricsBytes) return null;
            const { dev, ino, size, mtimeMs } = stat;
            return { path: filename, dev, ino, size, mtimeMs };
        }));
        const files = matches.filter(Boolean);
        return files.length === 1 ? files[0] : null;
    }

    async availableLyricsFile(id, metadata) {
        const entry = this.localAudio.get(id);
        if (entry) {
            const stat = await fs.promises.lstat(entry.path).catch(() => null);
            if (stat?.isFile() && stat.size === entry.size && stat.dev === entry.dev &&
                stat.ino === entry.ino && stat.mtimeMs === entry.mtimeMs) return entry;
            if (this.localAudio.get(id) === entry) this.localAudio.delete(id);
        }
        return this.findLibraryTrack(metadata);
    }

    async readLyricsAudio(id, metadata) {
        if (!rules.trackId(id)) return null;
        try {
            const entry = await this.availableLyricsFile(id, metadata);
            const local = await this.readAudioFile(entry);
            if (local || metadata?.localOnly) return local;
            const cached = this.prefetchedAudio.get(id);
            if (cached && cached.expires > Date.now()) {
                cached.expires = Date.now() + 5 * 60 * 1000;
                return cached.bytes.slice().buffer;
            }
            return null;
        } catch { return null; }
    }

    rememberPrefetchedAudio(id, bytes) {
        this.prefetchedAudio.delete(id);
        this.prefetchedAudio.set(id, { bytes, expires: Date.now() + 5 * 60 * 1000 });
        let total = 0;
        for (const entry of this.prefetchedAudio.values()) total += entry.bytes.byteLength;
        while (this.prefetchedAudio.size > 4 || (total > 128 * 1024 * 1024 && this.prefetchedAudio.size > 1)) {
            const [oldId, old] = this.prefetchedAudio.entries().next().value;
            this.prefetchedAudio.delete(oldId);
            total -= old.bytes.byteLength;
        }
        try { this.onAudioReady?.(id); } catch { }
    }

    // Obtain the full recording for background lyrics analysis without
    // saving it to the user's library. Streams and missing local files use
    // a compact quality so the whole track can be analyzed at CPU speed.
    async prefetchLyricsAudio(id, metadata) {
        id = rules.trackId(id);
        if (!id || !this.api || typeof this.api.getFileInfo !== "function") return false;
        if (await this.availableLyricsFile(id, metadata)) return true;
        const cached = this.prefetchedAudio.get(id);
        if (cached && cached.expires > Date.now()) {
            cached.expires = Date.now() + 5 * 60 * 1000;
            return true;
        }
        if (this.prefetchingAudio.has(id)) return this.prefetchingAudio.get(id);
        const task = this._prefetchLyricsAudio(id, metadata).finally(() => {
            if (this.prefetchingAudio.get(id) === task) this.prefetchingAudio.delete(id);
        });
        this.prefetchingAudio.set(id, task);
        return task;
    }

    async _prefetchLyricsAudio(id) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(Object.assign(new Error("Audio prefetch timed out"),
            { code: "NETWORK_ERROR" })), 30000);
        try {
            const { downloadInfo } = await abortable(() => rules.resolveTrack(id,
                () => this.api.getFileInfo(id, "lq", controller.signal),
                () => this.api.getTrackInfo(id, controller.signal)), controller.signal);
            const response = await abortable(() => fetch(downloadInfo.url, { signal: controller.signal }), controller.signal);
            if (!response.ok || !response.body ||
                /^(?:text\/|application\/(?:json|xml))/i.test(response.headers.get("content-type") || "")) {
                await response.body?.cancel?.().catch?.(() => { });
                return false;
            }
            const length = Number(response.headers.get("content-length"));
            if (length > maxLyricsBytes) {
                await response.body.cancel?.().catch?.(() => { });
                return false;
            }
            const reader = response.body.getReader();
            const chunks = [];
            let total = 0;
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (!value?.byteLength) continue;
                    total += value.byteLength;
                    if (total > maxLyricsBytes) {
                        await reader.cancel().catch(() => { });
                        return false;
                    }
                    chunks.push(value);
                }
            } finally { await reader.cancel().catch(() => { }); }
            if (!total) return false;
            const bytes = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.byteLength;
            }
            if (!this.localAudio.has(id)) this.rememberPrefetchedAudio(id, bytes);
            return true;
        } catch { return false; }
        finally { clearTimeout(timer); }
    }

    async readAudioFile(entry) {
        let file;
        try {
            if (!entry || !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > maxLyricsBytes) return null;
            if (!(await fs.promises.lstat(entry.path)).isFile()) return null;
            file = await fs.promises.open(entry.path, "r");
            const stat = await file.stat();
            if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino ||
                stat.size !== entry.size || stat.mtimeMs !== entry.mtimeMs) return null;
            const bytes = new Uint8Array(stat.size);
            let offset = 0;
            while (offset < stat.size) {
                const { bytesRead } = await file.read(bytes, offset, stat.size - offset, offset);
                if (!bytesRead) return null;
                offset += bytesRead;
            }
            const after = await file.stat();
            return after.size === stat.size && after.mtimeMs === stat.mtimeMs ? bytes.buffer : null;
        } catch { return null; }
        finally { await file?.close().catch(() => {}); }
    }

    getDownloadFolder(overrideFolder) {
        let targetDir = overrideFolder ?? this.storage.getSettings().downloadFolder ?? this.defaultMusicDir;
        if (!targetDir || targetDir.trim() === "") {
            targetDir = this.defaultMusicDir;
        }
        const resolved = path.resolve(targetDir);
        if (!fs.existsSync(resolved)) {
            fs.mkdirSync(resolved, { recursive: true });
        }
        return resolved;
    }

    async downloadSingleTrack(trackId, options = {}) {
        trackId = rules.trackId(trackId);
        if (!trackId) throw new Error("Invalid track ID");
        const settings = { ...(options.retrySettings || this.storage.getSettings()) };
        const baseDir = this.getDownloadFolder(settings.downloadFolder);
        settings.downloadFolder = baseDir;
        const key = JSON.stringify([trackId, baseDir, rules.audioQuality(settings.audioQuality),
            String(settings.coverQuality ?? 400)]);
        const existing = this.singleTracks.get(key);
        if (existing?.pending) return this._receipt(existing);
        const job = this.queue.createJob("single", 1);
        Object.assign(job, { settings, targetDir: baseDir, title: "Трек " + trackId });
        job.trackId = trackId;
        this.singleTracks.set(key, job);
        this.queue
            .enqueue(job.id, async (signal) => {
                const saved = await this._executeTrackDownload(trackId, settings, {
                    ...options, baseDir, targetDir: baseDir,
                    onTitle: title => { job.title = title; },
                    isAlbum: false,
                    collectionType: "single",
                    signal,
                    onSaving: () => {
                        job.phase = "saving";
                        this.queue._notify(job.id);
                    },
                    onProgress: (received, total) => {
                        if (received <= 0 || job.status !== "active") return;
                        const percent = total > 0 ? Math.min(99, Math.floor(received * 100 / total)) : null;
                        const notify = job.phase !== "transferring" || percent !== job.percent;
                        job.phase = "transferring";
                        job.bytesReceived = received;
                        job.percent = percent;
                        if (notify) this.queue._notify(job.id);
                    },
                });
                if (saved.trackId !== trackId || !saved.filePath || !(saved.fileBytes > 0))
                    throw Object.assign(new Error("Saved track could not be verified"), { code: "WRITE_FAILED" });
                job.savedFile = { name: path.basename(saved.filePath), path: saved.filePath, bytes: saved.fileBytes };
                return saved;
            })
            .catch(() => { })
            .finally(() => { if (this.singleTracks.get(key) === job) this.singleTracks.delete(key); });

        return this._receipt(job);
    }

    async downloadCollection(payload) {
        const { type, id, owner, title } = payload;
        if (!["album", "playlist"].includes(type) || !id)
            throw Object.assign(new Error("Invalid collection"), { code: "TRACK_UNAVAILABLE" });
        const settings = this.storage.getSettings();
        const baseDir = this.getDownloadFolder(settings.downloadFolder);
        const targetDir = path.join(baseDir, type, sanitizePathComponent(title || type, "Collection"));
        const user = type === "playlist" ? owner || "yamusic-default" : "";
        const key = JSON.stringify([type, user, String(id), targetDir, rules.audioQuality(settings.audioQuality),
            settings.coverQuality, settings.numberingTracks]);
        const existing = this.collections.get(key);
        if (existing && (!existing.job || existing.job.pending)) return existing.promise;
        // Reserve before awaiting the API so that the header and menu share one request.
        const entry = {};
        this.collections.set(key, entry);
        const release = () => { if (this.collections.get(key) === entry) this.collections.delete(key); };
        entry.promise = Promise.resolve().then(async () => {
            const list = type === "album" ? await this.api.getAlbum(id) : await this.api.getPlaylist(user, id);
            const ids = list?.authoritativeTrackIds;
            if (!ids?.length) throw Object.assign(new Error(rules.errorMessages.TRACK_UNAVAILABLE),
                { code: "TRACK_UNAVAILABLE" });
            const items = ids.map((trackId, index) => ({ trackId, index }));
            const plan = { type, title: title || list.title || type, baseDir, targetDir, settings };
            entry.job = this._startCollection(plan, items, release);
            return this._receipt(entry.job);
        }).catch(error => { release(); throw error; });
        return entry.promise;
    }

    _receipt(job) {
        return { accepted: true, jobId: job.id, generation: job.generation, total: job.total };
    }

    _startCollection(plan, items, onFinished) {
        const { type, baseDir, targetDir, settings } = plan;
        ensureTargetDirectory(baseDir, targetDir);
        const job = this.queue.createJob(type, items.length);
        Object.assign(job, { plan, title: plan.title, targetDir, failures: [], onFinished });
        for (const entry of items) {
            this.queue.enqueue(job.id, signal => this._executeTrackDownload(entry.trackId, settings, {
                baseDir, targetDir, collectionType: type, signal,
                onProgress: received => {
                    if (job.bytesReceived || received <= 0 || !job.pending) return;
                    job.bytesReceived = received;
                    job.phase = "transferring";
                    this.queue._notify(job.id);
                },
            }), entry).catch(() => { /* The queue records the failing position, including repeated IDs. */ });
        }
        return job;
    }

    async retryFailed(jobId) {
        const job = this.queue.jobs.get(jobId);
        if (!job?.failed || job.pending || job.retried)
            throw new Error("Нет треков для повтора.");
        job.retried = true;
        try {
            if (job.type === "single") return await this.downloadSingleTrack(job.trackId, { retrySettings: job.settings });
            const entries = job.failures.slice().sort((a, b) => a.index - b.index);
            return this._receipt(this._startCollection(job.plan, entries));
        } catch (error) {
            job.retried = false;
            throw error;
        } finally {
            this.queue._notify(jobId);
        }
    }

    async _executeTrackDownload(trackId, settings, options = {}) {
        const signal = options.signal;
        if (signal?.aborted) {
            const err = new Error("Download aborted");
            err.code = "CANCELLED";
            throw err;
        }

        const quality = settings.audioQuality || "lossless";
        const metadata = new AbortController();
        const abortMetadata = () => metadata.abort(signal.reason);
        signal?.addEventListener("abort", abortMetadata, { once: true });
        const metadataTimer = setTimeout(() => metadata.abort(Object.assign(
            new Error("Yandex metadata request timed out"), { code: "NETWORK_ERROR" })), this.metadataTimeoutMs);
        let downloadInfo, trackInfo;
        try {
            ({ downloadInfo, trackInfo } = await abortable(() => rules.resolveTrack(trackId,
                () => this.api.getFileInfo(trackId, quality, metadata.signal),
                () => this.api.getTrackInfo(trackId, metadata.signal)), metadata.signal));
        } finally {
            clearTimeout(metadataTimer);
            metadata.abort();
            signal?.removeEventListener("abort", abortMetadata);
        }
        options.onTitle?.([rules.trackMetadata(trackInfo).artist, trackInfo?.title].filter(Boolean).join(" — "));
        const baseDir = options.baseDir || this.getDownloadFolder(settings.downloadFolder);
        const normalizedTargetDir = ensureTargetDirectory(baseDir, options.targetDir || baseDir);
        const partPath = path.join(normalizedTargetDir, `.appya-${randomUUID()}.part`);
        const taggedTemp = `${partPath}.tags.tmp`;
        const transfer = new AbortController();
        const abortTransfer = () => transfer.abort(signal.reason);
        signal?.addEventListener("abort", abortTransfer, { once: true });
        let idleTimer;
        const resetIdle = () => {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => transfer.abort(Object.assign(new Error("Audio download stalled"),
                { code: "NETWORK_ERROR" })), this.audioIdleMs);
        };

        let writeStream = null;
        try {
            if (signal?.aborted) {
                const err = new Error("Download aborted");
                err.code = "CANCELLED";
                throw err;
            }

            // 4. True Streaming Download (Requirement 6 & 54):
            // Stream response body directly to temp file without loading whole file into memory!
            resetIdle();
            const audioRes = await abortable(() => fetch(downloadInfo.url, { signal: transfer.signal }), transfer.signal);
            if (!audioRes.ok) {
                const err = new Error(
                    `Audio download failed: HTTP ${audioRes.status}`,
                );
                err.code = "NETWORK_ERROR";
                throw err;
            }
            if (!audioRes.body || /^(?:text\/|application\/(?:json|xml))/i.test(audioRes.headers.get("content-type") || ""))
                throw Object.assign(new Error("Yandex did not return audio"), { code: "MEDIA_RESPONSE_NOT_AUDIO" });

            writeStream = fs.createWriteStream(partPath);
            const nodeStream = Readable.fromWeb(audioRes.body);

            let receivedBytes = 0;
            const totalBytes =
                Number(audioRes.headers.get("content-length")) || 0;

            nodeStream.on("data", (chunk) => {
                if (!chunk.length) return;
                resetIdle();
                receivedBytes += chunk.length;
                options.onProgress?.(receivedBytes, totalBytes);
            });

            await pipeline(nodeStream, writeStream, { signal: transfer.signal });
            clearTimeout(idleTimer);
            writeStream = null; // Successfully closed
            if (!receivedBytes || (totalBytes > 0 && receivedBytes !== totalBytes && !audioRes.headers.get("content-encoding")))
                throw Object.assign(new Error("Empty or incomplete audio response"), { code: "MEDIA_RESPONSE_NOT_AUDIO" });
            options.onSaving?.();

            if (signal?.aborted) {
                const err = new Error("Download aborted");
                err.code = "CANCELLED";
                throw err;
            }

            const audio = await inspectFile(partPath, receivedBytes, signal);
            const { codec } = audio;
            const file = rules.trackFile(trackInfo, codec, settings,
                options.isAlbum ? "album" : options.collectionType, { allowM4a: true });
            const core = globalThis.appYaCore;
            const finalFilename = core.sanitizePath(core.buildMediaPath({ ...file, kind: "audio" }),
                { preserveExtension: true });
            let output = partPath;
            let expected = receivedBytes;
            let warning = "";
            if (["mp3", "flac"].includes(codec)) {
                const coverData = await readCover(file.coverUrl, signal);
                try {
                    expected = await writeTags(partPath, taggedTemp, audio, { ...file.metadata, coverData },
                        signal, receivedBytes);
                    output = taggedTemp;
                } catch (error) {
                    signal?.throwIfAborted();
                    if (["MEDIA_RESPONSE_NOT_AUDIO", "AUDIO_FORMAT_UNSUPPORTED", "FLAC_STREAM_INVALID"].includes(error.code))
                        throw error;
                    warning = "Файл сохранён без новых тегов";
                    console.warn("[AppYa/download] Tagging warning:", error.message);
                }
            }

            // Only publish a verified candidate. The original byte count includes the old tags.
            const written = await fs.promises.stat(output);
            if (!written.isFile() || !expected || written.size !== expected)
                throw Object.assign(new Error("Final audio file could not be verified"), { code: "WRITE_FAILED" });
            signal?.throwIfAborted();
            const targetPath = resolveCollision(path.join(normalizedTargetDir, finalFilename));
            fs.renameSync(output, targetPath);
            this.rememberLyricsAudio(trackId, targetPath, written);
            return {
                success: true, trackId, filePath: targetPath, fileBytes: written.size,
                codec, mime: file.mime, warning, bytesTotal: totalBytes || receivedBytes,
            };
        } catch (err) {
            // Clean up open write streams and partial files on failure or cancel
            if (writeStream) {
                try {
                    writeStream.destroy();
                } catch (_) { }
            }
            if (signal?.aborted) {
                const cancelErr = new Error("Download cancelled");
                cancelErr.code = "CANCELLED";
                throw cancelErr;
            }
            if (transfer.signal.reason?.code === "NETWORK_ERROR") throw transfer.signal.reason;
            err.code = err.code || "WRITE_FAILED";
            throw err;
        } finally {
            clearTimeout(idleTimer);
            transfer.abort();
            signal?.removeEventListener("abort", abortTransfer);
            try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) { }
            try { if (fs.existsSync(taggedTemp)) fs.unlinkSync(taggedTemp); } catch (_) { }
        }
    }
}

module.exports = {
    sanitizePathComponent,
    resolveCollision,
    DownloadQueue,
    DownloadManager,
};
