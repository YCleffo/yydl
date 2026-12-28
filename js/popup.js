(() => {
	const core = globalThis.appYaCore;
	const sourceName = (id) => core.sources?.get?.(id)?.name || id || "";
	const popupConfig = () => core.sources?.get?.(state.site)?.popup || {};
	const state = {
		phase: "loading",
		site: null,
		tabId: null,
		tabUrl: null,
		context: null,
		jobTimer: null,
		contextTimer: null,
		queueTimer: null,
		queue: [],
	};
	const byId = (id) => document.getElementById(id);
	let jobView = null;
	let qualitySelect = null;
	let pageEpoch = 0;
	let refreshEpoch = 0;
	let qualityRequest = null;
	let qualityRevision = 0;
	let downloadRequest = null;
	let cancelRequest = null;
	let contextRequest = null;
	let jobRequest = null;
	let queueRequest = null;
	let queueDirty = false;
	let popupPort = null;
	let reconnectTimer = null;
	const queueRows = new Map();
	let queueOrder = "";
	const pageKey = (context) => JSON.stringify([
		context?.source,
		context?.url || context?.entity?.pageUrl,
		context?.entity?.id || context?.videoId,
		context?.activeItemId,
	]);
	const jobKey = (job) => JSON.stringify([job?.taskId, job?.generation, job?.kind]);
	const sameJobUi = (first, second) => first === second || Boolean(first && second &&
		["taskId", "generation", "state", "phase", "kind", "percent", "bytesReceived", "totalBytes", "error", "replacedByTaskId"]
			.every((field) => first[field] === second[field]));
	const cancelData = (job) => ({ taskId: job.taskId, generation: job.generation });

	function belongsToPage(job, context = state.context) {
		return Boolean(job && context?.entity &&
			(!job.source || job.source === context.source) &&
			(!job.entityId || job.entityId === context.entity.id) &&
			(!context.activeItemId || !job.itemId || job.itemId === context.activeItemId));
	}

	function currentJobUpdate(incoming, current = state.context?.job) {
		if (!incoming || !belongsToPage(incoming)) return current || null;
		if (!current) return mergeJobSnapshot(null, incoming);
		const replacement = current.replacedByTaskId && current.replacedByTaskId === incoming.taskId;
		if (replacement) return mergeJobSnapshot(null, incoming);
		const matchingTask = current.taskId && current.taskId === incoming.taskId;
		if (!matchingTask && !replacement) {
			if (core.jobState.isActive(current) && (current.taskId ||
				(current.kind && incoming.kind && current.kind !== incoming.kind))) return current;
			if (incoming.generation != null && current.generation != null && incoming.generation < current.generation)
				return current;
		}
		return mergeJobSnapshot(current, incoming);
	}

	function applyJob(incoming) {
		if (!state.context) return;
		const previous = state.context.job;
		const next = currentJobUpdate(incoming, previous);
		state.context.job = next;
		if (!sameJobUi(previous, next)) renderJob();
	}

	function node(tag, className, textValue) {
		const element = document.createElement(tag);
		if (className) element.className = className;
		if (textValue !== undefined) element.textContent = textValue;
		return element;
	}

	function renderMessage(message) {
		const view = byId("mainView");
		view.replaceChildren(node("p", "message", message));
	}

	function renderQueue() {
		const view = byId("queueView");
		if (!view) return;
		view.hidden = !state.queue.length || !byId("settingsView").hidden;
		if (!state.queue.length) {
			queueRows.clear();
			if (queueOrder) view.replaceChildren();
			queueOrder = "";
		}
		if (view.hidden) return;
		const rows = [];
		const keys = new Set();
		for (const job of state.queue) {
			keys.add(job.taskId);
			let row = queueRows.get(job.taskId);
			if (!row) {
				row = { item: node("div", "queue-item"), title: node("p", "queue-item-title"), status: node("p", "queue-item-status"), cancel: node("button", "queue-cancel", "Отменить") };
				row.cancel.type = "button";
				row.cancel.addEventListener("click", async () => {
					row.cancel.disabled = true;
					try {
						await chrome.runtime.sendMessage({ action: "appya.media.cancel", data: cancelData(row.job) });
					} catch (_) {}
					await pollQueue();
					row.cancel.disabled = false;
				});
				row.item.append(row.title, row.status, row.cancel);
				queueRows.set(job.taskId, row);
			}
			row.job = job;
			const title = `${core.jobState.kindLabel(job.kind)} · ${job.title || "Медиафайл"}`;
			const status = core.jobState.describe(job);
			if (row.title.textContent !== title) row.title.textContent = title;
			if (row.status.textContent !== status) row.status.textContent = status;
			rows.push(row.item);
		}
		for (const key of queueRows.keys()) if (!keys.has(key)) queueRows.delete(key);
		const order = JSON.stringify(state.queue.map((job) => job.taskId));
		if (queueOrder !== order) {
			view.replaceChildren(node("h2", "", `Очередь загрузок (${rows.length})`), ...rows);
			queueOrder = order;
		}
	}

	function scheduleQueue(delay) {
		clearTimeout(state.queueTimer);
		state.queueTimer = setTimeout(pollQueue, delay);
	}

	function pollQueue() {
		clearTimeout(state.queueTimer);
		state.queueTimer = null;
		if (!byId("queueView")) return;
		if (queueRequest) {
			queueDirty = true;
			return queueRequest;
		}
		queueRequest = Promise.resolve().then(async () => {
			try {
				const response = await chrome.runtime.sendMessage({ action: "appya.media.queue.get" });
				if (response?.success && Array.isArray(response.jobs)) {
					const existing = new Map(state.queue.map((job) => [job.taskId, job]));
					state.queue = response.jobs.map((job) => ({
						...mergeJobSnapshot(existing.get(job.taskId), job), position: job.position,
					}));
					renderQueue();
				}
			} catch (_) {}
		}).finally(() => {
			queueRequest = null;
			if (queueDirty) {
				queueDirty = false;
				scheduleQueue(150);
			} else if (!popupPort) scheduleQueue(state.queue.length ? 700 : 1800);
		});
		return queueRequest;
	}

	function renderPreview(entity) {
		const preview = node("div", "preview");
		const cover = node("div", "preview-cover");
		const thumbnail = entity.bestThumbnail?.url || entity.thumbnail;
		if (thumbnail) {
			const image = node("img");
			image.src = thumbnail;
			image.alt = "Обложка";
			image.referrerPolicy = "no-referrer";
			image.addEventListener(
				"error",
				() => cover.replaceChildren(node("span", "", "AppYa")),
				{ once: true },
			);
			cover.append(image);
		} else cover.append(node("span", "", "AppYa"));
		const text = node("div", "preview-text");
		text.append(
			node("h2", "preview-title", entity.title || "Без названия"),
		);
		text.append(
			node(
				"p",
				"preview-author",
				entity.author || sourceName(entity.source),
			),
		);
		preview.append(cover, text);
		return preview;
	}

	function mergeJobSnapshot(previous, incoming) {
		return core.jobState.merge(previous, incoming);
	}

	function setDownloadState(button, status, phase, message) {
		button.disabled = phase === "loading" || phase === "pending";
		button.replaceChildren();
		if (phase === "loading") button.append(node("span", "button-spinner"));
		button.append(
			document.createTextNode(
				phase === "loading" ? "Скачивание…" : button.dataset.label,
			),
		);
		status.dataset.kind = phase;
		status.textContent = message || "";
	}

	async function download(kind, button, status) {
		if (downloadRequest?.page === pageEpoch) return;
		const request = { page: pageEpoch };
		downloadRequest = request;
		const context = state.context;
		const tabId = state.tabId;
		const selected = qualityRequest?.page === pageEpoch ? qualityRequest.value : context?.selectedFormatId;
		setDownloadState(button, status, state.site === "yandex" ? "pending" : "loading",
			state.site === "yandex" ? "Подготовка скачивания…" : "");
		try {
			const result = await chrome.tabs.sendMessage(tabId, {
				action: "appya.download-current-media",
				kind,
				formatId: kind === "thumbnail" ? undefined : selected || undefined,
			});
			if (!result?.success)
				throw new Error(
					result?.error || "Не удалось начать скачивание",
				);
			pollQueue();
			if (request.page !== pageEpoch) return;
			downloadRequest = null;
			const currentStatus = jobView?.status || status;
			if (
				context?.entity &&
				kind !== "thumbnail" &&
				kind !== "collection"
			) {
				const queued = {
					taskId: result.taskId,
					generation: result.generation,
					state: result.pending ? "resolving" : "queued",
					phase: result.pending ? "resolving" : "queued",
					percent: null,
					entityId: context.entity.id,
					source: context.source,
					kind: kind === "media" ? context.entity.items?.find((item) => item.id === context.activeItemId)?.kind || context.entity.type : kind,
				};
				const existing = state.context.job;
				const sameAttempt = existing?.taskId === queued.taskId && Boolean(queued.taskId) &&
					(existing.generation === queued.generation || (queued.generation == null && core.jobState.isActive(existing)));
				if (!(existing?.generation != null && queued.generation != null && existing.generation > queued.generation))
					state.context.job = sameAttempt ? mergeJobSnapshot(existing, queued) : queued;
				setDownloadState(button, currentStatus, "pending", "");
				renderJob();
				pollJob();
			} else {
				setDownloadState(
					button,
					currentStatus,
					"success",
					Number.isSafeInteger(result.accepted) ? core.jobState.describeBatch(result) : "Добавлено в очередь загрузок",
				);
			}
		} catch (error) {
			if (request.page !== pageEpoch) return;
			setDownloadState(
				button,
				jobView?.status || status,
				"error",
				error.message || "Ошибка скачивания",
			);
		} finally {
			if (downloadRequest === request) downloadRequest = null;
		}
	}

	function pollJob() {
		clearTimeout(state.jobTimer);
		state.jobTimer = null;
		const context = state.context;
		if (!context?.entity?.id) return;
		const page = pageEpoch;
		const expected = jobKey(context.job);
		if (jobRequest?.page === page && jobRequest.expected === expected) return jobRequest.promise;
		const request = { page, expected };
		jobRequest = request;
		request.promise = Promise.resolve().then(async () => {
			try {
				const response = await chrome.runtime.sendMessage({
					action: "appya.media.job.get",
					data: { source: context.source, entityId: context.entity.id, itemId: context.activeItemId,
						taskId: context.job?.replacedByTaskId || context.job?.taskId, kind: context.job?.kind },
				});
				if (page !== pageEpoch || expected !== jobKey(state.context?.job)) return;
				if (response?.success && response.job) applyJob(response.job);
			} catch (_) {}
		}).finally(() => {
			if (jobRequest !== request) return;
			jobRequest = null;
			if (page === pageEpoch && !popupPort)
				state.jobTimer = setTimeout(pollJob, core.jobState.isActive(state.context?.job) ? 500 : 1600);
		});
		return request.promise;
	}

	function needsContextRefresh() {
		const mode = popupConfig().contextRefresh;
		return (
			mode === "live" ||
			(mode === "resolving" &&
				(state.context?.resolver?.state === "resolving" ||
					state.context?.thumbnailChecked === false))
		);
	}

	async function pollContext() {
		clearTimeout(state.contextTimer);
		state.contextTimer = null;
		if (
			!state.tabId ||
			state.phase !== "supported" ||
			!needsContextRefresh()
		)
			return;
		const request = { refresh: refreshEpoch, page: pageEpoch, quality: qualityRevision };
		if (contextRequest?.refresh === request.refresh && contextRequest.page === request.page) return;
		contextRequest = request;
		try {
			const context = await chrome.tabs.sendMessage(state.tabId, {
				action: "appya.get-page-context",
			});
			if (contextRequest !== request || request.refresh !== refreshEpoch || request.page !== pageEpoch) return;
			if (context?.source === state.site && context.supported) updateContext(context, request);
		} catch (_) {}
		finally {
			if (contextRequest === request) {
				contextRequest = null;
				if (request.refresh === refreshEpoch && needsContextRefresh())
					state.contextTimer = setTimeout(pollContext, 900);
			}
		}
	}

	function renderQualitySelect(
		view,
		context,
		item,
		{
			title,
			action,
			includeAdaptive = false,
			allowSelectedUnavailable = false,
		} = {},
	) {
		const formats = core.formatPlanner.list(item, {
			includeAdaptive,
			preserveVariants: context.source === "youtube",
		});
		if (!formats.length) return false;
		const row = node("label", "quality-row", title);
		const select = node("select", "quality-select");
		qualitySelect = select;
		for (const format of formats) {
			const disabled = format.capability?.canDownload === false;
			const option = node(
				"option",
				"",
				core.formatPlanner.label(format) +
					(disabled ? " · недоступно" : ""),
			);
			option.value = format.id;
			option.disabled = disabled;
			if (disabled) option.title = format.capability?.reason || "";
			select.append(option);
		}
		const selected =
			formats.find(
				(format) =>
					String(format.id) ===
						String(context.selectedFormatId || "") &&
					(allowSelectedUnavailable ||
						format.capability?.canDownload !== false),
			) ||
			formats.find((format) => format.capability?.canDownload !== false);
		select.value = selected?.id || "";
		if (selected && state.context)
			state.context.selectedFormatId = selected.id;
		select.addEventListener("change", async () => {
			const request = { page: pageEpoch, value: select.value };
			const tabId = state.tabId;
			qualityRequest = request;
			qualityRevision++;
			try {
				const result = await chrome.tabs.sendMessage(tabId, {
					action,
					formatId: request.value,
				});
				if (qualityRequest === request && request.page === pageEpoch && result?.success)
					state.context.selectedFormatId = result.formatId;
			} catch (_) {}
			finally {
				if (qualityRequest === request) {
					qualityRequest = null;
					qualityRevision++;
					if (request.page === pageEpoch) syncQualitySelect();
				}
			}
		});
		row.append(select);
		view.append(row);
		return true;
	}

	function syncQualitySelect() {
		const selected = qualityRequest?.page === pageEpoch ? qualityRequest.value : state.context?.selectedFormatId;
		if (qualitySelect && qualitySelect.value !== selected && qualitySelect.children &&
			Array.from(qualitySelect.children).some((option) => option.value === selected &&
				(!option.disabled || popupConfig().quality?.allowSelectedUnavailable)))
			qualitySelect.value = selected;
	}

	function qualityItem(context, quality) {
		const entity = context.entity;
		const item = quality.item === "first-video"
			? entity?.items?.[0] && { ...entity.items[0], kind: "video", metadata: entity.metadata }
			: entity?.items?.find((candidate) => candidate.id === context.activeItemId) ||
				entity?.items?.find((candidate) => candidate.kind === "video") || entity?.items?.[0];
		return quality.item === "first-video" || item?.kind === "video" ? item : null;
	}

	function viewKey(context) {
		const entity = context?.entity;
		const quality = popupConfig().quality;
		const item = quality && qualityItem(context || {}, quality);
		const choices = item ? core.formatPlanner.list(item, {
			includeAdaptive: quality.includeAdaptive,
			preserveVariants: context.source === "youtube",
		}).map((format) => [format.id, core.formatPlanner.label(format), format.capability?.canDownload, format.capability?.reason]) : [];
		return JSON.stringify([
			entity?.title, entity?.author, entity?.thumbnail, entity?.bestThumbnail?.url,
			entity?.bestThumbnail?.width, entity?.bestThumbnail?.height, entity?.type, entity?.surface,
			entity?.items?.length, entity?.items?.find((candidate) => candidate.id === context.activeItemId)?.kind || entity?.items?.[0]?.kind,
			Object.entries(context?.capabilities || {}).sort(), context?.videoId,
			choices.length ? null : context?.resolver?.state, choices.length ? null : context?.resolver?.error, choices,
		]);
	}

	function updateContext(incoming, request) {
		const previous = state.context;
		const samePage = pageKey(previous) === pageKey(incoming);
		if (!samePage) {
			pageEpoch++;
			qualityRequest = null;
			downloadRequest = null;
			cancelRequest = null;
		}
		const next = { ...incoming };
		if (samePage && (qualityRequest || request.quality !== qualityRevision))
			next.selectedFormatId = previous?.selectedFormatId;
		state.context = next;
		next.job = currentJobUpdate(incoming.job, samePage ? previous?.job : null);
		if (!samePage || viewKey(previous) !== viewKey(next)) {
			const keepFocus = samePage && document.activeElement === qualitySelect && Boolean(qualitySelect);
			render();
			if (keepFocus) qualitySelect?.focus?.({ preventScroll: true });
		} else {
			syncQualitySelect();
			if (!sameJobUi(previous?.job, next.job)) renderJob();
		}
		if (!samePage && next.entity?.id) pollJob();
	}

	function renderSourceOptions(view, context) {
		const quality = popupConfig().quality;
		const entity = context.entity;
		if (quality) {
			const item = qualityItem(context, quality);
			if (quality.item === "first-video" || item?.kind === "video") {
				const shown = renderQualitySelect(view, context, item, quality);
				if (!shown && context.resolver?.state === "resolving")
					view.append(node("p", "muted", quality.resolvingMessage));
				else if (!shown && quality.emptyMessage)
					view.append(
						node(
							"p",
							"muted",
							context.resolver?.error || quality.emptyMessage,
						),
					);
			}
		}
		syncQualitySelect();
		if (entity?.bestThumbnail && quality?.item === "first-video")
			view.append(
				node(
					"p",
					"muted",
					`Проверенная обложка: ${entity.bestThumbnail.width} × ${entity.bestThumbnail.height}`,
				),
			);
		const labels = popupConfig().surfaceLabels;
		if (labels && entity) {
			const label =
				labels[entity.surface] ||
				(entity.items?.length > 1
					? labels.multiple?.replace("{count}", entity.items.length)
					: labels.single);
			if (label) view.append(node("p", "muted", label));
		}
	}

	function actionButton(actions, status, label, kind, secondary = false) {
		const button = node(
			"button",
			`button${secondary ? " button-secondary" : ""}`,
			label,
		);
		button.type = "button";
		button.dataset.label = label;
		button.addEventListener("click", () => download(kind, button, status));
		actions.append(button);
	}

	function renderDownloadActions(actions, status, context) {
		const entity = context.entity;
		const capabilities = context.capabilities || {};
		if (capabilities.downloadMedia) {
			const active =
				entity?.items?.find(
					(item) => item.id === context.activeItemId,
				) || entity?.items?.[0];
			const label =
				entity?.items?.length > 1
					? "Скачать текущий"
					: active?.kind === "video"
						? "Скачать видео"
						: active?.kind === "audio"
							? "Скачать аудио"
							: "Скачать фото";
			actionButton(
				actions,
				status,
				label,
				active?.kind === "audio" ? "audio" : "media",
			);
			if (capabilities.downloadAudio && active?.kind === "video")
				actionButton(actions, status, "Скачать аудиодорожку", "audio", true);
		} else {
			if (capabilities.downloadVideo)
				actionButton(actions, status, "Скачать видео", "video");
			const audio =
				capabilities.downloadAudio ||
				Boolean(
					entity &&
					capabilities.downloadTrack &&
					entity.type === "audio",
				);
			if (audio)
				actionButton(
					actions,
					status,
					"Скачать аудио",
					"audio",
					Boolean(capabilities.downloadVideo),
				);
			else if (capabilities.downloadTrack)
				actionButton(actions, status, "Скачать трек", "track");
			if (
				capabilities.downloadThumbnail ||
				(entity?.type === "audio" &&
					(entity.thumbnail || entity.bestThumbnail))
			)
				actionButton(
					actions,
					status,
					"Скачать обложку",
					"thumbnail",
					true,
				);
		}
		if (capabilities.downloadCollection)
			actionButton(
				actions,
				status,
				"Скачать коллекцию",
				"collection",
				true,
			);
		if (capabilities.downloadAll)
			actionButton(actions, status, "Скачать всё", "all", true);
	}

	function renderJob() {
		if (!jobView) return;
		const { actions, status, progress, cancel, retry } = jobView;
		const context = state.context;
		const rawJob = context?.job;
		const job = rawJob ? { ...rawJob, kind: rawJob.kind || context.entity?.items?.find((item) => item.id === context.activeItemId)?.kind || context.entity?.items?.[0]?.kind || context.entity?.type } : null;
		const active = core.jobState.isActive(job);
		for (const button of actions.children) if (!button.dataset.jobAction)
			button.disabled = active || downloadRequest?.page === pageEpoch;
		cancel.hidden = !(active && job.taskId);
		cancel.disabled = cancelRequest?.page === pageEpoch && cancelRequest.job === jobKey(job);
		retry.hidden = !["failed", "interrupted", "cancelled"].includes(job?.state);
		status.dataset.kind = job?.state === "completed" ? "success" : retry.hidden ? "loading" : "error";
		const isYandex = job?.source === "yandex" || state.site === "yandex";
		const preparing = isYandex && job?.state === "downloading" &&
			job.phase !== "waiting_network" && !(job.bytesReceived > 0);
		const message = preparing ? "Готовим скачивание…" : job ? core.jobState.describe(job) : "";
		if (status.textContent !== message) status.textContent = message;
		const visible = Boolean(job && (isYandex
			? job.state === "downloading" && job.phase !== "waiting_network" && job.bytesReceived > 0
			: ["downloading", "processing", "saving"].includes(job.state)));
		progress.dataset.visible = String(visible);
		if (visible && job.state === "downloading" && Number.isFinite(job.percent)) {
			if (progress.value !== job.percent) progress.value = job.percent;
		} else if (typeof progress.removeAttribute === "function") progress.removeAttribute("value");
		else progress.value = "";
	}

	function render() {
		jobView = null;
		qualitySelect = null;
		byId("popup").dataset.state = state.phase;
		byId("sourceBadge").textContent =
			sourceName(state.site) || "Не поддерживается";
		if (state.phase === "loading")
			return renderMessage("Загружаем текущую страницу…");
		if (state.phase === "unsupported") {
			const view = byId("mainView");
			view.replaceChildren(
				node(
					"p",
					"message",
					"На этой странице AppYa пока ничего не обнаружил.",
				),
			);
			view.append(node("p", "muted", "Поддерживаются:"));
			const list = node("ul", "supported-list");
			for (const source of core.sources?.list?.() || [])
				list.append(
					node("li", "", source.name || source.label || source.id),
				);
			view.append(list);
			return;
		}
		if (state.phase === "error")
			return renderMessage(
				"Не удалось получить данные страницы. Обновите вкладку и откройте AppYa снова.",
			);
		const view = byId("mainView");
		const context = state.context || {};
		const entity = context.entity;
		view.replaceChildren();
		if (entity) view.append(renderPreview(entity));
		else
			view.append(
				node(
					"p",
					"message",
					(context.videoId && popupConfig().detectedMessage) ||
						popupConfig().emptyMessage ||
						"На этой странице медиа пока не обнаружено.",
				),
			);
		renderSourceOptions(view, context);
		const actions = node("div", "actions");
		const status = node("p", "status");
		renderDownloadActions(actions, status, context);
		if (actions.childElementCount) {
			view.append(actions, status);
			const cancel = node("button", "button button-secondary", "Отменить");
			const retry = node("button", "button button-secondary", "Повторить");
			cancel.type = retry.type = "button";
			cancel.dataset.jobAction = retry.dataset.jobAction = "true";
			cancel.hidden = retry.hidden = true;
			retry.dataset.label = "Повторить";
			cancel.addEventListener("click", async () => {
				const job = state.context?.job;
				if (!job?.taskId || cancel.disabled) return;
				const request = { page: pageEpoch, job: jobKey(job) };
				cancelRequest = request;
				cancel.disabled = true;
				try {
					const response = await chrome.runtime.sendMessage({ action: "appya.media.cancel", data: cancelData(job) });
					const current = state.context?.job;
					if (response?.success && request.page === pageEpoch && request.job === jobKey(current) && core.jobState.isActive(current)) {
						state.context.job = { ...current, state: "cancelled", phase: "cancelled" };
						renderJob();
					}
				} catch (_) {}
				finally {
					if (cancelRequest === request) cancelRequest = null;
					if (request.page === pageEpoch) renderJob();
				}
			});
			retry.addEventListener("click", () => download(state.context?.job?.kind || "media", retry, status));
			actions.append(cancel, retry);
			const progress = node("progress", "download-progress");
			progress.max = 100;
			view.append(progress);
			jobView = { actions, status, progress, cancel, retry };
			renderJob();
		} else if (entity && state.site === "youtube")
			view.append(
				node(
					"p",
					"muted",
					"Для этого видео пока нет доступного формата скачивания.",
				),
			);
	}

	async function readPageContext(tabId, site, refresh) {
		const request = () => chrome.tabs.sendMessage(tabId, {
			action: "appya.get-page-context",
		});
		try {
			return await request();
		} catch (error) {
			if (site !== "youtube" || !/Receiving end does not exist|Could not establish connection/i.test(error?.message || ""))
				throw error;
		}
		// Tabs open before an extension reload have no content script listener.
		const youtubeScripts = chrome.runtime.getManifest().content_scripts.filter(
			(entry) => entry.matches?.some((pattern) => pattern.includes("youtube.com")),
		);
		for (const entry of youtubeScripts) {
			if (refresh !== refreshEpoch) return null;
			await chrome.scripting.executeScript({
				target: { tabId },
				files: entry.js,
				world: entry.world || "ISOLATED",
			});
			if (refresh === refreshEpoch && entry.css?.length)
				await chrome.scripting.insertCSS({ target: { tabId }, files: entry.css });
		}
		return refresh === refreshEpoch ? request() : null;
	}

	async function refresh() {
		const revision = ++refreshEpoch;
		pageEpoch++;
		qualityRequest = null;
		downloadRequest = null;
		cancelRequest = null;
		clearTimeout(state.jobTimer);
		clearTimeout(state.contextTimer);
		state.jobTimer = state.contextTimer = null;
		state.context = null;
		state.site = null;
		state.tabId = null;
		state.tabUrl = null;
		state.phase = "loading";
		render();
		try {
			const [tab] = await chrome.tabs.query({
				active: true,
				currentWindow: true,
			});
			if (revision !== refreshEpoch) return;
			state.tabId = tab?.id || null;
			state.tabUrl = tab?.url || null;
			state.site = core.detectSiteFromUrl(tab?.url);
			if (!state.site || !state.tabId) {
				state.phase = "unsupported";
				return;
			}
			const context = await readPageContext(state.tabId, state.site, revision);
			if (revision !== refreshEpoch) return;
			if (context?.source !== state.site || !context.supported)
				throw new Error("Неверный адаптер страницы");
			state.context = { ...context, job: belongsToPage(context.job, context) ? context.job : null };
			state.phase = "supported";
		} catch (_) {
			if (revision === refreshEpoch) state.phase = "error";
		} finally {
			if (revision === refreshEpoch) {
				render();
				pollJob();
				if (needsContextRefresh()) state.contextTimer = setTimeout(pollContext, 900);
			}
		}
	}

	function connectUpdates() {
		if (popupPort || !chrome.runtime.connect) return;
		let port;
		try { port = chrome.runtime.connect({ name: "appya.popup-updates" }); }
		catch (_) { return; }
		popupPort = port;
		clearTimeout(state.jobTimer);
		port.onMessage.addListener((message) => {
			if (popupPort !== port || message?.action !== "appya.media-popup-update") return;
			const job = message.job;
			if (job?.tabId === state.tabId && state.tabId != null && belongsToPage(job)) {
				applyJob(job);
				if (state.context.job?.replacedByTaskId) pollJob();
			}
			const position = job ? state.queue.findIndex((item) => item.taskId === job.taskId) : -1;
			if (position !== -1 && core.jobState.isActive(job) && state.queue[position].generation === job.generation) {
				const existing = state.queue[position];
				const next = mergeJobSnapshot(existing, job);
				state.queue[position] = next;
				if (!sameJobUi(existing, next) || existing.title !== next.title) renderQueue();
			} else if (queueRequest) queueDirty = true;
			else if (!state.queueTimer) scheduleQueue(200);
		});
		port.onDisconnect.addListener(() => {
			if (popupPort !== port) return;
			popupPort = null;
			pollJob();
			pollQueue();
			clearTimeout(reconnectTimer);
			reconnectTimer = setTimeout(connectUpdates, 1500);
		});
		pollQueue();
	}

	async function showSettings() {
		byId("mainView").hidden = true;
		if (byId("queueView")) byId("queueView").hidden = true;
		byId("settingsView").hidden = false;
		byId("settingsButton").hidden = true;
		byId("homeButton").hidden = false;
		byId("siteOptions").hidden = !popupConfig().optionsPage;
		const preferences = byId("qualityPreferences");
		preferences.replaceChildren();
		const config = popupConfig().preference;
		if (!config) return;
		const row = node("label", "quality-row", config.title);
		const select = node("select", "quality-select");
		for (const [value, label] of config.options || []) {
			const option = node("option", "", label);
			option.value = value;
			select.append(option);
		}
		row.append(select);
		preferences.append(row);
		try {
			const data = await chrome.storage.local.get([config.key]);
			select.value = data[config.key] || "best";
		} catch (error) {
			console.warn(
				"[AppYa] Could not load quality preferences",
				error?.name || "error",
			);
		}
		select.addEventListener("change", async () => {
			const page = pageEpoch;
			const tabId = state.tabId;
			const revision = ++qualityRevision;
			const quality = select.value;
			await chrome.storage.local.set({ [config.key]: quality });
			if (tabId && page === pageEpoch && revision === qualityRevision) {
				try {
					const result = await chrome.tabs.sendMessage(tabId, {
						action: config.action,
						quality,
					});
					if (result?.success && state.context && page === pageEpoch && revision === qualityRevision) {
						state.context.selectedFormatId = result.formatId;
						qualityRevision++;
						syncQualitySelect();
					}
				} catch (_) {}
			}
		});
	}

	function init() {
		chrome.tabs.onActivated?.addListener(() => refresh());
		chrome.tabs.onUpdated?.addListener((tabId, changes) => {
			if (state.tabId === tabId && (changes.url && state.tabUrl !== changes.url ||
				changes.status === "complete" && state.phase === "error")) refresh();
		});
		byId("settingsButton").addEventListener("click", showSettings);
		byId("homeButton").addEventListener("click", () => {
			byId("settingsView").hidden = true;
			byId("mainView").hidden = false;
			byId("settingsButton").hidden = false;
			byId("homeButton").hidden = true;
			renderQueue();
		});
		byId("siteOptions").addEventListener("click", () =>
			chrome.runtime.openOptionsPage(),
		);
		refresh();
		connectUpdates();
		if (!popupPort) pollQueue();
	}

	globalThis.appYaPopup = { state, refresh, render, renderJob, renderQueue, pollJob, pollContext };
	if (document.readyState === "loading")
		document.addEventListener("DOMContentLoaded", init, { once: true });
	else init();
})();
