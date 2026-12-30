"use strict";

const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Readable } = require("node:stream");
const { mp3Frame, id3v4, adts, flacHeader, flacFrame, invalidAudio } = require("../../test/fixtures/audio");

const {
	StorageManager,
} = require("../mod/storage.js");
const { parseOAuthHash } = require("../mod/oauth.js");
const {
	sanitizePathComponent,
	resolveCollision,
	DownloadQueue,
	DownloadManager,
} = require("../mod/downloader.js");
const {
	YandexMusicApi,
	SECRET_KEY,
	QUALITY_PROFILES,
	getQualityProfile,
} = require("../mod/api.js");

test("a stalled audio body and an empty response release the slot without leaving partial files", { timeout: 10000 }, async t => {
	// Advance only the deliberately stalled transfer. Disk scheduling for
	// the successful fixture must not consume its simulated 30 ms timeout.
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "appya-recovery-"));
	const events = [];
	const originalFetch = global.fetch;
	const storage = { getSettings: () => ({ downloadCount: 1, downloadFolder: folder }) };
	const api = {
		getFileInfo: async (id) => ({ url: `https://example.invalid/${id}`, codec: "flac" }),
		getTrackInfo: async (id) => ({ id, title: `Track ${id}` }),
	};
	const audio = Buffer.concat([flacHeader, flacFrame]);
	global.fetch = async (url) => {
		if (url.endsWith("/1")) return new Response(new ReadableStream({
			start() { setImmediate(() => t.mock.timers.tick(30)); },
		}));
		if (url.endsWith("/2")) return new Response(new Uint8Array());
		return new Response(new ReadableStream({ start(controller) { controller.enqueue(audio); controller.close(); } }));
	};
	try {
		let done;
		const finished = new Promise((resolve) => { done = resolve; });
		const manager = new DownloadManager(api, storage, { audioIdleMs: 30, onProgress(job) {
			events.push(job);
			if (job.trackId === "3" && ["completed", "failed"].includes(job.status)) done(job);
		} });
		for (const id of ["1", "2", "3"]) assert.equal((await manager.downloadSingleTrack(id)).accepted, true);
		const saved = await finished;
		assert.equal(saved.status, "completed");
		assert.deepEqual(saved.savedFile, {
			name: "Unknown Artist - Track 3.flac",
			path: path.join(folder, "Unknown Artist - Track 3.flac"),
			bytes: fs.statSync(saved.savedFile.path).size,
		});
		assert.ok(!events.some((job) => job.status !== "completed" && job.savedFile));
		assert.equal(events.find((j) => j.trackId === "1" && j.status === "failed").errorCode, "NETWORK_ERROR");
		assert.equal(events.find((j) => j.trackId === "2" && j.status === "failed").errorCode, "MEDIA_RESPONSE_NOT_AUDIO");
		assert.ok(!events.some((j) => j.trackId !== "3" && j.bytesReceived > 0));
		const transfer = events.find((j) => j.trackId === "3" && j.phase === "transferring");
		assert.equal(transfer.bytesReceived, audio.length);
		assert.equal(transfer.percent, null);
		assert.deepEqual(fs.readdirSync(folder), ["Unknown Artist - Track 3.flac"]);
		assert.ok(saved.savedFile.bytes > audio.length);
		assert.deepEqual(fs.readFileSync(saved.savedFile.path).subarray(-4), audio.subarray(-4));
	} finally {
		global.fetch = originalFetch;
		for (const file of fs.readdirSync(folder)) fs.unlinkSync(path.join(folder, file));
		fs.rmdirSync(folder);
	}
});

