const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(
	path.join(__dirname, "../js/core/download-runner.js"),
	"utf8",
);

function loadRunner(context) {
	vm.runInContext(source, context);
	return context.appYaCore.fetchBinaryWithProgress;
}

test("Interrupted range resumes at the next byte after the network returns", async () => {
	const length = 9 * 1024 * 1024;
	const firstPart = 8 * 1024 * 1024;
	const interruptedAt = 4 * 1024 * 1024;
	const bytes = new Uint8Array(length);
	for (let i = 0; i < length; i++) bytes[i] = i % 251;
	const navigator = { onLine: true };
	const listeners = new Set();
	const requests = [];
	const phases = [];
	const progress = [];
	const response = (start, end, failAfterFirst = false) => ({
		ok: true,
		status: 206,
		headers: {
			get(name) {
				return name === "content-range"
					? `bytes ${start}-${end}/${length}`
					: null;
			},
		},
		body: {
			getReader() {
				let readCount = 0;
				return {
					async read() {
						if (failAfterFirst && readCount++ === 0)
							return {
								done: false,
								value: bytes.subarray(start, interruptedAt),
							};
						if (failAfterFirst) {
							navigator.onLine = false;
							setTimeout(() => {
								navigator.onLine = true;
								for (const listener of Array.from(listeners))
									listener();
							}, 1);
							throw new TypeError("network error");
						}
						if (readCount++ === 0)
							return {
								done: false,
								value: bytes.subarray(start, end + 1),
							};
						return { done: true };
					},
				};
			},
		},
	});
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		navigator,
		addEventListener(type, listener) {
			if (type === "online") listeners.add(listener);
		},
		removeEventListener(type, listener) {
			if (type === "online") listeners.delete(listener);
		},
		async fetch(_url, options) {
			const range = options.headers.Range;
			requests.push(range);
			const [, start, end] = range
				.match(/^bytes=(\d+)-(\d+)$/)
				.map(Number);
			return response(start, end, start === 0);
		},
	});
	const fetchBinary = loadRunner(context);
	const actual = await fetchBinary("https://example.test/media", {
		expectedLength: length,
		onStatus: (phase) => phases.push(phase),
		onProgress: (received, total, complete) =>
			progress.push({ received, total, complete }),
	});
	assert.deepEqual(new Uint8Array(actual), bytes);
	assert.deepEqual(requests.slice(0, 2), [
		`bytes=0-${firstPart - 1}`,
		`bytes=${firstPart}-${length - 1}`,
	]);
	assert.equal(requests[2], `bytes=${interruptedAt}-${interruptedAt + 1024 * 1024 - 1}`);
	assert.deepEqual([...new Set(phases)], ["waiting_network", "downloading"]);
	assert.deepEqual(progress.at(-1), {
		received: length,
		total: length,
		complete: true,
	});
});

test("A range stalled near completion is aborted and resumed", async () => {
	const length = 9 * 1024 * 1024;
	const half = 4 * 1024 * 1024;
	const firstPart = 8 * 1024 * 1024;
	const bytes = new Uint8Array(length);
	bytes.fill(11, 0, half);
	bytes.fill(12, half, firstPart);
	bytes.fill(13, firstPart);
	const requests = [];
	let stalledSignal;
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch(_url, options) {
			const [, start, end] =
				options.headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
			requests.push(start);
			if (start === 0) stalledSignal = options.signal;
			let reads = 0;
			return {
				ok: true,
				status: 206,
				headers: {
					get: (name) =>
						name === "content-range"
							? `bytes ${start}-${end}/${length}`
							: null,
				},
				body: {
					getReader: () => ({
						async read() {
							if (start === 0 && reads++ === 0)
								return {
									done: false,
									value: bytes.subarray(0, half),
								};
							if (start === 0) return new Promise(() => {});
							if (reads++ === 0)
								return {
									done: false,
									value: bytes.subarray(start, end + 1),
								};
							return { done: true };
						},
					}),
				},
			};
		},
	});
	const actual = await loadRunner(context)("https://example.test/media", {
		expectedLength: length,
		idleTimeoutMs: 100,
	});
	assert.deepEqual(new Uint8Array(actual), bytes);
	assert.ok(stalledSignal.aborted);
	assert.deepEqual(requests.slice(0, 3), [0, firstPart, half]);
});

