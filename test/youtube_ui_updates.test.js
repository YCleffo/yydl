const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const A = "abcdefghijk";
const B = "bcdefghijkl";
const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const defer = () => {
	let resolve;
	const promise = new Promise((yes) => { resolve = yes; });
	return { promise, resolve };
};
const snapshot = (id, patch = {}) => ({
	taskId: `media:youtube:${id}:video:22`,
	source: "youtube", entityId: id, kind: "video", formatId: "22",
	generation: 1, revision: 1, updatedAt: 1,
	state: "queued", phase: "queued", ...patch,
});
const entity = (id) => ({
	source: "youtube", type: "video", id,
	pageUrl: watchUrl(id), title: `Video ${id}`, author: "Author",
	items: [{
		id: `${id}:0`, index: 0, kind: "video",
		representations: [{ id: "22", kind: "video",
			url: "https://r.googlevideo.com/videoplayback?itag=22",
			mime: "video/mp4", ext: "mp4", height: 720, quality: "720p",
			hasAudio: true, hasVideo: true }],
	}],
});

function fixture() {
	const location = new URL(watchUrl(A));
	let listener;
	const jobs = new Map();
	const deferredLookups = new Map();
	const enqueued = [];
	const attributes = new Map();
	const label = { textContent: "" };
	const domWrites = { html: 0, icons: 0 };
	const icon = { replaceWith() { domWrites.icons++; } };
	const button = {
		dataset: { appyaDownload: "youtube-video", videoId: A, appyaIcon: "download" },
		setAttribute(name, value) { attributes.set(name, value); },
		querySelector(selector) {
			if (selector === ".youtube-button-label") return label;
			if (selector === ".yyidl-download-icon") return icon;
			return null;
		},
		set innerHTML(_value) { domWrites.html++; },
	};
	const chrome = {
		runtime: {
			onMessage: { addListener(fn) { listener = fn; } },
			async sendMessage(message) {
				const id = message.data?.entityId;
				if (message.action === "appya.media.resolve")
					return { success: true, entity: entity(message.data.videoId) };
				if (message.action === "appya.media.job.get") {
					if (deferredLookups.has(id)) {
						const pending = deferredLookups.get(id);
						deferredLookups.delete(id);
						return pending.promise;
					}
					return { success: true, job: jobs.get(id) || null };
				}
				if (message.action === "appya.media.download") {
					enqueued.push(message.data);
					return { success: true, taskId: snapshot(id).taskId, generation: 2 };
				}
				return null;
			},
		},
	};
	const document = {
		documentElement: {}, querySelector: () => null,
		querySelectorAll: (selector) => selector === '[data-appya-download^="youtube-"]' ? [button] : [],
		addEventListener() {},
	};
	const context = vm.createContext({
		location, document, chrome, URL, Date, console,
		MutationObserver: class { observe() {} disconnect() {} },
		requestAnimationFrame: () => 1, cancelAnimationFrame() {},
		addEventListener() {}, removeEventListener() {},
		appYa: { icons: { get: () => "", create: () => ({}) } },
	});
	const root = path.resolve(__dirname, "..");
	for (const file of [
		"js/core/sources.js", "js/generated/source-catalog.js", "js/core/url-policy.js",
		"js/core/media.js", "js/core/job-state.js", "js/core/format-planner.js",
		"js/core/filename-builder.js", "js/core/download-planner.js", "js/core/media-session.js",
		"js/extension/content-client.js",
		"js/core/download-runner.js",
		"js/extension/download-output.js", "ui/injected/actions.js", "js/core/runtime.js",
		"js/sites/youtube/media.js", "js/sites/youtube/main.js", "ui/injected/youtube/controls.js", "js/sites/youtube/content.js",
	]) vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
	const adapter = context.appYaSites.youtube;
	const ask = (message) => new Promise((resolve) => listener(message, {}, resolve));
	return {
		jobs, deferredLookups, adapter, button, label, attributes, domWrites, enqueued, ask,
		context: () => ask({ action: "appya.get-page-context" }),
		push: (job) => listener({ action: "appya.media-job-update", job }, {}, () => {}),
		navigate(id) {
			location.href = watchUrl(id);
			button.dataset.videoId = id;
			adapter.invalidateIfChanged();
		},
	};
}

test("YouTube context and the button discard the previous video's job after SPA navigation", async () => {
	const f = fixture();
	f.jobs.set(A, snapshot(A, { state: "downloading", phase: "video", percent: 23 }));
	assert.equal((await f.context()).job?.entityId, A);
	assert.equal(f.button.dataset.phase, "downloading");

	f.navigate(B);
	const page = await f.context();
	assert.equal(page.videoId, B);
	assert.equal(page.entity?.id, B);
	assert.equal(page.job ?? null, null);
	assert.equal(f.button.dataset.phase, "ready");

	f.push(snapshot(A, { state: "downloading", phase: "video", percent: 24, revision: 2 }));
	assert.equal(f.adapter.currentJob ?? null, null);
	assert.equal(f.button.dataset.phase, "ready");
	// The completion can be the first worker event on the new tab surface.
	f.push(snapshot(B, { state: "completed", phase: "saving", percent: 100, revision: 2 }));
	assert.equal(f.adapter.currentJob?.entityId, B);
	assert.equal(f.button.dataset.phase, "completed");
});

