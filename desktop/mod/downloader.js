"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { randomUUID } = require("node:crypto");
const { tagAudioBuffer, coverMime } = require("../../js/core/audio-tagger.js");
const ID3Writer = require("../../js/vendor/browser-id3-writer.6.0.0.js");
const { getQualityProfile } = require("./api.js");
const rules = require("../../js/sites/yandex/download-common.js");
require("../../js/core/media.js");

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

function resolveCollision(targetFilePath) {
	if (!fs.existsSync(targetFilePath)) return targetFilePath;

	const dir = path.dirname(targetFilePath);
	const ext = path.extname(targetFilePath);
	const base = path.basename(targetFilePath, ext);

	let counter = 1;
	while (true) {
		const candidate = path.join(dir, `${base} (${counter})${ext}`);
		if (!fs.existsSync(candidate)) return candidate;
		counter++;
	}
}

async function readCover(uri, size, signal) {
	const url = rules.coverUrl(uri, size);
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

// Read only the FLAC metadata blocks. The original audio frames are copied as a stream.
async function readFlacHeader(filename) {
	const file = await fs.promises.open(filename, "r");
	try {
		const marker = Buffer.alloc(4);
		await file.read(marker, 0, 4, 0);
		if (marker.toString("ascii") !== "fLaC") return null;
		const block = Buffer.alloc(4);
		let end = 4;
		do {
			const { bytesRead } = await file.read(block, 0, 4, end);
			if (bytesRead !== 4) return null;
			end += 4 + block.readUIntBE(1, 3);
			if (end > 16 * 1024 * 1024) return null;
		} while (!(block[0] & 0x80));
		const header = Buffer.alloc(end);
		const { bytesRead } = await file.read(header, 0, end, 0);
		return bytesRead === end ? header : null;
	} finally {
		await file.close();
	}
}

async function writeTags(file, target, codec, metadata, signal) {
	const header = codec === "flac" ? await readFlacHeader(file) : Buffer.alloc(0);
	if (!header) return;
	const tags = tagAudioBuffer(header, metadata, codec, ID3Writer);
	await fs.promises.writeFile(target, Buffer.from(tags), { signal });
	const audio = fs.createReadStream(file, { start: header.length });
	await pipeline(audio, fs.createWriteStream(target, { flags: "a" }), { signal });
	signal?.throwIfAborted();
	await fs.promises.rename(target, file);
}

class DownloadQueue {
	constructor(options = {}) {
		this.concurrency = options.concurrency || 4;
		this.onProgress = options.onProgress || (() => {});
		this.queue = [];
		this.active = new Map(); // taskId -> { item, controller }
		this.jobs = new Map();
		this._jobCounter = 1;
		this._aborted = false;
	}

	setConcurrency(n) {
		this.concurrency = Math.max(1, Math.min(16, Number(n) || 4));
		this._tick();
	}

	createJob(type, total) {
		const id = `job_${Date.now()}_${this._jobCounter++}`;
		const job = {
			id,
			type,
			total,
			completed: 0,
			failed: 0,
			active: 0,
			status: "active",
			createdAt: Date.now(),
			controllers: new Set(),
		};
		this.jobs.set(id, job);
		return job;
	}

	enqueue(jobId, taskFn) {
		return new Promise((resolve, reject) => {
			const job = this.jobs.get(jobId);
			if (job && job.status === "cancelled") {
				const err = new Error("Job cancelled");
				err.code = "CANCELLED";
				return reject(err);
			}
			this.queue.push({
				jobId,
				taskFn,
				resolve,
				reject,
				cancelled: false,
			});
			this._tick();
		});
	}

	cancelJob(jobId) {
		const job = this.jobs.get(jobId);
		if (job) {
			job.status = "cancelled";
			// Abort all active tasks associated with this job
			for (const controller of job.controllers) {
				try {
					controller.abort();
				} catch (_) {}
			}
			job.controllers.clear();
		}

		// Cancel pending in queue
		for (const item of this.queue) {
			if (item.jobId === jobId) {
				item.cancelled = true;
				const err = new Error("Job cancelled");
				err.code = "CANCELLED";
				item.reject(err);
			}
		}

		this._notify(jobId);
	}

	_tick() {
		if (this._aborted) return;
		while (this.active.size < this.concurrency && this.queue.length > 0) {
			const item = this.queue.shift();
			if (item.cancelled) continue;

			const job = this.jobs.get(item.jobId);
			if (job && job.status === "cancelled") {
				item.cancelled = true;
				const err = new Error("Job cancelled");
				err.code = "CANCELLED";
				item.reject(err);
				continue;
			}

			const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
			const controller = new AbortController();
			if (job) job.controllers.add(controller);

			this.active.set(taskId, { item, controller });
			if (job) job.active++;
			this._notify(item.jobId);

			Promise.resolve().then(() => item.taskFn(controller.signal))
				.then((res) => {
					this.active.delete(taskId);
					if (job) {
						job.controllers.delete(controller);
						job.active--;
						// State machine guard: cancelled state is strictly terminal!
						if (job.status !== "cancelled") {
							job.completed++;
							if (job.completed + job.failed >= job.total) {
								job.status =
									job.failed === 0
										? "completed"
										: "completed_with_errors";
							}
						}
					}
					this._notify(item.jobId);
					if (job && job.status === "cancelled") {
						const err = new Error("Job cancelled");
						err.code = "CANCELLED";
						item.reject(err);
					} else {
						item.resolve(res);
					}
					this._tick();
				})
				.catch((err) => {
					this.active.delete(taskId);
					if (job) {
						job.controllers.delete(controller);
						job.active--;
						job.failed++;
						// State machine guard: cancelled state is strictly terminal!
						if (job.status !== "cancelled") {
							if (job.completed + job.failed >= job.total) {
								job.status =
									job.completed > 0
										? "completed_with_errors"
										: "failed";
							job.errorCode = err?.code || "";
							}
						}
					}
					this._notify(item.jobId);
					item.reject(err);
					this._tick();
				});
		}
	}

	_notify(jobId) {
		const job = this.jobs.get(jobId);
		if (job) {
			try {
				this.onProgress({
					jobId: job.id,
					type: job.type,
					trackId: job.trackId || null,
					percent: Number.isFinite(job.percent) ? job.percent : null,
					bytesReceived: job.bytesReceived || 0,
					phase: job.phase || "preparing",
					errorCode: job.errorCode || "",
					...(job.status === "completed" && job.savedFile ? { savedFile: job.savedFile } : {}),
					total: job.total,
					completed: job.completed,
					failed: job.failed,
					active: job.active,
					status: job.status,
				});
			} catch (_) {}
		}
	}

	getState() {
		return Array.from(this.jobs.values())
			.map((j) => ({
				jobId: j.id,
				type: j.type,
				total: j.total,
				completed: j.completed,
				failed: j.failed,
				active: j.active,
				status: j.status,
				createdAt: j.createdAt,
			}))
			.slice(-20);
	}
}

class DownloadManager {
	constructor(api, storage, options = {}) {
		this.api = api;
		this.storage = storage;
		this.audioIdleMs = options.audioIdleMs || 30000;
		this.metadataTimeoutMs = options.metadataTimeoutMs || 35000;
		this.singleTracks = new Map();
		this.defaultMusicDir =
			options.defaultMusicDir ||
			path.join(process.env.USERPROFILE || ".", "Music");
		this.queue = new DownloadQueue({
			concurrency: this.storage.getSettings().downloadCount || 4,
			onProgress: options.onProgress,
		});
	}

	getDownloadFolder(overrideFolder) {
		const settings = this.storage.getSettings();
		let targetDir =
			overrideFolder || settings.downloadFolder || this.defaultMusicDir;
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
		const existing = this.singleTracks.get(trackId);
		if (existing?.status === "active") return { accepted: true, jobId: existing.id, total: 1 };
		const settings = this.storage.getSettings();
		const job = this.queue.createJob("single", 1);
		job.trackId = trackId;
		this.singleTracks.set(trackId, job);
		this.queue
			.enqueue(job.id, async (signal) => {
				const saved = await this._executeTrackDownload(trackId, settings, {
					...options,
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
			.catch(() => {})
			.finally(() => { if (this.singleTracks.get(trackId) === job) this.singleTracks.delete(trackId); });

		return {
			accepted: true,
			jobId: job.id,
			total: 1,
		};
	}

	async downloadCollection(payload, options = {}) {
		const { type, id, owner, title } = payload;
		let trackIds = [];

		// Main process ALWAYS fetches authoritative list from API for album/playlist (Requirement 2)
		// Ignore any partial trackIds passed from virtualized DOM
		if (type === "album") {
			if (!id) {
				const err = new Error("Missing album ID");
				err.code = "TRACK_UNAVAILABLE";
				throw err;
			}
			const albumData = await this.api.getAlbum(id);
			if (albumData?.authoritativeTrackIds?.length > 0) {
				trackIds = albumData.authoritativeTrackIds;
			}
		} else if (type === "playlist") {
			if (!id) {
				const err = new Error("Missing playlist ID");
				err.code = "TRACK_UNAVAILABLE";
				throw err;
			}
			const playlistData = await this.api.getPlaylist(
				owner || "yamusic-default",
				id,
			);
			if (playlistData?.authoritativeTrackIds?.length > 0) {
				trackIds = playlistData.authoritativeTrackIds;
			}
		} else if (
			Array.isArray(payload.trackIds) &&
			payload.trackIds.length > 0
		) {
			trackIds = payload.trackIds;
		}

		if (trackIds.length === 0) {
			const err = new Error("No tracks found in collection");
			err.code = "TRACK_UNAVAILABLE";
			throw err;
		}

		const settings = this.storage.getSettings();
		const baseFolder = this.getDownloadFolder();
		const safeSubDir = sanitizePathComponent(
			title || type || "Collection",
			"Collection",
		);
		const targetDir = path.join(
			baseFolder,
			sanitizePathComponent(type || "collection"),
			safeSubDir,
		);

		// Security: verify target directory does not escape download root
		const normalizedTargetDir = path.resolve(targetDir);
		const normalizedBase = path.resolve(baseFolder);
		if (!normalizedTargetDir.startsWith(normalizedBase)) {
			const err = new Error("Directory traversal detected");
			err.code = "INVALID_PATH";
			throw err;
		}

		if (!fs.existsSync(normalizedTargetDir)) {
			fs.mkdirSync(normalizedTargetDir, { recursive: true });
		}

		const job = this.queue.createJob(type, trackIds.length);

		// Background worker processing without returning Promise to IPC!
		const isAlbum = type === "album";
		for (const tid of trackIds) {
			this.queue
				.enqueue(job.id, async (signal) => {
					return this._executeTrackDownload(tid, settings, {
						...options,
						targetDir: normalizedTargetDir,
						isAlbum,
						collectionType: type,
						signal,
						onProgress: (received) => {
							if (job.bytesReceived || received <= 0 || job.status !== "active") return;
							job.bytesReceived = received;
							job.phase = "transferring";
							this.queue._notify(job.id);
						},
					});
				})
				.catch((err) => {
					console.warn(
						`[AppYa/download] Track ${tid} failed:`,
						err.message,
					);
					return null;
				});
		}

		// Serialized DTO response safe for Electron IPC structured clone
		return {
			accepted: true,
			jobId: job.id,
			total: trackIds.length,
		};
	}

	async _executeTrackDownload(trackId, settings, options = {}) {
		const signal = options.signal;
		if (signal?.aborted) {
			const err = new Error("Download aborted");
			err.code = "CANCELLED";
			throw err;
		}

		const quality = settings.audioQuality || "lossless";
		const profile = getQualityProfile(quality);

		// 1. Fetch download info & metadata in parallel
		const metadata = new AbortController();
		const abortMetadata = () => metadata.abort(signal.reason);
		signal?.addEventListener("abort", abortMetadata, { once: true });
		const metadataTimer = setTimeout(() => metadata.abort(Object.assign(
			new Error("Yandex metadata request timed out"), { code: "NETWORK_ERROR" })), this.metadataTimeoutMs);
		let downloadInfo, trackInfo;
		try {
			[downloadInfo, trackInfo] = await abortable(() => Promise.all([
				this.api.getFileInfo(trackId, quality, metadata.signal),
				this.api.getTrackInfo(trackId, metadata.signal).catch((error) => {
					if (["SITE_LOGIN_REQUIRED", "TRACK_PREVIEW_ONLY", "AUTH_EXPIRED"].includes(error.code)) throw error;
					return null;
				}),
			]), metadata.signal);
		} finally {
			clearTimeout(metadataTimer);
			metadata.abort();
			signal?.removeEventListener("abort", abortMetadata);
		}

		if (!downloadInfo || !downloadInfo.url) {
			const err = new Error(`No download URL for track ${trackId}`);
			err.code = "TRACK_UNAVAILABLE";
			throw err;
		}

		if (downloadInfo.preview || trackInfo?.preview) rules.responseMedia({ result: { preview: true } });

		// 2. Validate Codec and File Extension (Requirement 5 & 25)
		let actualCodec = (downloadInfo.codec || profile.codec).toLowerCase();
		let targetExtension = profile.ext;
		if (actualCodec === "flac") {
			targetExtension = ".flac";
		} else if (actualCodec === "mp3") {
			targetExtension = ".mp3";
		} else if (actualCodec === "aac" || actualCodec === "m4a") {
			targetExtension = ".m4a";
		}

		// 3. Determine target paths with directory traversal validation
		const baseDir = this.getDownloadFolder();
		let targetDir = options.targetDir || baseDir;
		const normalizedTargetDir = path.resolve(targetDir);
		const normalizedBase = path.resolve(baseDir);
		if (!normalizedTargetDir.startsWith(normalizedBase)) {
			const err = new Error("Invalid output path");
			err.code = "INVALID_PATH";
			throw err;
		}

		if (!fs.existsSync(normalizedTargetDir)) {
			fs.mkdirSync(normalizedTargetDir, { recursive: true });
		}

		const tags = rules.trackMetadata(trackInfo);
		const artist = tags.artist || "Unknown Artist";
		const title = tags.title || "Unknown Track";
		const safeArtist = sanitizePathComponent(artist, "Unknown Artist");
		const safeTitle = sanitizePathComponent(title, "Track");

		let prefix = "";
		const isAlbum = Boolean(options.isAlbum || options.collectionType === "album");
		if (
			isAlbum &&
			settings.numberingTracks &&
			trackInfo?.albums?.[0]?.trackPosition?.index
		) {
			const idx = Number(trackInfo.albums[0].trackPosition.index);
			if (!isNaN(idx) && idx > 0) {
				prefix = `${String(idx).padStart(2, "0")}. `;
			}
		}

		const finalFilename = `${prefix}${safeArtist} - ${safeTitle}${targetExtension}`;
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
			if (!receivedBytes || (totalBytes > 0 && receivedBytes < totalBytes && !audioRes.headers.get("content-encoding")))
				throw Object.assign(new Error("Empty or incomplete audio response"), { code: "MEDIA_RESPONSE_NOT_AUDIO" });
			options.onSaving?.();

			if (signal?.aborted) {
				const err = new Error("Download aborted");
				err.code = "CANCELLED";
				throw err;
			}

			if (trackInfo && ["mp3", "flac"].includes(actualCodec)) {
				const uri = trackInfo.albums?.[0]?.coverUri || trackInfo.coverUri;
				const coverData = await readCover(uri, settings.coverQuality, signal);
				try {
					await writeTags(partPath, taggedTemp, actualCodec, { ...tags, coverData }, signal);
				} catch (error) {
					signal?.throwIfAborted();
					console.warn("[AppYa/download] Tagging warning:", error.message);
				}
			}

			// 6. Atomic Rename to final destination
			signal?.throwIfAborted();
			const targetPath = resolveCollision(path.join(normalizedTargetDir, finalFilename));
			fs.renameSync(partPath, targetPath);
			const written = fs.statSync(targetPath);
			if (!written.isFile() || written.size < receivedBytes)
				throw Object.assign(new Error("Final audio file could not be verified"), { code: "WRITE_FAILED" });

			return {
				success: true,
				trackId,
				filePath: targetPath,
				fileBytes: written.size,
				codec: actualCodec,
				bytesTotal: totalBytes || receivedBytes,
			};
		} catch (err) {
			// Clean up open write streams and partial files on failure or cancel
			if (writeStream) {
				try {
					writeStream.destroy();
				} catch (_) {}
			}
			try {
				if (fs.existsSync(partPath)) {
					fs.unlinkSync(partPath);
				}
			} catch (_) {}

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
			try { if (fs.existsSync(taggedTemp)) fs.unlinkSync(taggedTemp); } catch (_) {}
		}
	}
}

module.exports = {
	sanitizePathComponent,
	resolveCollision,
	DownloadQueue,
	DownloadManager,
};
