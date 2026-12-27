"use strict";

(() => {
	if (window.__APPYA_DESKTOP_INITIALIZED__) return;
	window.__APPYA_DESKTOP_INITIALIZED__ = true;

	// The installer loads the shared page scripts before this desktop adapter.
	let keys;
	if (typeof module !== "undefined" && module.exports) {
		require("../../js/core/icons.js");
		require("../../js/core/runtime.js");
		require("../../js/core/ui.js");
		globalThis.appYaYandexDownload = require("../../js/sites/yandex/download-common.js");
		globalThis.createYandexPlayerUI = require("../../js/sites/yandex/player-ui.js");
		keys = require("../../js/sites/yandex/keyboard.js");
		keys.installSpacePlayPauseHotkey();
	}
	const yandexDownload = globalThis.appYaYandexDownload;
	const icons = globalThis.appYa.icons;
	const ICONS = {
		gear: `<svg class="appYa-gear-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
		music: `<svg class="appYa-toast-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
		warning: `<svg class="appYa-toast-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
		close: `<svg class="appYa-close-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
	};

	let currentTrackId = null;
	const trackDownloadStates = new Map();
	const pendingTrackRequests = new Set();
	const collectionJobs = new Map();
	const renderTrackDownloadState = (btn) => {
		if (!btn?.dataset || ["album", "playlist"].includes(btn.dataset.appyaDownload)) return;
		const state = trackDownloadStates.get(btn?.dataset?.appyaTrackId);
		if (!state && btn.dataset.state && btn.dataset.state !== "idle") {
			setButtonState(btn, "idle");
			return;
		}
		if (
			state &&
			(btn.dataset.state !== state.state ||
				btn.dataset.appyaProgress !==
					(Number.isFinite(state.percent)
						? String(state.percent)
						: undefined))
		) {
			setButtonState(btn, state.state, state.percent, state.savedFile);
		}
	};

	const showToast = (message, isError = false) => {
		const existing = document.querySelector(".appYa-toast");
		if (existing) existing.remove();

		const toast = document.createElement("div");
		toast.className = `appYa-toast ${isError ? "appYa-toast-error" : ""}`;
		toast.innerHTML = `<span class="appYa-toast-icon">${isError ? ICONS.warning : ICONS.music}</span>`;
		const text = document.createElement("span");
		text.textContent = message;
		toast.appendChild(text);
		document.body.appendChild(toast);
		setTimeout(() => {
			if (toast.parentNode) toast.remove();
		}, 3500);
	};

	const setButtonState = (btn, state, percent = null, savedFile = null) => {
		if (!btn) return;
		const idle = {
			album: "Скачать альбом",
			playlist: "Скачать плейлист",
			track: "Скачать трек как файл",
		}[btn.dataset.appyaDownload] || "Скачать текущий трек как файл";
		const description = {
			idle,
			pending: "Подготовка скачивания",
			loading: Number.isFinite(percent) ? "Скачиваем трек: " + percent + "%" : "Скачиваем трек",
			success: savedFile ? "Сохранён файл " + savedFile.name : "Скачивание завершено",
			error: "Ошибка скачивания",
		}[state];
		globalThis.appYaCore.setDownloadButtonState(btn, state, {
			icons,
			label: state === "loading" && Number.isFinite(percent) ? percent + "%" : undefined,
			labelClassName: "yandex-download-progress",
			progress: state === "loading" ? percent : null,
			title: description,
		});
		btn.setAttribute("aria-label", description);
		btn.setAttribute("title", savedFile?.path || description);
	};

	const renderTrackButtons = (trackId) => {
		for (const button of document.querySelectorAll("[data-appya-download]"))
			if (button.dataset.appyaTrackId === trackId) renderTrackDownloadState(button);
	};

	const errorMessages = {
		AUTH_EXPIRED: "Войдите в Яндекс Музыку и повторите скачивание.",
		SITE_LOGIN_REQUIRED: "Войдите в Яндекс Музыку и повторите скачивание.",
		TRACK_PREVIEW_ONLY: "Доступно только превью трека. Проверьте подписку на Яндекс Музыку.",
		TRACK_UNAVAILABLE: "Яндекс Музыка не вернула ссылку на этот трек.",
		NETWORK_ERROR: "Скачивание остановилось из-за сетевой ошибки. Попробуйте ещё раз.",
		MEDIA_RESPONSE_NOT_AUDIO: "Яндекс Музыка вернула пустой или неполный аудиофайл.",
		WRITE_FAILED: "Не удалось записать аудиофайл в папку сохранения.",
	};
	const handleTrackDownload = async (value, btn) => {
		const trackId = yandexDownload.trackId(value);
		if (!trackId || !window.appYaDesktop) {
			showToast(trackId ? "Связь с AppYa недоступна." : "Не удалось определить трек.", true);
			return;
		}
		if (pendingTrackRequests.has(trackId)) return;
		pendingTrackRequests.add(trackId);
		const previous = trackDownloadStates.get(trackId);
		if (!previous || ["success", "error"].includes(previous.state))
			trackDownloadStates.set(trackId, { state: "pending" });
		if (btn) renderTrackDownloadState(btn);
		renderTrackButtons(trackId);
		try {
			const result = await window.appYaDesktop.downloadTrack(trackId);
			if (!result?.accepted || !result.jobId) throw new Error("Загрузка не была принята");
		} catch (err) {
			trackDownloadStates.set(trackId, { state: "error" });
			if (btn) renderTrackDownloadState(btn);
			renderTrackButtons(trackId);
			showToast(`Ошибка скачивания: ${err.message || "Неизвестная ошибка"}`, true);
		} finally {
			pendingTrackRequests.delete(trackId);
		}
	};

	function renderCollectionJob(job, button) {
		const state = yandexDownload.buttonState(job);
		const percent = job.total > 0 && job.completed > 0
			? Math.min(99, Math.floor(job.completed * 100 / job.total)) : null;
		setButtonState(button, state, percent);
		if (state === "success" || state === "error") {
			collectionJobs.delete(job.jobId);
			showToast(state === "success" ? "Коллекция скачана." : "Не удалось скачать все треки коллекции.", state === "error");
		}
	}
	const latestCollectionJobs = new Map();
	window.appYaDesktop?.onDownloadProgress?.((job) => {
		if (!job?.jobId) return;
		if (job.type !== "single") {
			latestCollectionJobs.delete(job.jobId);
			latestCollectionJobs.set(job.jobId, job);
			if (latestCollectionJobs.size > 30) latestCollectionJobs.delete(latestCollectionJobs.keys().next().value);
			if (collectionJobs.has(job.jobId)) renderCollectionJob(job, collectionJobs.get(job.jobId));
			return;
		}
		const trackId = yandexDownload.trackId(job.trackId);
		if (!trackId) return;
		const previous = trackDownloadStates.get(trackId);
		if (previous?.jobId === job.jobId && ["success", "error"].includes(previous.state)) return;
		const savedFile = job.status === "completed" && job.savedFile?.name && job.savedFile?.path &&
			Number(job.savedFile.bytes) > 0 ? job.savedFile : null;
		const unconfirmed = job.status === "completed" && !savedFile;
		const state = unconfirmed ? "error" : yandexDownload.buttonState(job);
		const percent = state === "loading" && Number.isFinite(job.percent) ? job.percent : null;
		trackDownloadStates.delete(trackId);
		trackDownloadStates.set(trackId, { jobId: job.jobId, state, percent, savedFile });
		if (trackDownloadStates.size > 150) {
			const finished = [...trackDownloadStates].find(([, entry]) => ["success", "error"].includes(entry.state));
			if (finished) trackDownloadStates.delete(finished[0]);
		}
		renderTrackButtons(trackId);
		if (state === "success") showToast(`Файл сохранён: ${savedFile.name}`);
		if (unconfirmed) showToast("Не удалось подтвердить запись аудиофайла.", true);
		if (job.status === "failed") showToast(errorMessages[job.errorCode] || "Не удалось скачать трек.", true);
	});

	const handleCollectionDownload = async (info, btn) => {
		if (!window.appYaDesktop) {
			showToast("Bridge AppYa недоступен", true);
			return;
		}
		if (btn) setButtonState(btn, "pending");
		try {
			const res = await window.appYaDesktop.downloadCollection(info);
			if (!res?.accepted || !res.jobId)
				throw new Error("Загрузка не была принята");
			collectionJobs.set(res.jobId, btn);
			if (latestCollectionJobs.has(res.jobId)) renderCollectionJob(latestCollectionJobs.get(res.jobId), btn);
			const countMsg = res?.total ? ` (${res.total} треков)` : "";
			showToast(`Загрузка коллекции начата${countMsg}`);
		} catch (err) {
			console.error("[AppYa/renderer] Collection download error:", err);
			if (btn) {
				setButtonState(btn, "error");
				setTimeout(() => setButtonState(btn, "idle"), 2000);
			}
			if (
				err.message &&
				(err.message.includes("AUTH") ||
					err.message.includes("Authorization"))
			) {
				showToast("Требуется авторизация в AppYa Settings", true);
				openSettingsModal();
			} else {
				showToast(
					`Ошибка скачивания: ${err.message || "Ошибка"}`,
					true,
				);
			}
		}
	};

	const getCurrentlyPlayingTrackId = () => {
		if (
			typeof module !== "undefined" &&
			module.exports &&
			module.exports.currentTrackId
		) {
			return module.exports.currentTrackId;
		}
		const id = yandexDownload.playingTrackId(document);
		if (id) currentTrackId = id;
		return currentTrackId;
	};

	const getCurrentCollectionInfo = () => {
		const route = yandexDownload.collectionRoute(window.location?.pathname);
		if (!route) return null;
		const { type, id } = route;
		const title = document.querySelector("h1")?.textContent?.trim() ||
			(type === "album" ? "Album " : "Playlist ") + id;
		if (type === "album") return { type, id, title };
		const owner = route.owner || document.querySelector('a[href*="/users/"]')
			?.getAttribute("href")?.match(/\/users\/([^/]+)/)?.[1];
		return { type, id, title, owner };
	};

	const playerUI = globalThis.createYandexPlayerUI({
		desktop: true,
		icons,
		equalizer: globalThis.appYaEqualizer,
		getCurrentlyPlayingTrackId,
		getCurrentCollectionInfo,
		renderTrackDownloadButton: renderTrackDownloadState,
		showDownloadNotice: showToast,
		downloadTrackById: handleTrackDownload,
		requestCollectionDownload: handleCollectionDownload,
	});
	const { createSidebarItem } = playerUI;

	const isValidHeaderContainer = (el) => {
		if (!el) return false;
		if (
			el.closest?.(
				'[class*="PlayerBar"], [class*="BarBelow"], [class*="VibePlayer"], [class*="VibePlayerBar"], [class*="Footer"], [class*="Bottom"], [class*="Timeline"], [class*="Progress"]',
			)
		) {
			return false;
		}
		if (typeof el.getBoundingClientRect === "function") {
			const rect = el.getBoundingClientRect();
			return (
				rect.width > 0 &&
				rect.height > 0 &&
				rect.top >= 0 &&
				rect.top < 150
			);
		}
		return true;
	};

	// --- AppYa Settings Button & Modal ---
	const syncSettingsButton = () => {
		const navGroup =
			document.querySelector(
				'[class*="NavbarDesktop_navigationGroup__"]',
			) ||
			document.querySelector('aside [class*="navigationGroup"]') ||
			document.querySelector("aside ul");

		if (navGroup) {
			const items = Array.from(navGroup.children);
			let collNavItem =
				items.find((li) => {
					if (
						li.classList.contains("yandex-nav-vibe-recs") ||
						li.classList.contains("appYa-nav-settings")
					)
						return false;
					const text = li.textContent?.trim().toLowerCase() || "";
					const link = li.querySelector?.("a");
					const href = (
						link?.getAttribute?.("href") || ""
					).toLowerCase();
					const hasCollIcon = Boolean(
						li.querySelector?.(
							'use[*|href*="collection"], use[*|href*="heart"], use[*|href*="favorite"], svg[class*="collection" i], svg[class*="heart" i]',
						),
					);
					return (
						text.includes("коллекц") ||
						text.includes("колекц") ||
						text.includes("collection") ||
						text.includes("моя музыка") ||
						href.includes("/collection") ||
						href.includes("/users/") ||
						hasCollIcon
					);
				}) ||
				items.find(
					(li) =>
						!li.classList.contains("yandex-nav-vibe-recs") &&
						!li.classList.contains("appYa-nav-settings"),
				) ||
				null;
			if (collNavItem?.nextElementSibling?.classList.contains("yandex-nav-vibe-recs")) {
				collNavItem = collNavItem.nextElementSibling;
			}

			let settingsNavItem = navGroup.querySelector(".appYa-nav-settings");
			if (!settingsNavItem) {
				settingsNavItem = createSidebarItem(
					"appYa-nav-settings appYa-settings-trigger", "AppYa", ICONS.gear, openSettingsModal,
				);
				settingsNavItem.setAttribute("data-appya-nav-settings", "true");

				if (collNavItem && collNavItem.parentNode) {
					collNavItem.parentNode.insertBefore(
						settingsNavItem,
						collNavItem.nextSibling,
					);
				} else {
					navGroup.appendChild(settingsNavItem);
				}
			} else {
				const isDirectlyAfter =
					(settingsNavItem.previousElementSibling &&
						settingsNavItem.previousElementSibling ===
							collNavItem) ||
					(collNavItem &&
						collNavItem.nextSibling === settingsNavItem);
				if (!isDirectlyAfter && collNavItem && collNavItem.parentNode) {
					collNavItem.parentNode.insertBefore(
						settingsNavItem,
						collNavItem.nextSibling,
					);
				}
			}

			const isModalOpen = Boolean(
				document.querySelector(".appYa-modal-overlay"),
			);
			if (isModalOpen) {
				settingsNavItem.classList.add("appYa-nav-settings-active");
				settingsNavItem.setAttribute("aria-current", "page");
			} else {
				settingsNavItem.classList.remove("appYa-nav-settings-active");
				settingsNavItem.setAttribute("aria-current", "false");
			}

			document.querySelector(".appYa-settings-fallback")?.remove();
			return;
		}

		// Without a sidebar, only attach settings to an actual page header.
		let btn = document.querySelector(".appYa-settings-fallback");

		// Never inject stray fixed fallback button if Vibe page / splash is active
		if (
			typeof document !== "undefined" &&
			document.querySelector?.(
				'[class*="VibePage_root"], [class*="VibePage_vibeAnimation"], [class*="VibeWidgetAnimation"]',
			)
		) {
			if (btn) btn.remove();
			return;
		}

		const candidates = [
			document.querySelector('[class*="HeaderDesktop_userControls__"]'),
			document.querySelector('[class*="HeaderDesktop_controls__"]'),
			document.querySelector('[class*="UserNavigation_root__"]'),
			document.querySelector('[class*="UserNavigation"]'),
			document.querySelector('[class*="HeaderControls"]'),
			document.querySelector('[class*="Header_controls"]'),
			document.querySelector('[class*="TopBar_controls"]'),
			document.querySelector('header[class*="Header"]'),
		].filter(Boolean);

		const userArea = candidates.find(isValidHeaderContainer);
		if (!userArea) {
			btn?.remove();
			return;
		}

		if (btn) {
			if (btn.parentElement !== userArea) {
				userArea.appendChild(btn);
			}
			return;
		}

		btn = document.createElement("button");
		btn.type = "button";
		btn.className = "appYa-settings-trigger appYa-settings-fallback";
		btn.innerHTML = `<span class="appYa-settings-fallback-label">AppYa</span>`;
		btn.title = "Настройки AppYa Desktop";
		btn.setAttribute("aria-label", "Настройки AppYa Desktop");
		btn.addEventListener("click", () => openSettingsModal());
		userArea.appendChild(btn);
	};

	window.appYaDesktop?.onWallpaperError?.((message) => {
		const checkbox = document.querySelector("#appya-wallpaper-check");
		if (checkbox) checkbox.checked = false;
		showToast(message, true);
	});

	const openSettingsModal = async () => {
		if (!window.appYaDesktop) return;

		const existing = document.querySelector(".appYa-modal-overlay");
		if (existing) existing.remove();

		const settingsNavItem = document.querySelector(".appYa-nav-settings");
		if (settingsNavItem) {
			settingsNavItem.classList.add("appYa-nav-settings-active");
			settingsNavItem.setAttribute("aria-current", "page");
		}

		const [authStatus, settings] = await Promise.all([
			window.appYaDesktop.getAuthStatus(),
			window.appYaDesktop.getSettings(),
		]);

		const overlay = document.createElement("div");
		overlay.className = "appYa-modal-overlay";

		const card = document.createElement("div");
		card.className = "appYa-modal-card";

		card.innerHTML = `
			<div class="appYa-modal-header">
				<div class="appYa-modal-title">
					AppYa Desktop Mod
				</div>
				<button type="button" class="appYa-modal-close" title="Закрыть" aria-label="Закрыть">${ICONS.close}</button>
			</div>

			<div class="appYa-modal-section">
				<div class="appYa-modal-label">Авторизация</div>
				<div class="appYa-auth-box">
					<div class="appYa-status-tag">
						<span class="appYa-status-text ${authStatus.authorized ? "authorized" : "unauthorized"}">${authStatus.authorized ? "Авторизован" : "Не авторизован"}</span>
					</div>
					<div>
						${
							authStatus.authorized
								? `<button class="appYa-btn appYa-btn-danger" id="appya-logout-btn">Выйти</button>`
								: `<button class="appYa-btn appYa-btn-primary" id="appya-login-btn">Авторизовать</button>`
						}
					</div>
				</div>
			</div>

			<div class="appYa-modal-section">
				<div class="appYa-modal-label">Качество аудио</div>
				<select class="appYa-select" id="appya-quality-select">
					<option value="lossless" ${yandexDownload.audioQuality(settings.audioQuality) === "lossless" ? "selected" : ""}>Lossless (FLAC)</option>
					<option value="high" ${yandexDownload.audioQuality(settings.audioQuality) === "nq" ? "selected" : ""}>Высокое (MP3 320)</option>
					<option value="standard" ${yandexDownload.audioQuality(settings.audioQuality) === "lq" ? "selected" : ""}>Стандартное (MP3 192)</option>
				</select>
			</div>

			<div class="appYa-modal-section">
				<div class="appYa-modal-label">Звук</div>
				<button type="button" class="appYa-btn appYa-btn-primary" id="appya-equalizer-btn">Эквалайзер</button>
			</div>

			<div class="appYa-modal-section">
				<label class="appYa-switch-label">
					<input type="checkbox" class="appYa-checkbox" id="appya-wallpaper-check" ${settings.wallpaper === true ? "checked" : ""} />
					<span class="appYa-switch-slider"></span>
					<span>Музыка на рабочем столе</span>
				</label>
			</div>

			<div class="appYa-modal-section">
				<div class="appYa-modal-label">Папка для скачивания</div>
				<div class="appYa-path-box">
					<div class="appYa-path-display" id="appya-folder-display"></div>
					<button class="appYa-btn appYa-btn-primary" id="appya-choose-folder-btn">Выбрать</button>
				</div>
			</div>

			<div class="appYa-modal-section">
				<label class="appYa-switch-label">
					<input type="checkbox" class="appYa-checkbox" id="appya-numbering-check" ${settings.numberingTracks ? "checked" : ""} />
					<span class="appYa-switch-slider"></span>
					<span>Нумеровать треки в альбомах (01. Track)</span>
				</label>
			</div>

			<div class="appYa-modal-section">
				<div class="appYa-modal-label">Параллельных скачиваний</div>
				<input type="number" min="1" max="16" class="appYa-input" id="appya-concurrency-input" value="${settings.downloadCount || 4}" />
			</div>
		`;

		card.querySelector("#appya-folder-display").textContent =
			settings.downloadFolder || "Папка «Музыка» (по умолчанию)";
		overlay.appendChild(card);
		document.body.appendChild(overlay);
		syncSettingsButton();

		// Event handlers
		let onKeyDown = null;
		const closeModal = () => {
			overlay.remove();
			if (
				onKeyDown &&
				typeof window !== "undefined" &&
				typeof window.removeEventListener === "function"
			) {
				window.removeEventListener("keydown", onKeyDown);
			}
			syncSettingsButton();
		};

		onKeyDown = (e) => {
			if (e.key === "Escape") {
				closeModal();
			}
		};
		if (
			typeof window !== "undefined" &&
			typeof window.addEventListener === "function"
		) {
			window.addEventListener("keydown", onKeyDown);
		}

		overlay
			.querySelector(".appYa-modal-close")
			.addEventListener("click", () => closeModal());
		overlay.addEventListener("click", (e) => {
			if (e.target === overlay) closeModal();
		});

		const loginBtn = overlay.querySelector("#appya-login-btn");
		overlay
			.querySelector("#appya-equalizer-btn")
			?.addEventListener("click", () => {
				if (window.appYaEqualizer?.toggleDesktopModal) {
					closeModal();
					window.appYaEqualizer.toggleDesktopModal();
				} else {
					showToast("Эквалайзер пока не загрузился", true);
				}
			});
		if (loginBtn) {
			loginBtn.addEventListener("click", async () => {
				loginBtn.disabled = true;
				loginBtn.textContent = "Авторизация...";
				const res = await window.appYaDesktop.startOAuth();
				if (res.success) {
					closeModal();
					openSettingsModal();
					showToast("Авторизация успешно завершена!");
				} else {
					loginBtn.disabled = false;
					loginBtn.textContent = "Авторизовать";
					showToast(
						`Ошибка авторизации: ${res.error || "Отменено"}`,
						true,
					);
				}
			});
		}

		const logoutBtn = overlay.querySelector("#appya-logout-btn");
		if (logoutBtn) {
			logoutBtn.addEventListener("click", async () => {
				await window.appYaDesktop.logout();
				closeModal();
				openSettingsModal();
				showToast("Сессия AppYa завершена");
			});
		}

		const qualitySelect = overlay.querySelector("#appya-quality-select");
		qualitySelect.addEventListener("change", async (e) => {
			await window.appYaDesktop.updateSettings({
				audioQuality: e.target.value,
			});
		});

		const wallpaperCheck = overlay.querySelector("#appya-wallpaper-check");
		wallpaperCheck?.addEventListener("change", async () => {
			wallpaperCheck.disabled = true;
			try {
				const saved = await window.appYaDesktop.updateSettings({
					wallpaper: wallpaperCheck.checked,
				});
				wallpaperCheck.checked = saved.wallpaper === true;
			} catch {
				wallpaperCheck.checked = !wallpaperCheck.checked;
				showToast("Не удалось сохранить настройку обоев", true);
			} finally {
				wallpaperCheck.disabled = false;
			}
		});

		const numberingCheck = overlay.querySelector("#appya-numbering-check");
		numberingCheck.addEventListener("change", async (e) => {
			await window.appYaDesktop.updateSettings({
				numberingTracks: e.target.checked,
			});
		});

		const concurrencyInput = overlay.querySelector(
			"#appya-concurrency-input",
		);
		concurrencyInput.addEventListener("change", async (e) => {
			const val = parseInt(e.target.value, 10);
			if (!isNaN(val) && val >= 1 && val <= 16) {
				await window.appYaDesktop.updateSettings({
					downloadCount: val,
				});
			}
		});

		const chooseFolderBtn = overlay.querySelector(
			"#appya-choose-folder-btn",
		);
		chooseFolderBtn.addEventListener("click", async () => {
			const res = await window.appYaDesktop.chooseDownloadFolder();
			if (res.success && res.folder) {
				overlay.querySelector("#appya-folder-display").textContent =
					res.folder;
			}
		});
	};

	const syncDownloadControls = () => {
		playerUI.syncPlayerUI();
		document.querySelectorAll("[data-appya-download]").forEach(renderTrackDownloadState);
		syncSettingsButton();
	};

	const runtime = globalThis.appYaCore.startSiteRuntime({
		root: document.body || document.documentElement,
		adapter: { syncUi: syncDownloadControls },
	});
	const scheduleUiSync = runtime?.schedule || syncDownloadControls;

	playerUI.observePlayback((id) => {
		currentTrackId = id;
		scheduleUiSync();
	});
	syncDownloadControls();
	console.log("[AppYa/renderer] AppYa Desktop UI initialized successfully.");

	if (typeof module !== "undefined" && module.exports) {
		module.exports = {
			...playerUI,
			...keys,
			ICONS,
			getCurrentCollectionInfo,
			syncSettingsButton,
			syncDownloadControls,
			setButtonState,
			showToast,
		};
	}
})();