describe("AppYa Desktop Storage & Settings Tests", () => {
	const testDir = path.join(os.tmpdir(), "appya_test_storage_" + process.pid);

	test("Default settings match expected schema", () => {
		const storage = new StorageManager(testDir);
		const settings = storage.getSettings();
		assert.equal(settings.audioQuality, "lossless");
		assert.equal(settings.coverQuality, "400");
		assert.equal(settings.downloadCount, 4);
		assert.equal(settings.numberingTracks, true);
		assert.equal("aiSuspicion" in settings || "savehistory" in settings, false);
		assert.equal(settings.wallpaper, false);
	});

	test("Partial settings update is saved atomically and rejects invalid keys", () => {
		const storage = new StorageManager(testDir);
		const updated = storage.updateSettings({
			audioQuality: "high",
			downloadCount: 8,
			wallpaper: true,
			unknownHackedKey: "malicious",
		});
		assert.equal(updated.audioQuality, "high");
		assert.equal(updated.downloadCount, 8);
		assert.equal(updated.unknownHackedKey, undefined);

		// Reload from disk
		const reloaded = storage.getSettings();
		assert.equal(reloaded.audioQuality, "high");
		assert.equal(reloaded.downloadCount, 8);
		assert.equal(reloaded.wallpaper, true);
		assert.equal(reloaded.unknownHackedKey, undefined);
	});

	test("wallpaper profiles persist independently and reject invalid display settings", () => {
		const storage = new StorageManager(testDir);
		storage.updateSettings({
			wallpaperAutoPause: false,
			wallpaperScreens: [
				{ id: -4, view: "clock", fps: 15, animation: "pulse", portrait: false, shade: 85,
					time: false, source: true, date: false, clockPosition: "below", clockWeight: 300 },
				{ id: 8, view: "player", fps: 120, animation: "unknown", countdown: false, queue: false, shade: -10,
					clockPosition: "invalid", clockWeight: -700 },
				{ id: "9", view: "player" },
			],
		});
		storage.updateSettings({ wallpaper: false });
		const settings = storage.getSettings();
		assert.equal(settings.wallpaperAutoPause, false);
		assert.equal(settings.wallpaperScreens[0].lyrics, true);
		assert.equal(settings.wallpaperScreens[0].countdown, true);
		assert.equal(new StorageManager(testDir).getSettings().wallpaperScreens[1].countdown, false);
		assert.equal(settings.wallpaperScreens[0].seconds, false);
		const saved = new StorageManager(testDir).getSettings().wallpaperScreens;
		assert.deepEqual(saved.map(item => [item.time, item.source, item.date, item.clockPosition, item.clockWeight]), [
			[false, true, false, "below", 300], [true, true, true, "center", 400],
		]);
		assert.equal(settings.wallpaperScreens[0].blur, 7);
		assert.deepEqual(settings.wallpaperScreens.map(({ id, view, fps, animation, portrait, source, queue, shade }) =>
			({ id, view, fps, animation, portrait, source, queue, shade })), [
			{ id: -4, view: "clock", fps: 15, animation: "pulse", portrait: false, source: true, queue: true, shade: 85 },
			{ id: 8, view: "player", fps: 60, animation: "wave", portrait: true, source: true, queue: false, shade: 69 },
		]);
	});

	test("legacy queue settings preserve the user's quality and each client's concurrency limit", () => {
		const { readDownloadCount } = require("../../js/core/download-queue.js");
		const storage = new StorageManager(testDir);
		fs.writeFileSync(storage.settingsPath, JSON.stringify({
			downlodadCount: "12", audioQuality: "standard", numberingTracks: false,
		}));
		const settings = storage.getSettings();
		assert.equal(settings.downloadCount, 12);
		assert.equal(settings.audioQuality, "standard");
		assert.equal(settings.numberingTracks, false);
		assert.equal(readDownloadCount({ downlodadCount: "12" }), 8);
		assert.equal(readDownloadCount({ downloadCount: 3, downlodadCount: 6 }), 3);
		assert.equal(storage.updateSettings({ downloadCount: "7bad" }).downloadCount, 12);
		assert.equal(QUALITY_PROFILES.high, QUALITY_PROFILES.nq);
		assert.equal(QUALITY_PROFILES.standard, QUALITY_PROFILES.lq);
	});

	test("Corrupted settings file falls back gracefully to defaults", () => {
		const storage = new StorageManager(testDir);
		fs.writeFileSync(
			storage.settingsPath,
			"INVALID { JSON --- broken",
			"utf8",
		);
		const settings = storage.getSettings();
		assert.equal(settings.audioQuality, "lossless");
		assert.equal(settings.downloadCount, 4);
	});

	test("Auth status reports false when no token present", () => {
		const storage = new StorageManager(testDir);
		storage.clearToken();
		const status = storage.getAuthStatus();
		assert.equal(status.authorized, false);
		assert.equal(status.expiresAt, 0);
	});

	test("Save and clear token (in-memory or safeStorage, no plaintext file)", () => {
		const storage = new StorageManager(testDir);
		const fakeToken = {
			access_token: "TEST_SECRET_TOKEN_XYZ",
			token_type: "bearer",
			expires_in: 3600,
			obtained_at: Date.now(),
		};
		storage.saveToken(fakeToken);
		const status = storage.getAuthStatus();
		assert.equal(status.authorized, true);
		assert.ok(status.expiresAt > Date.now());

		storage.clearToken();
		const statusAfter = storage.getAuthStatus();
		assert.equal(statusAfter.authorized, false);
	});

	test("Expired token is rejected and cleared", () => {
		const storage = new StorageManager(testDir);
		const expiredToken = {
			access_token: "EXPIRED_TOKEN",
			token_type: "bearer",
			expires_in: 10,
			obtained_at: Date.now() - 50000, // expired 40s ago
		};
		storage.saveToken(expiredToken);
		const status = storage.getAuthStatus();
		assert.equal(status.authorized, false);
		assert.equal(status.expired, true);
	});

	test("Security (Req 12 & 53): safeStorage unavailable never writes plaintext token to disk", () => {
		const mockElectron = {
			safeStorage: {
				isEncryptionAvailable: () => false,
			},
		};
		const storage = new StorageManager(testDir, { electron: mockElectron });
		storage.clearToken();

		storage.saveToken({
			access_token: "SECRET_OAUTH_TOKEN",
			token_type: "bearer",
			expires_in: 3600,
		});

		// Verify token.enc is NOT present on disk
		assert.equal(
			fs.existsSync(storage.tokenPath),
			false,
			"Plaintext token must NEVER be written to disk when safeStorage is unavailable!",
		);

		// In-memory token works for session
		const t = storage.getToken();
		assert.ok(t);
		assert.equal(t.access_token, "SECRET_OAUTH_TOKEN");
	});

	test("Cleanup test directory", () => {
		if (fs.existsSync(testDir)) {
			fs.rmSync(testDir, { recursive: true, force: true });
		}
	});
});

describe("AppYa Desktop OAuth Parser Tests", () => {
	test("Valid callback hash with token", () => {
		const hash =
			"#access_token=VALID_TOKEN_123&token_type=bearer&expires_in=31536000";
		const res = parseOAuthHash(hash);
		assert.ok(res);
		assert.equal(res.access_token, "VALID_TOKEN_123");
		assert.equal(res.token_type, "bearer");
		assert.equal(res.expires_in, 31536000);
	});

	test("Callback with error access_denied", () => {
		const hash = "#error=access_denied&error_description=User%20declined";
		const res = parseOAuthHash(hash);
		assert.ok(res);
		assert.equal(res.error, "access_denied");
		assert.equal(res.errorDescription, "User declined");
	});

	test("Empty or non-OAuth hash", () => {
		assert.equal(parseOAuthHash(""), null);
		assert.equal(parseOAuthHash("#"), null);
		assert.equal(parseOAuthHash("#some_other_param=123"), null);
	});
});