test("Short audio uses bounded ranges and resumes from a partial first response", async () => {
	const length = 900_000;
	const chunk = 512 * 1024;
	const received = 32 * 1024;
	const bytes = Uint8Array.from({ length }, (_, index) => index % 251);
	const requests = [];
	let stalledSignal;
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch(_url, options) {
			const [, start, end] =
				options.headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
			requests.push([start, end]);
			if (start === 0) stalledSignal = options.signal;
			let firstRead = true;
			return {
				ok: true,
				status: 206,
				headers: { get: (name) => name === "content-range" ? `bytes ${start}-${end}/${length}` : null },
				body: { getReader: () => ({
					async read() {
						if (firstRead) {
							firstRead = false;
							return { done: false, value: bytes.subarray(start, start === 0 ? received : end + 1) };
						}
						if (start === 0) return new Promise(() => {});
						return { done: true };
					},
				}) },
			};
		},
	});
	const actual = await loadRunner(context)("https://example.test/audio", {
		expectedLength: length,
		rangeChunkBytes: chunk,
		rangeConcurrency: 1,
		idleTimeoutMs: 100,
		requireContentRange: true,
	});
	assert.deepEqual(new Uint8Array(actual), bytes);
	assert.ok(stalledSignal.aborted);
	assert.deepEqual(requests, [
		[0, chunk - 1],
		[received, received + chunk / 2 - 1],
		[received + chunk / 2, chunk - 1],
		[chunk, length - 1],
	]);
});

test("Sequential ranges never overlap for a constrained media server", async () => {
	const length = 9 * 1024 * 1024;
	const bytes = new Uint8Array(length);
	bytes[0] = 3;
	bytes[length - 1] = 7;
	let active = 0;
	let maxActive = 0;
	const requests = [];
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch(_url, options) {
			const [, start, end] = options.headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
			requests.push(start);
			active++;
			maxActive = Math.max(maxActive, active);
			let reads = 0;
			return {
				ok: true,
				status: 206,
				headers: { get: (name) => name === "content-range" ? `bytes ${start}-${end}/${length}` : null },
				body: { getReader: () => ({
					async read() {
						await new Promise((resolve) => setTimeout(resolve, 1));
						if (reads++ === 0) return { done: false, value: bytes.subarray(start, end + 1) };
						active--;
						return { done: true };
					},
				}) },
			};
		},
	});
	const result = await loadRunner(context)("https://example.test/media", {
		expectedLength: length,
		rangeConcurrency: 1,
	});
	assert.deepEqual(new Uint8Array(result), bytes);
	assert.deepEqual(requests, [0, 8 * 1024 * 1024]);
	assert.equal(maxActive, 1);
});

test("A failed large range resumes in smaller pieces instead of restarting the file", async () => {
	const length = 9 * 1024 * 1024;
	const bytes = new Uint8Array(length);
	bytes[0] = 4;
	bytes[length - 1] = 8;
	const requests = [];
	let failed = false;
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch(_url, options) {
			const [, start, end] = options.headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
			requests.push([start, end]);
			let reads = 0;
			return {
				ok: true,
				status: 206,
				headers: { get: (name) => name === "content-range" ? `bytes ${start}-${end}/${length}` : null },
				body: { getReader: () => ({
					async read() {
						if (start === 0 && !failed) {
							failed = true;
							throw new TypeError("connection reset");
						}
						if (reads++ === 0) return { done: false, value: bytes.subarray(start, end + 1) };
						return { done: true };
					},
				}) },
			};
		},
	});
	const result = await loadRunner(context)("https://example.test/media", {
		expectedLength: length,
		rangeConcurrency: 1,
	});
	assert.deepEqual(new Uint8Array(result), bytes);
	assert.deepEqual(requests[0], [0, 8 * 1024 * 1024 - 1]);
	assert.deepEqual(requests[1], [0, 1024 * 1024 - 1]);
	assert.ok(requests.length > 2);
});

