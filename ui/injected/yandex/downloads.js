// Shared track and collection controls. Adapters only submit commands and translate snapshots.
(() => {
	function showDownloadNotice(message, error = true) {
		globalThis.appYaCore.showToast(message, { className: "yandex-download-notice", duration: 4500, error });
	}

	function createYandexDownloads({ submitTrack, submitCollection, showNotice = showDownloadNotice, icons }) {
		const core = globalThis.appYaCore;
		const rules = globalThis.appYaYandexDownload;
		const tracks = new Map();
		const pending = new Set();
		const dirty = new Set();
		const collections = new Map();
		const earlyBatches = new Map();
		let frame = null;
		let pendingCollections = 0;

		function setButtonState(button, state, options = {}) {
			if (!button) return;
			const { percent, savedFile, error, phase } = options;
			const progress = state === "loading" && Number.isFinite(percent)
				? Math.min(99, Math.max(0, Math.floor(percent))) : null;
			const idle = {
				track: "Скачать трек как файл",
				album: "Скачать альбом",
				playlist: "Скачать плейлист",
			}[button.dataset.appyaDownload] || "Скачать текущий трек";
			const description = options.title || {
				idle,
				pending: phase === "waiting_network" ? "Ожидаем сеть"
					: phase === "saving" ? "Сохраняем файл"
						: phase === "queued" ? "В очереди" : "Подготовка скачивания",
				loading: progress === null ? "Скачиваем трек" : `Скачиваем трек: ${progress}%`,
				success: savedFile ? "Сохранён файл " + savedFile.name : "Скачивание завершено",
				cancelled: "Скачивание отменено",
				error: error || "Ошибка скачивания",
			}[state];
			const title = savedFile?.path || description;
			const key = [button.dataset.appyaTrackId, state, description, title].join("|");
			if (button.dataset.appyaRenderKey === key) return;
			core.setDownloadButtonState(button, state, {
				icons, progress, title: description,
				label: progress === null ? undefined : `${progress}%`,
				labelClassName: "yandex-download-progress",
			});
			button.setAttribute("aria-label", description);
			button.setAttribute("title", title);
			button.dataset.appyaRenderKey = key;
		}

		function renderTrackDownloadButton(button) {
			if (!button?.dataset?.appyaDownload || ["album", "playlist"].includes(button.dataset.appyaDownload)) return;
			const id = button.dataset.appyaTrackId;
			const job = tracks.get(id);
			if (pending.has(id) && !core.jobState.isActive(job)) return setButtonState(button, "pending");
			if (!job) return setButtonState(button, "idle");
			const view = core.jobState.presentation(job);
			if (view.success) return setButtonState(button, "success", job);
			if (job.state === "cancelled") return setButtonState(button, "cancelled");
			if (view.retryable) return setButtonState(button, "error", job);
			if (job.state === "processing" || job.state === "saving")
				return setButtonState(button, "pending", { phase: "saving" });
			if (job.phase === "waiting_network" || !(job.bytesReceived > 0))
				return setButtonState(button, "pending", job);
			setButtonState(button, "loading", job);
		}

		function refresh() {
			frame = null;
			for (const button of document.querySelectorAll?.("[data-appya-track-id]") || [])
				if (dirty.has(button.dataset.appyaTrackId)) renderTrackDownloadButton(button);
			dirty.clear();
		}

		function renderTrack(id) {
			dirty.add(id);
			if (!window.requestAnimationFrame) refresh();
			else if (frame === null) frame = window.requestAnimationFrame(refresh);
		}

		function acceptTrack(value, job, silent = false) {
			const id = rules.trackId(value);
			if (!id || !job) return;
			const previous = tracks.get(id);
			const next = core.jobState.merge(previous, job);
			if (!next || next === previous) return;
			tracks.delete(id);
			tracks.set(id, next);
			if (tracks.size > 150) {
				const finished = [...tracks].find(([, entry]) => core.jobState.isTerminal(entry));
				if (finished) tracks.delete(finished[0]);
			}
			renderTrack(id);
			if (silent) return;
			if (next.warning) return showNotice(next.warning, true);
			if (next.state === "completed" && next.savedFile)
				showNotice("Файл сохранён: " + next.savedFile.name, false);
			if (next.state === "failed" || next.state === "interrupted")
				showNotice(next.error || "Не удалось скачать трек.", true);
		}

		async function requestTrack(value, button) {
			const id = rules.trackId(value);
			if (!id) throw new Error("Не удалось определить трек.");
			const previous = tracks.get(id);
			if (pending.has(id) || core.jobState.isActive(previous)) return true;
			pending.add(id);
			renderTrackDownloadButton(button);
			renderTrack(id);
			try {
				const response = await submitTrack(id);
				if (!response?.accepted) throw new Error("Загрузка не была принята.");
				if (response.taskId || Number.isSafeInteger(response.generation)) {
					acceptTrack(id, {
						taskId: response.taskId, generation: response.generation,
						revision: 0, state: "queued", phase: "queued",
					});
				}
				return true;
			} catch (error) {
				if (tracks.get(id) === previous)
					tracks.set(id, { ...previous, state: "failed", error: error.message, savedFile: null });
				throw error;
			} finally {
				pending.delete(id);
				renderTrackDownloadButton(button);
				renderTrack(id);
			}
		}

		function syncCollectionButton(button) {
			if (!button || button.dataset.appyaCollectionPage === window.location.pathname) return;
			button.dataset.appyaCollectionPage = window.location.pathname;
			if (button.dataset.state) setButtonState(button, "idle");
		}

		function acceptCollection(id, batch) {
			if (!id || !batch) return;
			const current = collections.get(id);
			if (pendingCollections) {
				earlyBatches.set(id, batch);
				if (earlyBatches.size > 30) earlyBatches.delete(earlyBatches.keys().next().value);
			}
			if (!current) return;
			const { completed = 0, failed = 0, cancelled = 0 } = batch;
			const finished = completed + failed + cancelled;
			if (finished < current.finished) return;
			current.last = batch;
			current.finished = finished;
			const accepted = batch.total || batch.accepted || current.accepted;
			const paint = (state, options) => {
				for (const [button, page] of current.buttons)
					if (button?.dataset.appyaCollectionPage === page) setButtonState(button, state, options);
			};
			if (batch.status === "active" || batch.pending > 0) {
				const percent = accepted ? Math.floor(finished * 100 / accepted) : null;
				paint(finished ? "loading" : "pending", {
					percent, title: accepted ? `Обработано треков: ${finished} из ${accepted}` : undefined,
				});
				return;
			}
			collections.delete(id);
			const { skipped, duplicates } = current;
			const state = cancelled ? "cancelled" : failed || skipped ? "error" : "success";
			const title = [core.jobState.describeBatchResult({ completed, failed, cancelled, skipped, duplicates }), batch.warning]
				.filter(Boolean).join(" · ");
			paint(state, { title });
			showNotice(title, Boolean(failed || skipped || batch.warning));
		}

		async function requestCollection(info, button) {
			if (!info) throw new Error("Не удалось определить коллекцию.");
			syncCollectionButton(button);
			if (button?.disabled) return true;
			const page = button?.dataset.appyaCollectionPage;
			setButtonState(button, "pending");
			pendingCollections++;
			try {
				const response = await submitCollection(info);
				if (!response?.accepted) throw new Error("Загрузка не была принята.");
				const accepted = response.count ?? response.total;
				const notice = Number.isSafeInteger(accepted) && accepted > 0
					? core.jobState.describeBatch({ accepted, failed: response.failed, duplicates: response.duplicates })
					: "Коллекция добавлена в очередь.";
				showNotice(notice, false);
				if (response.jobId) {
					const current = collections.get(response.jobId) || {
						buttons: new Map(), accepted, finished: -1,
						skipped: response.failed || 0, duplicates: response.duplicates || 0,
					};
					current.buttons.set(button, page);
					collections.set(response.jobId, current);
					acceptCollection(response.jobId, earlyBatches.get(response.jobId) || current.last);
				} else if (button?.dataset.appyaCollectionPage === page) setButtonState(button, "idle");
				return true;
			} catch (error) {
				if (button?.dataset.appyaCollectionPage === page) setButtonState(button, "error", { error: error.message });
				throw error;
			} finally {
				if (--pendingCollections === 0) earlyBatches.clear();
			}
		}

		return {
			showNotice, setButtonState, renderTrackDownloadButton, syncCollectionButton,
			requestTrack, requestCollection, acceptTrack, acceptCollection,
		};
	}

	if (typeof module !== "undefined" && module.exports) module.exports = createYandexDownloads;
	else globalThis.createYandexDownloads = createYandexDownloads;
})();