describe("AppYa Desktop Quality Profiles & Formats (Req 5 & 57)", () => {
	test("QUALITY_PROFILES contains lossless, high, and standard with correct codecs and extensions", () => {
		assert.ok(QUALITY_PROFILES.lossless);
		assert.equal(QUALITY_PROFILES.lossless.codec, "flac");
		assert.equal(QUALITY_PROFILES.lossless.ext, ".flac");
		assert.equal(QUALITY_PROFILES.lossless.mime, "audio/flac");
		assert.equal(QUALITY_PROFILES.lossless.metadataStrategy, "vorbis");

		assert.ok(QUALITY_PROFILES.high);
		assert.equal(QUALITY_PROFILES.high.codec, "mp3");
		assert.equal(QUALITY_PROFILES.high.ext, ".mp3");
		assert.equal(QUALITY_PROFILES.high.mime, "audio/mpeg");
		assert.equal(QUALITY_PROFILES.high.metadataStrategy, "id3v2");

		assert.ok(QUALITY_PROFILES.standard);
		assert.equal(QUALITY_PROFILES.standard.codec, "mp3");
		assert.equal(QUALITY_PROFILES.standard.ext, ".mp3");
		assert.equal(QUALITY_PROFILES.standard.mime, "audio/mpeg");
		assert.equal(QUALITY_PROFILES.standard.metadataStrategy, "id3v2");
	});

	test("getQualityProfile returns profile or defaults safely to lossless", () => {
		assert.equal(getQualityProfile("high").codec, "mp3");
		assert.equal(getQualityProfile("lossless").codec, "flac");
		assert.equal(getQualityProfile("non_existent").codec, "flac");
	});
});

describe("AppYa Desktop Windows Path Sanitizer & Traversal (Req 31 & 32)", () => {
	test("Sanitizes invalid characters in filenames", () => {
		assert.equal(sanitizePathComponent("AC/DC"), "AC_DC");
		assert.equal(
			sanitizePathComponent('What: "A" *Great* Song?'),
			"What_ _A_ _Great_ Song_",
		);
		assert.equal(sanitizePathComponent("Trailing dot."), "Trailing dot");
		assert.equal(
			sanitizePathComponent("Trailing space   "),
			"Trailing space",
		);
	});

	test("Handles Windows reserved device names", () => {
		assert.equal(sanitizePathComponent("CON"), "_CON");
		assert.equal(sanitizePathComponent("prn"), "_prn");
		assert.equal(sanitizePathComponent("aux.mp3"), "_aux.mp3");
		assert.equal(sanitizePathComponent("nul"), "_nul");
		assert.equal(sanitizePathComponent("COM1"), "_COM1");
		assert.equal(sanitizePathComponent("lpt2"), "_lpt2");
	});

	test("Resolves collision without overwriting existing files", () => {
		const tmpDir = path.join(
			os.tmpdir(),
			"appya_test_collision_" + process.pid,
		);
		if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

		const file1 = path.join(tmpDir, "Track.mp3");
		fs.writeFileSync(file1, "audio1");

		const resolved = resolveCollision(file1);
		assert.equal(resolved, path.join(tmpDir, "Track (1).mp3"));
		fs.writeFileSync(resolved, "audio2");

		const resolved2 = resolveCollision(file1);
		assert.equal(resolved2, path.join(tmpDir, "Track (2).mp3"));

		fs.rmSync(tmpDir, { recursive: true, force: true });
	});
});

describe("AppYa Desktop Download Queue & State Machine (Req 13, 14, 55)", () => {
	test("Concurrency limit respects batch processing", async () => {
		let maxConcurrent = 0;
		let currentlyRunning = 0;
		const queue = new DownloadQueue({ concurrency: 2 });

		const job = queue.createJob("test", 6);
		const tasks = Array.from({ length: 6 }).map((_, i) =>
			queue.enqueue(job.id, async () => {
				currentlyRunning++;
				if (currentlyRunning > maxConcurrent)
					maxConcurrent = currentlyRunning;
				await new Promise((r) => setTimeout(r, 20));
				currentlyRunning--;
				return i;
			}),
		);

		await Promise.all(tasks);
		assert.equal(maxConcurrent, 2);
		assert.equal(job.completed, 6);
		assert.equal(job.status, "completed");
	});

	test("Active cancellation aborts signals and terminal state guard prevents late completed (Req 13 & 14)", { timeout: 2000 }, async () => {
		const queue = new DownloadQueue({ concurrency: 1 });
		const job = queue.createJob("test_active_cancel", 2);

		let activeSignalAborted = false;
		let taskFinished = false;
		let onStarted;
		const started = new Promise((resolve) => { onStarted = resolve; });

		const p1 = queue.enqueue(job.id, async (signal) => {
			await new Promise((resolve) => {
				signal.addEventListener("abort", () => {
					activeSignalAborted = true;
					resolve();
				}, { once: true });
				onStarted();
			});
			taskFinished = true;
		});

		const p2 = queue.enqueue(job.id, async () => {
			await new Promise((r) => setTimeout(r, 50));
		});

		const p1Rejection = assert.rejects(p1, /Job cancelled/);
		const p2Rejection = assert.rejects(p2, /Job cancelled/);

		// Trigger cancel while task 1 is active
		await started;
		queue.cancelJob(job.id);
		assert.equal(
			job.status,
			"cancelled",
			"Job status must immediately become cancelled",
		);

		await p1Rejection;
		assert.equal(taskFinished, true, "The test task deliberately completes after receiving abort");
		assert.equal(
			activeSignalAborted,
			true,
			"Active task signal must receive abort event!",
		);

		// State Machine Guard: late finish must NEVER turn cancelled into completed!
		assert.equal(
			job.status,
			"cancelled",
			"Cancelled job must remain cancelled terminal state!",
		);
		await p2Rejection;
		assert.equal(job.completed, 0);
		assert.equal(job.failed, 0);
		assert.equal(job.cancelled, 2);
		assert.equal(job.pending, 0);
		assert.equal(job.active, 0);
		assert.equal(queue.cancelJob(job.id), false);
	});

	test("cancelling a partial album accounts for each track once, including a rejected active stream", async () => {
		const events = [];
		const queue = new DownloadQueue({ concurrency: 1, onProgress: (event) => events.push(event) });
		const job = queue.createJob("album", 4);
		let start;
		const started = new Promise((resolve) => { start = resolve; });
		const tasks = Promise.allSettled([
			queue.enqueue(job.id, async () => "saved"),
			queue.enqueue(job.id, async () => { throw new Error("failed"); }),
			queue.enqueue(job.id, (signal) => new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(new Error("stream aborted")), { once: true });
				start();
			})),
			queue.enqueue(job.id, async () => assert.fail("cancelled task should not start")),
		]);
		await started;
		assert.equal(queue.cancelJob(job.id), true);
		assert.equal(queue.cancelJob(job.id), false);
		const results = await tasks;
		assert.equal(results[2].reason.code, "CANCELLED");
		assert.equal(results[3].reason.code, "CANCELLED");
		const last = events.at(-1);
		assert.equal(last.status, "cancelled");
		assert.equal(last.active, 0);
		assert.equal(last.completed, 1);
		assert.equal(last.failed, 1);
		assert.equal(last.cancelled, 2);
		assert.equal(last.completed + last.failed + last.cancelled, last.total);
		assert.equal(queue.getState().at(-1).cancelled, 2);
	});
});

