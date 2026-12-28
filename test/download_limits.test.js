const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("processed media refuses oversized responses before buffering or retrying", async () => {
	let fetched = 0;
	let buffered = 0;
	const context = vm.createContext({
		URL,
		Blob,
		Date,
		Math,
		console,
		setTimeout,
		clearTimeout,
		AbortController,
		fetch: async () => {
			fetched++;
			return {
				ok: true,
				status: 200,
				headers: {
					get: (key) =>
						key === "content-length"
							? String(300 * 1024 * 1024)
							: null,
				},
				arrayBuffer: async () => {
					buffered++;
					return new ArrayBuffer(1);
				},
			};
		},
	});
	const file = path.join(__dirname, "../js/core/download-runner.js");
	vm.runInContext(fs.readFileSync(file, "utf8"), context);
	await assert.rejects(
		() =>
			context.appYaCore.fetchBinaryWithProgress(
				"https://example.com/video.mp4",
			),
		(error) => error.code === "PROCESSING_SIZE_LIMIT",
	);
	assert.equal(fetched, 1);
	assert.equal(buffered, 0);
	await assert.rejects(
		() =>
			context.appYaCore.fetchBinaryWithProgress(
				"https://example.com/video.mp4",
				{ expectedLength: 300 * 1024 * 1024 },
			),
		(error) => error.code === "PROCESSING_SIZE_LIMIT",
	);
	assert.equal(fetched, 1);
});

test("unknown length without a readable stream is rejected before buffering", async () => {
	let buffered = 0;
	let fetched = 0;
	const context = vm.createContext({
		URL,
		Blob,
		Date,
		Math,
		console,
		setTimeout,
		clearTimeout,
		AbortController,
		fetch: async () => {
			fetched++;
			return {
				ok: true,
				status: 200,
				headers: { get: () => null },
				arrayBuffer: async () => {
					buffered++;
					return new ArrayBuffer(1);
				},
			};
		},
	});
	vm.runInContext(
		fs.readFileSync(
			path.join(__dirname, "../js/core/download-runner.js"),
			"utf8",
		),
		context,
	);
	await assert.rejects(
		() =>
			context.appYaCore.fetchBinaryWithProgress(
				"https://example.com/video.mp4",
			),
		(error) => error.code === "PROCESSING_SIZE_UNKNOWN",
	);
	assert.equal(fetched, 1);
	assert.equal(buffered, 0);
});

test("cancelling a processed download aborts fetch without retry", async () => {
	let fetched = 0;
	const context = vm.createContext({
		URL,
		Blob,
		Date,
		Math,
		console,
		setTimeout,
		clearTimeout,
		AbortController,
		fetch: async (_url, options) => {
			fetched++;
			return new Promise((_resolve, reject) =>
				options.signal.addEventListener(
					"abort",
					() => reject(new Error("aborted")),
					{ once: true },
				),
			);
		},
	});
	vm.runInContext(
		fs.readFileSync(
			path.join(__dirname, "../js/core/download-runner.js"),
			"utf8",
		),
		context,
	);
	const controller = new AbortController();
	const pending = context.appYaCore.fetchBinaryWithProgress(
		"https://example.com/video.mp4",
		{ signal: controller.signal },
	);
	await new Promise((resolve) => setImmediate(resolve));
	controller.abort();
	await assert.rejects(pending, /aborted/);
	assert.equal(fetched, 1);
});

test("cancelling while offline stops the pending job before fetch", async () => {
	const events = new EventTarget();
	let fetched = 0;
	const context = vm.createContext({
		URL,
		Blob,
		Date,
		Math,
		console,
		setTimeout,
		clearTimeout,
		AbortController,
		navigator: { onLine: false },
		addEventListener: events.addEventListener.bind(events),
		removeEventListener: events.removeEventListener.bind(events),
		fetch: async () => {
			fetched++;
			throw new Error("unexpected fetch");
		},
	});
	vm.runInContext(
		fs.readFileSync(
			path.join(__dirname, "../js/core/download-runner.js"),
			"utf8",
		),
		context,
	);
	const controller = new AbortController();
	const pending = context.appYaCore.fetchBinaryWithProgress(
		"https://example.com/video.mp4",
		{ signal: controller.signal },
	);
	await new Promise((resolve) => setImmediate(resolve));
	controller.abort();
	await assert.rejects(pending, { name: "AbortError" });
	assert.equal(fetched, 0);
});

test("media with a direct fallback attempts fetch despite a stale offline signal", async () => {
	let fetched = 0;
	const context = vm.createContext({
		URL,
		Blob,
		Date,
		Math,
		console,
		setTimeout,
		clearTimeout,
		AbortController,
		navigator: { onLine: false },
		fetch: async () => {
			fetched++;
			return {
				ok: true,
				status: 200,
				headers: { get: (key) => key === "content-length" ? "3" : null },
				arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
			};
		},
	});
	vm.runInContext(
		fs.readFileSync(path.join(__dirname, "../js/core/download-runner.js"), "utf8"),
		context,
	);
	const bytes = await context.appYaCore.fetchBinaryWithProgress(
		"https://example.com/video.mp4",
		{ ignoreOfflineStatus: true },
	);
	assert.equal(fetched, 1);
	assert.deepEqual([...new Uint8Array(bytes)], [1, 2, 3]);
});

test("one Blob save API reports browser handoff for media and text and releases URLs", async () => {
	const revoked = [];
	const clicked = [];
	const timers = [];
	let jobUpdate;
	const urlApi = {
		createObjectURL: () => `blob:https://example.com/${clicked.length + 1}`,
		revokeObjectURL: (url) => revoked.push(url),
	};
	const context = vm.createContext({
		URL: urlApi,
		Blob,
		Date,
		Math,
		console,
		setTimeout: (fn) => {
			timers.push(fn);
			return timers.length;
		},
		document: {
			body: { appendChild() {} },
			createElement: () => ({
				click() {
					clicked.push(this.download);
				},
				remove() {},
			}),
		},
		chrome: {
			runtime: {
				sendMessage: async () => ({ success: true }),
				onMessage: {
					addListener(fn) {
						jobUpdate = fn;
					},
				},
			},
		},
		appYaCore: { createMediaTaskId: () => "media:test:one" },
	});
	vm.runInContext(
		fs.readFileSync(
			path.join(__dirname, "../js/core/job-state.js"),
			"utf8",
		),
		context,
	);
	vm.runInContext(
		fs.readFileSync(
			path.join(__dirname, "../js/extension/download-output.js"),
			"utf8",
		),
		context,
	);
	const task = { filename: "video.mp4" };
	const media = await context.appYaCore.saveBlob(new Blob(["media"]), {
		filename: "video.mp4",
		task,
	});
	assert.equal(media.pending, true);
	assert.equal(media.tracked, true);
	assert.deepEqual(clicked, ["video.mp4"]);
	assert.deepEqual(revoked, []);
	jobUpdate({
		action: "appya.media-job-update",
		job: {
			taskId: "media:test:one",
			state: "completed",
		},
	});
	assert.deepEqual(revoked, ["blob:https://example.com/1"]);
	const text = await context.appYaCore.saveBlob(new Blob(["description"]), {
		filename: "description.txt",
		mimeType: "text/plain",
	});
	assert.equal(text.pending, true);
	assert.equal(text.tracked, false);
	assert.deepEqual(clicked, ["video.mp4", "description.txt"]);
	timers.forEach((fn) => fn());
	assert.deepEqual(revoked, [
		"blob:https://example.com/1",
		"blob:https://example.com/2",
	]);
});