test("A server ignoring Range falls back to one complete response", async () => {
	const bytes = new Uint8Array(8 * 1024 * 1024);
	bytes[0] = 7;
	bytes[bytes.length - 1] = 9;
	let requests = 0;
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch() {
			requests++;
			return {
				ok: true,
				status: 200,
				headers: {
					get: (name) =>
						name === "content-length" ? String(bytes.length) : null,
				},
				arrayBuffer: async () => bytes.buffer,
			};
		},
	});
	const actual = await loadRunner(context)("https://example.test/media", {
		expectedLength: bytes.length,
	});
	assert.equal(requests, 1);
	assert.deepEqual(new Uint8Array(actual), bytes);
});

test("A blocked Range request retries with a normal download", async () => {
	const bytes = new Uint8Array(8 * 1024 * 1024);
	bytes[bytes.length - 1] = 4;
	const requests = [];
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch(_url, options) {
			requests.push(options.headers?.Range || "full");
			if (options.headers?.Range) throw new TypeError("network error");
			return {
				ok: true,
				status: 200,
				headers: {
					get: (name) =>
						name === "content-length" ? String(bytes.length) : null,
				},
				arrayBuffer: async () => bytes.buffer,
			};
		},
	});
	const actual = await loadRunner(context)("https://example.test/media", {
		expectedLength: bytes.length,
	});
	assert.deepEqual(requests, ["bytes=0-8388607", "full"]);
	assert.deepEqual(new Uint8Array(actual), bytes);
});

test("A partial response remains usable when CORS hides Content-Range", async () => {
	const length = 9 * 1024 * 1024;
	const bytes = new Uint8Array(length);
	bytes[0] = 3;
	bytes[length - 1] = 5;
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch(_url, options) {
			const [, start, end] =
				options.headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
			return {
				ok: true,
				status: 206,
				headers: {
					get: (name) =>
						name === "content-length"
							? String(end - start + 1)
							: null,
				},
				arrayBuffer: async () => bytes.slice(start, end + 1).buffer,
			};
		},
	});
	const actual = await loadRunner(context)("https://example.test/media", {
		expectedLength: length,
	});
	assert.deepEqual(new Uint8Array(actual), bytes);
});

test("Streaming progress is coalesced before extension storage updates", async () => {
	let readCount = 0;
	const updates = [];
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch() {
			return {
				ok: true,
				status: 200,
				headers: {
					get: (name) => (name === "content-length" ? "100" : null),
				},
				body: {
					getReader: () => ({
						async read() {
							return readCount++ < 100
								? { done: false, value: new Uint8Array([1]) }
								: { done: true };
						},
					}),
				},
			};
		},
	});
	const actual = await loadRunner(context)("https://example.test/media", {
		onProgress: (...args) => updates.push(args),
	});
	assert.equal(actual.byteLength, 100);
	assert.ok(updates.length < 10, "one update per chunk would flood storage");
	assert.deepEqual(updates.at(-1), [100, 100, true]);
});

test("A mismatched byte range is rejected before assembly", async () => {
	const context = vm.createContext({
		Uint8Array,
		Date,
		setTimeout,
		clearTimeout,
		AbortController,
		async fetch() {
			return {
				ok: true,
				status: 206,
				headers: { get: () => "bytes 1-8388608/9437184" },
			};
		},
	});
	await assert.rejects(
		loadRunner(context)("https://example.test/media", {
			expectedLength: 9 * 1024 * 1024,
		}),
		/Invalid media byte range/,
	);
});