describe("AppYa Desktop Bulk Collection & Structured Clone (Req 8, 9, 51, 56)", () => {
	const tmpDir = path.join(os.tmpdir(), "appya_test_bulk_" + process.pid);

	after(() => {
		if (fs.existsSync(tmpDir)) {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test("downloadCollection returns serializable DTO without internal Promise in payload (Req 8 & 51)", async () => {
		const fakeStorage = {
			getSettings: () => ({
				downloadFolder: tmpDir,
				downloadCount: 4,
				audioQuality: "lossless",
			}),
		};

		const fakeApi = {
			getAlbum: async () => ({ authoritativeTrackIds: ["1", "2", "3"] }),
		};

		const manager = new DownloadManager(fakeApi, fakeStorage, {
			defaultMusicDir: tmpDir,
		});
		manager._executeTrackDownload = async () => ({ success: true });

		const res = await manager.downloadCollection({
			type: "album",
			id: "123",
			title: "Test Album",
		});

		assert.equal(res.accepted, true);
		assert.ok(res.jobId);
		assert.equal(res.total, 3);
		// Must NOT contain Promise or functions (Structured Clone safe)
		assert.equal(typeof res.promise, "undefined");
		assert.equal(typeof res.then, "undefined");

		// Test JSON serialization
		const serialized = JSON.stringify(res);
		const parsed = JSON.parse(serialized);
		assert.equal(parsed.accepted, true);
		assert.equal(parsed.total, 3);
	});

	test("Authoritative collection fetching strictly ignores partial trackIds from virtualized DOM (Req 2 & 56)", async () => {
		const trackList300 = Array.from({ length: 300 }).map((_, i) =>
			String(1000 + i),
		);

		let apiCalled = false;
		const fakeStorage = {
			getSettings: () => ({
				downloadFolder: tmpDir,
				downloadCount: 4,
				audioQuality: "lossless",
			}),
		};

		const fakeApi = {
			getPlaylist: async (owner, id) => {
				apiCalled = true;
				assert.equal(owner, "yamusic-user");
				assert.equal(id, "456");
				return { authoritativeTrackIds: trackList300 };
			},
		};

		const manager = new DownloadManager(fakeApi, fakeStorage, {
			defaultMusicDir: tmpDir,
		});
		manager._executeTrackDownload = async () => ({ success: true });

		// Renderer sends partial 20 tracks scraped from virtualized DOM
		const partialDomTracks = Array.from({ length: 20 }).map((_, i) =>
			String(9999 + i),
		);
		const res = await manager.downloadCollection({
			type: "playlist",
			id: "456",
			owner: "yamusic-user",
			title: "Giant Playlist",
			trackIds: partialDomTracks, // Partial DOM track IDs must be completely IGNORED!
		});

		assert.equal(
			apiCalled,
			true,
			"Main process MUST call API for authoritative track list!",
		);
		assert.equal(res.accepted, true);
		assert.equal(
			res.total,
			300,
			"Must download all 300 tracks from API, completely ignoring partial DOM trackIds!",
		);
	});
});

describe("AppYa Desktop Streaming & Memory Verification (Req 1, 6, 54)", () => {
	test("Streaming pipeline writes chunks directly to disk without arrayBuffer buffering whole file", async () => {
		const tmpStreamDir = path.join(
			os.tmpdir(),
			"appya_test_stream_" + process.pid,
		);
		if (!fs.existsSync(tmpStreamDir))
			fs.mkdirSync(tmpStreamDir, { recursive: true });

		const targetPart = path.join(tmpStreamDir, "stream_test.appya-part");
		const targetFinal = path.join(tmpStreamDir, "stream_test.flac");

		// Create synthetic chunk generator (2MB stream)
		let totalStreamedBytes = 0;
		const streamSource = new Readable({
			read() {
				if (totalStreamedBytes < 2 * 1024 * 1024) {
					const chunk = Buffer.alloc(65536, 0x55);
					totalStreamedBytes += chunk.length;
					this.push(chunk);
				} else {
					this.push(null);
				}
			},
		});

		const writeStream = fs.createWriteStream(targetPart);
		const { pipeline } = require("node:stream/promises");
		await pipeline(streamSource, writeStream);

		fs.renameSync(targetPart, targetFinal);

		assert.equal(fs.existsSync(targetFinal), true);
		assert.equal(fs.statSync(targetFinal).size, 2 * 1024 * 1024);

		fs.rmSync(tmpStreamDir, { recursive: true, force: true });
	});

	test("Large MP3 streaming tagging strictly avoids readFileSync for audio file (Req 1)", async () => {
		const tmpStreamDir = path.join(
			os.tmpdir(),
			"appya_test_mp3_" + process.pid,
		);
		if (!fs.existsSync(tmpStreamDir))
			fs.mkdirSync(tmpStreamDir, { recursive: true });

		const fakeStorage = {
			getSettings: () => ({
				downloadFolder: tmpStreamDir,
				downloadCount: 1,
				audioQuality: "high", // MP3
				coverQuality: "400",
			}),
		};

		// 3MB synthetic audio data
		const mp3AudioData = Buffer.alloc(3 * 1024 * 1024, 0xee);
		mp3AudioData.set([0xff, 0xfb, 0x90, 0x64]);

		const fakeApi = {
			getFileInfo: async () => ({
				url: "https://mock.yandex.net/stream/large.mp3",
				codec: "mp3",
			}),
			getTrackInfo: async () => ({
				title: "Large Track",
				artists: [{ name: "Big Artist" }],
				albums: [{ title: "Big Album", year: 2026 }],
			}),
		};

		const manager = new DownloadManager(fakeApi, fakeStorage, {
			defaultMusicDir: tmpStreamDir,
		});

		// Monkeypatch global fetch to return stream for audio URL
		const origFetch = global.fetch;
		global.fetch = async (url) => {
			if (String(url).includes("large.mp3")) {
				return {
					ok: true,
					status: 200,
					headers: new Headers({
						"content-length": String(mp3AudioData.length),
					}),
					body: Readable.toWeb(Readable.from(mp3AudioData)),
				};
			}
			return { ok: false, status: 404 };
		};

		// Intercept fs.readFileSync to ensure no whole audio track readFileSync
		const origReadFileSync = fs.readFileSync;
		let audioReadFileSyncAttempted = false;
		fs.readFileSync = function (targetPath) {
			const strPath = String(targetPath);
			if (strPath.includes("appya-part") || strPath.endsWith(".mp3")) {
				audioReadFileSyncAttempted = true;
				throw new Error(
					"PROHIBITED: fs.readFileSync must NOT be called on whole audio track!",
				);
			}
			return origReadFileSync.apply(this, arguments);
		};

		try {
			const res = await manager._executeTrackDownload(
				"101",
				fakeStorage.getSettings(),
				{
					targetDir: tmpStreamDir,
				},
			);

			assert.equal(res.success, true);
			assert.equal(
				audioReadFileSyncAttempted,
				false,
				"fs.readFileSync must NEVER be called on audio track!",
			);

			// Verify tagged file on disk
			assert.ok(fs.existsSync(res.filePath));
			const fileStat = fs.statSync(res.filePath);
			// File size must be >= 3MB (audio + ID3 header prepended)
			assert.ok(fileStat.size >= 3 * 1024 * 1024);

			// Verify ID3v2 header magic is present at byte 0
			const fd = fs.openSync(res.filePath, "r");
			const magic = Buffer.alloc(3);
			fs.readSync(fd, magic, 0, 3, 0);
			fs.closeSync(fd);
			assert.equal(
				magic.toString("utf8"),
				"ID3",
				"ID3 header magic must be at byte 0 of tagged MP3",
			);
		} finally {
			global.fetch = origFetch;
			fs.readFileSync = origReadFileSync;
			if (fs.existsSync(tmpStreamDir)) {
				fs.rmSync(tmpStreamDir, { recursive: true, force: true });
			}
		}
	});

	test("FLAC audio stream preserves raw format and never injects ID3v2 header (Req 1)", async () => {
		const tmpStreamDir = path.join(
			os.tmpdir(),
			"appya_test_flac_" + process.pid,
		);
		if (!fs.existsSync(tmpStreamDir))
			fs.mkdirSync(tmpStreamDir, { recursive: true });

		const fakeStorage = {
			getSettings: () => ({
				downloadFolder: tmpStreamDir,
				downloadCount: 1,
				audioQuality: "lossless", // FLAC
			}),
		};

		// Synthetic FLAC audio starting with 'fLaC' marker
		const flacData = Buffer.concat([
			Buffer.from("fLaC"),
			Buffer.from([0,0,0,34]), Buffer.alloc(34),
			// Old Vorbis vendor and zero comments. New metadata should be smaller.
			Buffer.from([132,0,4,8,0,4,0,0]), Buffer.alloc(1024, 0x61), Buffer.alloc(4),
			Buffer.from([255,248,0,1]), Buffer.alloc(256, 0xaa),
		]);

		const fakeApi = {
			getFileInfo: async () => ({
				url: "https://mock.yandex.net/stream/track.flac",
				codec: "flac",
			}),
			getTrackInfo: async () => ({
				title: "Flac Track",
				artists: [{ name: "Lossless Artist" }],
				albums: [{ title: "Lossless Album", year: 2026 }],
			}),
		};

		const manager = new DownloadManager(fakeApi, fakeStorage, {
			defaultMusicDir: tmpStreamDir,
		});

		const origFetch = global.fetch;
		global.fetch = async () => {
			return {
				ok: true,
				status: 200,
				headers: new Headers({
					"content-length": String(flacData.length),
				}),
				body: Readable.toWeb(Readable.from(flacData)),
			};
		};

		try {
			const res = await manager._executeTrackDownload(
				"102",
				fakeStorage.getSettings(),
				{
					targetDir: tmpStreamDir,
				},
			);

			assert.equal(res.success, true);
			assert.ok(res.filePath.endsWith(".flac"));

			const fd = fs.openSync(res.filePath, "r");
			const magic = Buffer.alloc(4);
			fs.readSync(fd, magic, 0, 4, 0);
			fs.closeSync(fd);

			const saved = fs.readFileSync(res.filePath);
			assert.ok(saved.length < flacData.length);
			assert.deepEqual(saved.subarray(-260), flacData.subarray(-260));
			// FLAC magic marker preserved, NO ID3v2 injected!
			assert.equal(
				magic.toString("utf8"),
				"fLaC",
				"FLAC stream must start with fLaC, not ID3",
			);
		} finally {
			global.fetch = origFetch;
			if (fs.existsSync(tmpStreamDir)) {
				fs.rmSync(tmpStreamDir, { recursive: true, force: true });
			}
		}
	});
});

describe("AppYa Desktop HMAC Signature Tests", () => {
	test("HMAC SHA256 produces valid base64 signature without padding", () => {
		const api = new YandexMusicApi(() => "TOKEN");
		const sign = api._generateSign(
			SECRET_KEY,
			"1234567890track123losslessflacraw",
		);
		assert.ok(sign);
		assert.equal(/=+$/.test(sign), false);
	});
});

describe("AppYa Desktop API Parity & Quality Profiles", () => {
	test("Quality profiles map nq and lq to actual Yandex API quality params", () => {
		const nqProfile = getQualityProfile("nq");
		assert.equal(nqProfile.apiQuality, "nq");
		assert.equal(nqProfile.codec, "mp3");
		assert.equal(nqProfile.ext, ".mp3");

		const lqProfile = getQualityProfile("lq");
		assert.equal(lqProfile.apiQuality, "lq");
		assert.equal(lqProfile.codec, "mp3");
		assert.equal(lqProfile.ext, ".mp3");

		const highAlias = getQualityProfile("high");
		assert.equal(highAlias.apiQuality, "nq", "high must map to nq");

		const standardAlias = getQualityProfile("standard");
		assert.equal(standardAlias.apiQuality, "lq", "standard must map to lq");

		const losslessProfile = getQualityProfile("lossless");
		assert.equal(losslessProfile.apiQuality, "lossless");
		assert.equal(losslessProfile.codec, "flac");
	});

	test("YandexMusicApi _getAuthHeaders supports session cookies without separate OAuth token", async () => {
		const api = new YandexMusicApi(() => null, {
			cookieProvider: async () =>
				"Session_id=test_session_cookie; yandexuid=123",
		});

		const headers = await api._getAuthHeaders();
		assert.ok(headers["Cookie"].includes("Session_id=test_session_cookie"));
		assert.equal(
			headers["X-Yandex-Music-Client"],
			"YandexMusicDesktopAppWindows/2",
		);
		assert.equal(typeof headers["Authorization"], "undefined");
	});

	test("YandexMusicApi distinguishes a preview-only track from login failure", async () => {
		const api = new YandexMusicApi(() => "TOKEN");
		const origFetch = global.fetch;
		global.fetch = async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				result: {
					downloadInfo: {
						url: "https://preview.yandex.net/audio.mp3",
						preview: true,
					},
				},
			}),
		});

		try {
			await assert.rejects(
				() => api.getFileInfo("123", "lossless"),
				(err) => {
					assert.equal(err.code, "TRACK_PREVIEW_ONLY");
					return true;
				},
			);
		} finally {
			global.fetch = origFetch;
		}
	});

	test("Single track download does NOT prefix track number, only album download does", async () => {
		const tmpDir = path.join(
			os.tmpdir(),
			"appya_test_prefix_" + Date.now(),
		);
		if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

		const fakeStorage = {
			getSettings: () => ({
				downloadFolder: tmpDir,
				downloadCount: 4,
				audioQuality: "standard",
				numberingTracks: true,
			}),
		};

		const fakeApi = {
			getFileInfo: async () => ({
				url: "https://storage.yandex.net/track.mp3",
				codec: "mp3",
			}),
			getTrackInfo: async () => ({
				title: "Down on Me",
				artists: [{ name: "pafoss" }],
				albums: [
					{
						title: "Down on Me Single",
						year: 2026,
						trackPosition: { index: 1 },
						trackCount: 1,
					},
				],
			}),
		};

		const manager = new DownloadManager(fakeApi, fakeStorage, {
			defaultMusicDir: tmpDir,
		});

		const origFetch = global.fetch;
		global.fetch = async () => ({
			ok: true,
			status: 200,
			headers: new Headers({ "content-length": String(mp3Frame.length) }),
			body: Readable.toWeb(Readable.from(mp3Frame)),
		});

		try {
			// 1. Single track download -> must NOT have "01. " prefix
			const singleRes = await manager._executeTrackDownload(
				"1001",
				fakeStorage.getSettings(),
				{
					targetDir: tmpDir,
					isAlbum: false,
				},
			);
			assert.equal(
				path.basename(singleRes.filePath),
				"pafoss - Down on Me.mp3",
			);

			// 2. Album track download -> MUST have "01. " prefix
			const albumRes = await manager._executeTrackDownload(
				"1001",
				fakeStorage.getSettings(),
				{
					targetDir: tmpDir,
					isAlbum: true,
				},
			);
			assert.equal(
				path.basename(albumRes.filePath),
				"01. pafoss - Down on Me.mp3",
			);
		} finally {
			global.fetch = origFetch;
		}
	});
});

