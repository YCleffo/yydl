(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const STATES = Object.freeze({
		QUEUED: "queued",
		RESOLVING: "resolving",
		DOWNLOADING: "downloading",
		PROCESSING: "processing",
		SAVING: "saving",
		COMPLETED: "completed",
		FAILED: "failed",
		CANCELLED: "cancelled",
		INTERRUPTED: "interrupted",
	});
	const ORDER = Object.freeze({
		queued: 0,
		resolving: 1,
		downloading: 2,
		processing: 3,
		saving: 4,
		completed: 5,
		failed: 5,
		cancelled: 5,
		interrupted: 5,
	});
	const PHASE_STATE = Object.freeze({
		waiting_network: "downloading",
		video: "downloading",
		audio: "downloading",
		handoff: "saving",
		muxing: "processing",
		tagging: "processing",
	});
	const TERMINAL = new Set([
		STATES.COMPLETED,
		STATES.FAILED,
		STATES.CANCELLED,
		STATES.INTERRUPTED,
	]);
	const NEXT = Object.freeze({
		queued: [STATES.RESOLVING],
		resolving: [STATES.DOWNLOADING],
		downloading: [STATES.PROCESSING, STATES.SAVING],
		processing: [STATES.SAVING],
		saving: [STATES.COMPLETED],
	});
	const stateFor = (value) => PHASE_STATE[value] || value;
	const valid = (value) => Object.prototype.hasOwnProperty.call(ORDER, value);

	// Rejected plans include duplicates. Runtime failures and cancellations are separate.
	function describeSkips(skipped = 0, duplicates = 0) {
		const parts = [];
		if (duplicates) parts.push(`уже загружается: ${duplicates}`);
		if (skipped > duplicates) parts.push(`пропущено: ${skipped - duplicates}`);
		return parts;
	}

	core.jobState = {
		states: STATES,
		kindLabel(kind) { return ({ video: "Видео", audio: "Аудио", image: "Фото" })[kind] || "Медиа"; },
		presentation(job) {
			const state = job?.state || "idle";
			const terminal = this.isTerminal(job);
			const active = this.isActive(job);
			const phase = terminal ? state : job?.phase || state;
			const percent = active && Number.isFinite(job.percent)
				? Math.min(99, Math.max(0, Math.floor(job.percent))) : null;
			return { state, phase, terminal, active, percent,
				success: state === "completed", retryable: terminal && state !== "completed" };
		},
		describeBatch({ accepted, failed, duplicates }) {
			const skips = describeSkips(failed, duplicates);
			if (skips.length) return [`Добавлено: ${accepted}`, ...skips].join(", ");
			return accepted > 1 ? `Добавлено в загрузки: ${accepted}` : "Добавлено в загрузки";
		},
		describeBatchResult({ completed, failed, cancelled, skipped, duplicates }) {
			const parts = [`Скачано: ${completed}`];
			if (failed) parts.push(`ошибок: ${failed}`);
			if (cancelled) parts.push(`отменено: ${cancelled}`);
			parts.push(...describeSkips(skipped, duplicates));
			return parts.join(", ");
		},
		describe(job = {}) {
			const name = this.kindLabel(job.kind);
			if (job.state === "completed") return `${name} скачано — 100%`;
			if (["failed", "interrupted"].includes(job.state)) return job.error || `${name}: загрузка прервана`;
			if (job.state === "cancelled") return `${name}: загрузка отменена`;
			if (job.state === "queued") return `${name} в очереди${job.position ? ` · №${job.position}` : ""}`;
			if (job.state === "resolving") return `${name}: определяем формат…`;
			if (job.phase === "waiting_network") return `${name}: ожидаем сеть…`;
			if (job.state === "saving" || job.phase === "handoff") return `${name}: сохраняем файл…`;
			if (job.state === "processing") return job.phase === "muxing" ? "Видео: объединяем видео и звук…"
				: job.phase === "tagging" ? "Аудио: добавляем теги и обложку…"
				: job.kind === "audio" ? "Аудио: обрабатываем дорожку…" : `${name}: обработка…`;
			const stage = job.kind === "video" && job.phase === "audio" ? "Видео: скачиваем звуковую дорожку" : `${name}: скачивание`;
			return `${stage}${Number.isFinite(job.percent) ? `: ${Math.floor(job.percent)}%` : "…"}`;
		},
		phaseOrder: ORDER,
		isTerminal(job) {
			return Boolean(job && TERMINAL.has(job.state));
		},
		isActive(job) {
			return Boolean(job && valid(job.state) && !TERMINAL.has(job.state));
		},
		canTransition(from, to) {
			if (!valid(to)) return false;
			if (!from) return to === STATES.QUEUED;
			if (!valid(from) || TERMINAL.has(from)) return false;
			return (
				from === to ||
				NEXT[from].includes(to) ||
				(TERMINAL.has(to) && to !== STATES.COMPLETED)
			);
		},
		transition(job, to, patch = {}) {
			if (!job || !this.canTransition(job.state, to)) return null;
			return { ...job, ...patch, state: to };
		},
		advance(job, target) {
			if (!this.isActive(job)) return null;
			if (job.state === target) return { ...job };
			if (TERMINAL.has(target) && target !== STATES.COMPLETED)
				return this.transition(job, target);
			const path = [
				STATES.QUEUED,
				STATES.RESOLVING,
				STATES.DOWNLOADING,
				STATES.PROCESSING,
				STATES.SAVING,
				STATES.COMPLETED,
			];
			let current = job;
			while (current.state !== target) {
				const next =
					current.state === STATES.DOWNLOADING &&
					(target === STATES.SAVING || target === STATES.COMPLETED)
						? STATES.SAVING
						: path[path.indexOf(current.state) + 1];
				current = this.transition(current, next);
				if (!current) return null;
			}
			return current;
		},
		merge(previous, incoming) {
			if (!previous) return incoming ? { ...incoming } : null;
			if (!incoming)
				return this.isActive(previous) ? previous : null;
			const sameTask = !previous.taskId || !incoming.taskId || previous.taskId === incoming.taskId;
			const previousVersioned = Number.isSafeInteger(previous.generation);
			const incomingVersioned = Number.isSafeInteger(incoming.generation);
			if (previousVersioned && !incomingVersioned) return previous;
			if (previousVersioned && incomingVersioned) {
				if (incoming.generation < previous.generation) return previous;
				if (sameTask && incoming.generation > previous.generation) return { ...incoming };
				if (sameTask && Number.isSafeInteger(previous.revision) &&
					(!Number.isSafeInteger(incoming.revision) || incoming.revision <= previous.revision))
					return previous;
			}
			if (!sameTask)
				return this.isActive(previous) && !this.isActive(incoming) && previous.replacedByTaskId !== incoming.taskId
					? previous : { ...incoming };
			if (!previousVersioned && incomingVersioned) return { ...incoming };
			if (!incomingVersioned && incoming.updatedAt != null && previous.updatedAt != null &&
				incoming.updatedAt < previous.updatedAt) return previous;
			// Remote snapshots can arrive after intermediate updates were missed.
			// Local state changes still use the stricter transition() graph.
			if (!valid(previous.state) || !valid(incoming.state) ||
				this.isTerminal(previous) ||
				ORDER[incoming.state] < ORDER[previous.state])
				return previous;
			const merged = { ...previous, ...incoming };
			if (this.isActive(previous) && this.isActive(incoming)) {
				const prevPhaseRank =
					ORDER[stateFor(previous.phase)] ?? ORDER[previous.state];
				const nextPhaseRank =
					ORDER[stateFor(incoming.phase)] ?? ORDER[incoming.state];
				if (nextPhaseRank < prevPhaseRank) return previous;
				const newerAttempt = (Number(incoming.progressAttempt) || 0) >
					(Number(previous.progressAttempt) || 0);
				if (!newerAttempt) {
					if (prevPhaseRank === nextPhaseRank && previous.percent != null && incoming.percent != null)
						merged.percent = Math.max(previous.percent, incoming.percent);
					if (previous.bytesReceived != null && incoming.bytesReceived != null)
						merged.bytesReceived = Math.max(previous.bytesReceived, incoming.bytesReceived);
				}
			}
			return Object.keys(merged).length === Object.keys(previous).length &&
				Object.keys(merged).every((key) => Object.is(merged[key], previous[key])) ? previous : merged;
		},
		applyProgress(job, patch = {}) {
			if (!this.isActive(job)) return job;
			const target = stateFor(patch.phase) || patch.state || job.state;
			if (!this.canTransition(job.state, target)) return job;
			const next = { ...job, state: target };
			if (patch.phase) next.phase = patch.phase;
			const newerAttempt = (Number(patch.progressAttempt) || 0) >
				(Number(job.progressAttempt) || 0);
			if (patch.percent === null) next.percent = null;
			else if (typeof patch.percent === "number")
				next.percent = newerAttempt ? Math.min(
						target === STATES.COMPLETED ? 100 : 99,
						Math.max(0, Math.floor(patch.percent)),
					) : Math.max(Number(job.percent) || 0, Math.min(99, Math.max(0, Math.floor(patch.percent))));
			if (patch.bytesReceived != null)
				next.bytesReceived = newerAttempt
					? Math.max(0, Number(patch.bytesReceived) || 0)
					: Math.max(Number(job.bytesReceived) || 0, Number(patch.bytesReceived) || 0);
			if (
				patch.totalBytes != null &&
				Number.isFinite(Number(patch.totalBytes))
			)
				next.totalBytes = Number(patch.totalBytes);
			if (Number.isFinite(Number(patch.lastProgressAt)))
				next.lastProgressAt = Number(patch.lastProgressAt);
			if (patch.progressAttempt != null)
				next.progressAttempt = Number(patch.progressAttempt) || 0;
			return next;
		},
	};
})();
