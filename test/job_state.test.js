const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = vm.createContext({});
vm.runInContext(
	fs.readFileSync(path.join(__dirname, "../js/core/job-state.js"), "utf8"),
	context,
);
const states = context.appYaCore.jobState;

test("job states advance through processing and saving without regressing", () => {
	const queued = {
		taskId: "one",
		state: "queued",
		phase: "queued",
		percent: null,
	};
	const resolving = states.applyProgress(queued, { phase: "resolving" });
	const downloading = states.applyProgress(resolving, {
		phase: "downloading",
		percent: 42,
	});
	const processing = states.applyProgress(downloading, {
		phase: "muxing",
		percent: 99,
	});
	const saving = states.applyProgress(processing, {
		phase: "saving",
		percent: 100,
	});
	assert.deepEqual(
		[resolving.state, downloading.state, processing.state, saving.state],
		["resolving", "downloading", "processing", "saving"],
	);
	assert.equal(saving.percent, 99);
	assert.equal(
		states.applyProgress(saving, { phase: "downloading", percent: 10 }),
		saving,
	);
	const completed = states.transition(saving, "completed", {
		phase: "completed",
		percent: 100,
	});
	assert.equal(states.isTerminal(completed), true);
	assert.equal(states.transition(completed, "downloading"), null);
});

test("late progress cannot overwrite a terminal job", () => {
	const completed = { taskId: "one", state: "completed", percent: 100 };
	const late = { taskId: "one", state: "downloading", percent: 89 };
	assert.equal(states.merge(completed, late).state, "completed");
	assert.equal(states.isActive({ state: "failed" }), false);
	assert.equal(states.canTransition("saving", "failed"), true);
});

test("state validation rejects skipped stages and transitions terminal jobs only once", () => {
	assert.equal(states.canTransition("queued", "downloading"), false);
	assert.equal(states.canTransition("downloading", "completed"), false);
	assert.equal(states.canTransition("resolving", "saving"), false);
	assert.equal(states.canTransition("completed", "failed"), false);
	const job = { state: "queued", taskId: "one" };
	assert.equal(states.transition(job, "saving"), null);
	assert.equal(states.advance(job, "saving").state, "saving");
});

test("merge accepts a later snapshot of the same job without loosening local transitions", () => {
	const queued = { taskId: "one", state: "queued", phase: "queued", percent: null };
	const saving = { taskId: "one", state: "saving", phase: "saving", percent: 99 };
	assert.equal(states.transition(queued, "saving"), null);
	assert.equal(states.merge(queued, saving).state, "saving");
	const complete = { taskId: "one", state: "completed", phase: "completed", percent: 100 };
	assert.equal(states.merge(queued, complete).state, "completed");
	assert.equal(states.merge(saving, queued).state, "saving");
	assert.equal(states.merge(complete, saving).state, "completed");
	assert.equal(states.merge(saving, { taskId: "one", state: "unknown" }).state, "saving");
});