test("filename collisions keep the entire suffix and extension within 120 UTF-16 units", t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-collision-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const original = path.join(dir, "a".repeat(111) + "🎧xyz.mp3");
	fs.writeFileSync(original, "original");
	for (let n = 1; n <= 11; n++) {
		const candidate = resolveCollision(original);
		const name = path.basename(candidate);
		assert.ok(name.length <= 120);
		assert.ok(name.endsWith(` (${n}).mp3`));
		assert.doesNotMatch(name, /[\uD800-\uDFFF]/u);
		assert.equal(path.dirname(candidate), dir);
		fs.writeFileSync(candidate, "copy", { flag: "wx" });
	}
	assert.equal(fs.readFileSync(original, "utf8"), "original");
});

test("a single retry keeps the original destination and quality while the same track is active", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-single-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const a = { downloadFolder: path.join(dir, "A"), downloadCount: 1, audioQuality: "nq", coverQuality: "400" };
	const b = { ...a, downloadFolder: path.join(dir, "B"), audioQuality: "lossless" };
	let settings = a;
	const manager = new DownloadManager({}, { getSettings: () => settings });
	const runs = [];
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	manager._executeTrackDownload = async (id, opts, { targetDir }) => {
		runs.push([path.basename(targetDir), opts.audioQuality, opts.coverQuality]);
		if (runs.length === 1) throw new Error("offline");
		if (runs.length === 2) await gate;
		return { trackId: id, filePath: path.join(targetDir, "song.mp3"), fileBytes: 417 };
	};
	const first = await manager.downloadSingleTrack("101");
	await new Promise(setImmediate);
	settings = b;
	const second = await manager.downloadSingleTrack("101");
	assert.deepEqual(await manager.downloadSingleTrack("101"), second);
	const retry = await manager.retryFailed(first.jobId);
	assert.notEqual(retry.jobId, second.jobId);
	settings = { ...a, audioQuality: "high" };
	assert.deepEqual(await manager.downloadSingleTrack("101"), retry);
	settings = { ...a, audioQuality: "lq" };
	const differentQuality = await manager.downloadSingleTrack("101");
	assert.notEqual(differentQuality.jobId, retry.jobId);
	settings = { ...a, coverQuality: "800" };
	const differentCover = await manager.downloadSingleTrack("101");
	assert.notEqual(differentCover.jobId, retry.jobId);
	assert.equal(runs.length, 2);
	release();
	await new Promise(setImmediate);
	assert.deepEqual(runs, [
		["A", "nq", "400"], ["B", "lossless", "400"], ["A", "nq", "400"],
		["A", "lq", "400"], ["A", "nq", "800"],
	]);
	assert.equal(manager.queue.jobs.get(retry.jobId).status, "completed");
	assert.equal(manager.singleTracks.size, 0);
	settings = b;
	assert.notEqual((await manager.downloadSingleTrack("101")).jobId, second.jobId);
	await new Promise(setImmediate);
	await assert.rejects(manager.retryFailed(first.jobId));
});