test("a delayed page-context request does not mix the old YouTube video with the new one's job", async () => {
	const f = fixture();
	await f.context();
	const delayed = defer();
	f.deferredLookups.set(A, delayed);
	const firstRequest = f.context();
	await tick();
	assert.equal(f.deferredLookups.has(A), false, "the old request reached the deferred job lookup");
	f.navigate(B);
	f.jobs.set(B, snapshot(B, { state: "downloading", phase: "video", percent: 37 }));
	assert.equal((await f.context()).job?.entityId, B);
	delayed.resolve({ success: true, job: snapshot(A) });
	const staleReply = await firstRequest;
	assert.notEqual(staleReply?.job?.entityId, A);
	if (staleReply?.videoId === A) {
		assert.equal(staleReply.entity ?? null, null);
		assert.equal(staleReply.job ?? null, null);
		assert.equal(Boolean(staleReply.capabilities?.downloadVideo), false);
	}
	assert.equal(f.adapter.currentJob?.entityId, B);
	assert.equal(f.button.dataset.appyaProgress, "37");
});

test("YouTube A to B to A navigation invalidates unresolved lookups even when the video ID matches again", async () => {
	const f = fixture();
	await f.context();
	const delayed = defer();
	f.deferredLookups.set(A, delayed);
	const lookup = f.adapter.loadJob();
	await tick();
	assert.equal(f.deferredLookups.has(A), false);
	f.navigate(B);
	await f.context();
	f.navigate(A);
	assert.equal((await f.context()).job ?? null, null);
	delayed.resolve({ success: true, job: snapshot(A, { state: "completed", phase: "saving", percent: 100 }) });
	await lookup;
	assert.equal(f.adapter.currentJob ?? null, null);
	assert.equal(f.button.dataset.phase, "ready");
});

test("YouTube ignores obsolete failed and repeated progress events without discarding current formats or rebuilding the control", async () => {
	const f = fixture();
	await f.context();
	const current = snapshot(A, { state: "downloading", phase: "video", percent: 52, generation: 2, revision: 3, updatedAt: 30 });
	f.push(current);
	assert.equal(f.button.dataset.appyaProgress, "52");
	assert.equal(f.attributes.get("aria-busy"), "true");
	const before = { ...f.domWrites };
	for (let i = 0; i < 12; i++) f.push({ ...current });
	assert.deepEqual(f.domWrites, before);

	f.push(snapshot(A, { state: "failed", phase: "failed", generation: 1, revision: 99, updatedAt: 40 }));
	assert.equal(f.adapter.currentJob?.state, "downloading");
	assert.equal(f.adapter.hasReadyMedia(), true);
	assert.equal(f.button.dataset.appyaProgress, "52");

	f.push({ ...current, state: "completed", phase: "saving", revision: 4, updatedAt: 50, percent: 100 });
	f.push(current);
	assert.equal(f.button.dataset.phase, "completed");
	assert.equal(f.attributes.get("aria-busy"), "false");
	assert.match(f.label.textContent, /100%/);
});

test("retrying the same YouTube task replaces the terminal generation and shows fresh progress", async () => {
	const f = fixture();
	await f.context();
	const firstFailure = snapshot(A, { state: "failed", phase: "failed", revision: 4, updatedAt: 20 });
	f.push(firstFailure);
	assert.equal(f.button.dataset.phase, "interrupted");

	assert.equal((await f.ask({ action: "appya.download-current-media", kind: "video" })).success, true);
	await tick();
	assert.equal(f.enqueued.length, 1);
	assert.equal(f.adapter.currentJob?.generation, 2);
	assert.equal(f.button.dataset.phase, "queued");

	f.push(snapshot(A, { state: "downloading", phase: "video", percent: 29,
		generation: 2, revision: 2, updatedAt: 30 }));
	f.push(firstFailure);
	assert.equal(f.button.dataset.phase, "downloading");
	assert.equal(f.button.dataset.appyaProgress, "29");
	assert.equal(f.attributes.get("aria-busy"), "true");
});

test("a YouTube download click delayed by settings does not start a different video", async () => {
	const f = fixture();
	await f.context();
	const delay = defer();
	let blockSettings = true;
	f.adapter.loadQuality = () => blockSettings ? delay.promise : Promise.resolve();
	const requested = f.ask({ action: "appya.download-current-media", kind: "video" });
	await tick();
	f.navigate(B);
	blockSettings = false;
	assert.equal((await f.context()).entity?.id, B);
	delay.resolve();
	await requested;
	assert.ok(f.enqueued.every((task) => task.entityId === A));
	assert.equal(f.adapter.currentJob ?? null, null);
});