test("late range failure never restarts an already downloaded file", async () => {
	const length = 33 * 1024 * 1024;
	const lastStart = 32 * 1024 * 1024;
	const requests = [];
	let lastAttempts = 0;
	const context = vm.createContext({
		Uint8Array, Date, AbortController,
		setTimeout(callback, ms) {
			return ms <= 15000 ? setImmediate(callback) : setTimeout(callback, ms);
		},
		clearTimeout,
		async fetch(_url, options) {
			const range = options.headers?.Range || "full";
			requests.push(range);
			const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
			if (start >= lastStart && lastAttempts++ > 0)
				return { ok: false, status: 403, headers: { get: () => null } };
			let reads = 0;
			return {
				ok: true, status: 206,
				headers: { get: (key) => key === "content-range"
					? `bytes ${start}-${end}/${length}` : null },
				body: { getReader: () => ({
					async read() {
						if (start === lastStart && reads++ === 0)
							return { done: false, value: new Uint8Array(128) };
						if (start === lastStart) throw new TypeError("connection reset");
						if (reads++ === 0)
							return { done: false, value: new Uint8Array(end - start + 1) };
						return { done: true };
					},
				}) },
			};
		},
	});
	await assert.rejects(loadRunner(context)("https://example.test/media", {
		expectedLength: length, rangeConcurrency: 1,
	}), /HTTP 403/);
	assert.equal(requests.filter((range) => range.startsWith("bytes=0-")).length, 1);
	assert.equal(requests.includes("full"), false);
});

test("late truncated range resumes at its next missing byte", async () => {
	const length = 33 * 1024 * 1024;
	const lastStart = 32 * 1024 * 1024;
	const requests = [];
	let truncated = false;
	const context = vm.createContext({
		Uint8Array, Date, AbortController, setTimeout, clearTimeout,
		async fetch(_url, options) {
			const [, start, end] = options.headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
			requests.push(start);
			let reads = 0;
			return {
				ok: true, status: 206,
				headers: { get: (key) => key === "content-range"
					? `bytes ${start}-${end}/${length}` : null },
				body: { getReader: () => ({
					async read() {
						if (reads++ === 0) return { done: false,
							value: new Uint8Array(start === lastStart && !truncated ? 128 : end - start + 1) };
						if (start === lastStart && !truncated) {
							truncated = true;
							throw new TypeError("connection reset");
						}
						return { done: true };
					},
				}) },
			};
		},
	});
	const result = await loadRunner(context)("https://example.test/media", {
		expectedLength: length, rangeConcurrency: 1,
	});
	assert.equal(result.byteLength, length);
	assert.deepEqual(requests, [0, 8 * 1024 * 1024, 16 * 1024 * 1024,
		24 * 1024 * 1024, lastStart, lastStart + 128]);
});

test("incompatible late range starts one explicit full attempt with reset progress", async () => {
	const length = 9 * 1024 * 1024;
	const requests = [];
	const progress = [];
	const diagnostics = [];
	const context = vm.createContext({
		Uint8Array, Date, AbortController, setTimeout, clearTimeout,
		async fetch(_url, options) {
			const range = options.headers?.Range || "full";
			requests.push(range);
			if (range === "full") return {
				ok: true, status: 200,
				headers: { get: (key) => key === "content-length" ? String(length) : null },
				arrayBuffer: async () => new Uint8Array(length).buffer,
			};
			const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
			return {
				ok: true, status: 206,
				headers: { get: (key) => key === "content-range"
					? `bytes ${start}-${end}/${start === 0 ? length : length + 1}` : null },
				arrayBuffer: async () => new Uint8Array(end - start + 1).buffer,
			};
		},
	});
	const result = await loadRunner(context)("https://example.test/media", {
		expectedLength: length, rangeConcurrency: 1,
		onProgress: (...args) => progress.push(args),
		onDiagnostic: (event) => diagnostics.push(event),
	});
	assert.equal(result.byteLength, length);
	assert.deepEqual(requests, ["bytes=0-8388607", "bytes=8388608-9437183", "full"]);
	assert.ok(progress.some(([loaded, total]) => loaded === 0 && total === 0));
	assert.ok(diagnostics.some((entry) => entry.event === "fallback"));
});