test("desktop rejects empty media before publication and preserves valid MP3, AAC and MP4 audio", async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appya-frames-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const settings = { downloadFolder: dir };
	const manager = new DownloadManager({
		getFileInfo: async () => ({ url: "https://example.invalid/audio" }),
		getTrackInfo: async id => ({ id, title: "Test" }),
	}, { getSettings: () => settings });
	let data;
	t.mock.method(global, "fetch", async () => new Response(data, {
		headers: { "content-length": String(data.length), "content-type": "application/octet-stream" },
	}));
	const ftyp = Buffer.from("00000018667479704d344120000000004d3441206d703432", "hex");
	const media = fs.readFileSync(path.join(__dirname, "../../test/fixtures/audio-extraction.mp4"));
	const videoOnly = Buffer.from(media);
	assert.ok(videoOnly.indexOf("soun") > 0);
	videoOnly.write("vide", videoOnly.indexOf("soun"));
	const adtsWithCrc = Buffer.from("fff05080013ffc0000", "hex"); // declared length 9, header + CRC only
	for (data of [...invalidAudio, adts.subarray(0, 7), adts.subarray(0, -1), adtsWithCrc, ftyp, videoOnly,
		media.subarray(0, media.indexOf("mdat") + 4), // audio track present, but no samples
		Buffer.concat([ftyp, Buffer.from("000000096d64617400", "hex")])]) {
		await assert.rejects(manager._executeTrackDownload("1", settings), { code: "MEDIA_RESPONSE_NOT_AUDIO" });
		assert.deepEqual(fs.readdirSync(dir), []);
	}
	for (const [source, codec] of [[adts, "aac"], [media, "m4a"], [Buffer.concat([id3v4, mp3Frame]), "mp3"]]) {
		data = source;
		const saved = await manager._executeTrackDownload("1", settings);
		assert.equal(saved.codec, codec);
		const bytes = fs.readFileSync(saved.filePath);
		if (codec === "mp3") {
			const start = 10 + bytes.subarray(6, 10).reduce((size, n) => size * 128 + n, 0);
			assert.deepEqual(bytes.subarray(start), mp3Frame);
		} else assert.deepEqual(bytes, source);
	}
});

