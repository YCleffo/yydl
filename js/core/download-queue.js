"use strict";

(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	function readDownloadCount(settings, limit = 8) {
		const count = Number(settings?.downloadCount ?? settings?.downlodadCount);
		return Number.isSafeInteger(count) && count > 0 ? Math.min(count, limit) : 4;
	}

	// One slot per running task. A blocked processing job must not hold up direct downloads.
	class TaskQueue {
		constructor({ concurrency = 4, processedConcurrency = Infinity } = {}) {
			this.concurrency = concurrency;
			this.processedConcurrency = processedConcurrency;
			this.pending = [];
			this.active = new Map();
			this.byId = new Map();
			this.processedCount = 0;
		}

		enqueue(item) {
			if (this.byId.has(item.taskId)) return false;
			this.byId.set(item.taskId, item);
			this.pending.push(item);
			return true;
		}

		take() {
			if (this.active.size >= this.concurrency || !this.pending.length) return null;
			const index = this.processedCount < this.processedConcurrency
				? 0 : this.pending.findIndex((item) => !item.processed);
			if (index < 0) return null;
			const [item] = this.pending.splice(index, 1);
			this.active.set(item.taskId, item);
			if (item.processed) this.processedCount++;
			return item;
		}

		removePending(matches) {
			const removed = [];
			this.pending = this.pending.filter((item) => {
				if (!matches(item)) return true;
				removed.push(item);
				return false;
			});
			return removed;
		}

		release(item) {
			if (this.byId.get(item.taskId) !== item) return;
			this.byId.delete(item.taskId);
			if (this.active.delete(item.taskId) && item.processed) this.processedCount--;
		}
	}

	class DownloadBatch {
		constructor(total) {
			this.total = total;
			this.accepted = 0;
			this.completed = 0;
			this.failed = 0;
			this.cancelled = 0;
			this.taskIds = new Set();
		}

		accept(taskId) {
			if (this.taskIds.has(taskId)) return;
			this.taskIds.add(taskId);
			this.accepted++;
		}

		finish(taskId, state) {
			if (!this.taskIds.delete(taskId)) return false;
			if (state === "completed") this.completed++;
			else if (state === "cancelled") this.cancelled++;
			else this.failed++;
			return true;
		}

		get pending() {
			return this.taskIds.size;
		}

		get rejected() {
			return this.total - this.accepted;
		}

		get summary() {
			return {
				total: this.total, accepted: this.accepted, rejected: this.rejected,
				completed: this.completed, failed: this.failed, cancelled: this.cancelled,
				pending: this.pending, status: this.status,
			};
		}

		get status() {
			if (this.pending) return "active";
			if (this.cancelled) return "cancelled";
			if (this.failed) return this.completed ? "completed_with_errors" : "failed";
			return this.completed ? "completed" : "failed";
		}
	}

	core.readDownloadCount = readDownloadCount;
	core.TaskQueue = TaskQueue;
	core.DownloadBatch = DownloadBatch;
	if (typeof module !== "undefined" && module.exports)
		module.exports = { TaskQueue, DownloadBatch, readDownloadCount };
})();
