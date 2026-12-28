const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function deferred() {
	let resolve;
	const promise = new Promise((done) => { resolve = done; });
	return { promise, resolve };
}

const source = (file) => fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
const snapshot = (generation, revision, state, values = {}) => ({
	source: "youtube", taskId: "media:youtube:clip:video", entityId: "clip", kind: "video",
	generation, revision, state, phase: state, ...values,
});

function fixture() {
	const reads = [];
	const updates = [];
	const timers = new Map();
	let nextTimer = 0;
	const ctx = vm.createContext({
		chrome: { runtime: { sendMessage(message) {
			const reply = deferred();
			reads.push({ message, reply });
			return reply.promise;
		} } },
		setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
		clearTimeout(id) { timers.delete(id); },
	});
	for (const file of ["js/core/job-state.js", "js/core/media-session.js"]) vm.runInContext(source(file), ctx);
	const session = ctx.appYaCore.createMediaSession({
		source: "youtube",
		transport: (action, data) => ctx.chrome.runtime.sendMessage({ action, data }),
		onUpdate: (value) => updates.push(value.getJob()),
	});
	return { session, reads, timers, updates };
}

test("session applies each emitted revision once, keeps retry working and ignores past-generation terminals", async () => {
	const f = fixture();
	const failed = snapshot(1, 9, "failed", { error: "old failure" });
	f.session.setJob(failed);
	const retry = f.session.enqueuePlan(failed);
	f.reads[0].reply.resolve({ success: true, taskId: failed.taskId, generation: 2 });
	await retry;
	assert.equal(f.session.getJob().state, "queued");
	const latest = snapshot(2, 3, "downloading", { percent: 41 });
	f.session.setJob(latest);
	const before = f.updates.length;
	f.session.setJob({ ...latest });
	f.session.setJob(snapshot(2, 2, "downloading", { percent: 12 }));
	f.session.setJob(snapshot(1, 10, "failed"));
	f.session.updateProgress({ taskId: failed.taskId, state: "failed" });
	assert.equal(f.session.getJob().percent, 41);
	assert.equal(f.updates.length, before);
});

test("same scoped poll is coalesced and a reply from before route reset cannot revive old state", async () => {
	const f = fixture();
	const oldA = f.session.loadJob("clip");
	const oldB = f.session.loadJob("clip");
	assert.equal(f.reads.length, 1);
	f.session.reset();
	const current = f.session.loadJob("clip");
	assert.equal(f.reads.length, 2);
	f.reads[1].reply.resolve({ success: true, job: snapshot(2, 1, "queued") });
	assert.equal((await current).generation, 2);
	f.reads[0].reply.resolve({ success: true, job: snapshot(1, 8, "completed") });
	assert.equal(await oldA, null);
	assert.equal(await oldB, null);
	assert.equal(f.session.getJob().state, "queued");
});

test("an old poll cannot start another timer after stop or replace the new polling loop", async () => {
	const f = fixture();
	const runNext = () => {
		const [id, callback] = f.timers.entries().next().value;
		f.timers.delete(id);
		return callback();
	};
	f.session.startPolling("clip");
	const priorPoll = runNext();
	f.session.reset();
	f.session.startPolling("new-clip");
	f.reads[0].reply.resolve({ success: true, job: snapshot(1, 1, "queued") });
	await priorPoll;
	assert.equal(f.timers.size, 1);
	const newPoll = runNext();
	assert.equal(f.reads[1].message.data.entityId, "new-clip");
	f.reads[1].reply.resolve({ success: true, job: snapshot(2, 1, "queued", { entityId: "new-clip" }) });
	await newPoll;
	assert.equal(f.timers.size, 1);
	f.session.stopPolling();
	assert.equal(f.timers.size, 0);
});

test("a late acknowledgement from another route does not select the old task", async () => {
	const f = fixture();
	const oldJob = snapshot(1, 1, "queued");
	const submission = f.session.enqueuePlan(oldJob);
	f.session.reset();
	f.session.setJob(snapshot(2, 2, "downloading", { entityId: "new-clip", taskId: "media:youtube:new-clip:video" }));
	f.reads[0].reply.resolve({ success: true, taskId: oldJob.taskId, generation: 1 });
	assert.equal((await submission).success, true);
	assert.equal(f.session.getJob().entityId, "new-clip");
	assert.equal(f.timers.size, 0);
});