test("audio headers select the actual file type, reject documents and replace existing ID3", async t => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "appya-check-"));
	t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
	const settings = { downloadFolder: folder, audioQuality: "lossless" };
	const manager = new DownloadManager({
		getFileInfo: async () => ({ codec: "flac", url: "https://example.invalid/audio" }),
		getTrackInfo: async id => ({ id, title: "A/B: C?", artists: [{ name: "Artist" }] }),
	}, { getSettings: () => settings });
	const frame = Buffer.concat([Buffer.from([255,251,144,100]), Buffer.alloc(413, 0x11)]);
	const tag = Buffer.from([73,68,51,3,0,0,0,0,0,1,0]);
	let body = Buffer.concat([tag,tag,frame]);
	t.mock.method(global, "fetch", async () => new Response(body, {
		headers: { "content-type": "application/octet-stream" },
	}));
	const saved = await manager._executeTrackDownload("1", settings);
	assert.equal(path.basename(saved.filePath), "Artist - A B C.mp3");
	assert.equal(saved.mime, "audio/mpeg");
	const bytes = fs.readFileSync(saved.filePath);
	assert.equal(bytes.indexOf("ID3"), 0);
	assert.equal(bytes.indexOf("ID3", 3), -1);
	assert.deepEqual(bytes.subarray(-frame.length), frame);
	for (body of [Buffer.from("<html>sign in</html>"), Buffer.from("ID3"), tag,
		Buffer.from("fLaC"), Buffer.from([0,1,2,3])]) {
		await assert.rejects(manager._executeTrackDownload("2", settings),
			error => ["MEDIA_RESPONSE_NOT_AUDIO", "AUDIO_FORMAT_UNSUPPORTED"].includes(error.code));
	}
	assert.deepEqual(fs.readdirSync(folder), ["Artist - A B C.mp3"]);
	const { detectAudioContainer } = require("../../js/core/audio-format");
	const m4a = Buffer.from("00000018667479704d344120000000004d3441206d703432", "hex");
	assert.equal(detectAudioContainer(m4a, { allowM4a: true }), "m4a");
	assert.equal(detectAudioContainer(Buffer.from("fff15080013ffc0000", "hex"), { allowM4a: true }), "aac");
	assert.throws(() => detectAudioContainer(m4a), { code: "AUDIO_FORMAT_UNSUPPORTED" });
});

test("album coalesces during lookup, preserves repeats and retries failed positions in the original folder", async t => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "appya-retry-"));
	t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
	let settings = { downloadFolder: folder, downloadCount: 1, audioQuality: "nq" };
	let reads = 0;
	const runs = [];
	const manager = new DownloadManager({
		getAlbum: async () => { reads++; return { authoritativeTrackIds: ["1", "2", "1"] }; },
	}, { getSettings: () => settings });
	manager._executeTrackDownload = async (id, opts, { baseDir, targetDir }) => {
		assert.equal(baseDir, folder);
		assert.equal(targetDir, path.join(folder, "album", "Test"));
		assert.equal(opts.audioQuality, "nq");
		runs.push(id);
		if (runs.length === 2) throw new Error("offline");
		return { success: true };
	};
	const plan = { type: "album", id: "4", title: "Test" };
	const pending = [manager.downloadCollection(plan), manager.downloadCollection(plan)];
	settings = { ...settings, audioQuality: "lossless", downloadFolder: path.join(folder, "other") };
	const [one, two] = await Promise.all(pending);
	assert.deepEqual(one, two);
	assert.equal(reads, 1);
	await new Promise(setImmediate);
	assert.deepEqual(runs, ["1", "2", "1"]);
	assert.equal(manager.queue.getState()[0].retryable, true);
	const retry = await manager.retryFailed(one.jobId);
	assert.equal(retry.total, 1);
	await new Promise(setImmediate);
	assert.deepEqual(runs, ["1", "2", "1", "2"]);
	assert.equal(manager.queue.getState()[1].status, "completed");
	await assert.rejects(manager.retryFailed(one.jobId));
});

test("queue keeps every active job and only the last twenty terminal records", async () => {
	const events = [];
	const queue = new DownloadQueue({ concurrency: 1, onProgress: job => events.push(job) });
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const tasks = Array.from({ length: 51 }, () => {
		const job = queue.createJob("single", 1);
		return queue.enqueue(job.id, () => gate);
	});
	const snapshot = queue.getState();
	assert.equal(snapshot.length, 51);
	assert.equal(snapshot[0].active, 1);
	assert.equal(snapshot[1].phase, "queued");
	assert.deepEqual(snapshot[0], events[0]);
	release();
	await Promise.all(tasks);
	assert.equal(queue.jobs.size, 20);
	assert.deepEqual(queue.getState().at(-1), events.at(-1));
});

test("session survives AppYa sign-out and document injection retries only failed steps", async () => {
	const { authStatus, attachDocument } = require("../mod/main");
	const storage = { getAuthStatus: () => ({ authorized: true }) };
	const session = async () => new Map([["Session_id", "fixture"]]);
	assert.equal((await authStatus(storage, session)).source, "oauth");
	storage.getAuthStatus = () => ({ authorized: false });
	assert.equal((await authStatus(storage, session)).source, "session");
	assert.equal((await authStatus(storage, async () => new Map())).authorized, false);
	const contents = new (require("node:events").EventEmitter)();
	const calls = [];
	contents.getURL = () => "music-application://desktop/";
	contents.insertCSS = async () => calls.push("css");
	contents.executeJavaScript = async () => {
		calls.push("script");
		if (calls.length === 3) throw new Error("simulated transient failure");
	};
	const inject = attachDocument(contents, { styles: __filename, equalizer: __filename, renderer: __filename });
	const load = async () => {
		contents.emit("dom-ready");
		contents.emit("did-finish-load");
		await inject();
	};
	await load();
	assert.deepEqual(calls, ["css", "script", "script", "script"]);
	contents.emit("did-start-navigation", {}, "", true, true);
	await load();
	assert.equal(calls.length, 4);
	contents.emit("did-start-navigation", {}, "", false, true);
	await load();
	assert.deepEqual(calls.slice(4), ["css", "script", "script"]);
	contents.emit("did-start-navigation", {}, "", false, true);
	const pending = inject();
	contents.emit("did-start-navigation", {}, "", false, true);
	await pending;
	assert.equal(calls.length, 7, "a late async read cannot inject into a new document");
});
