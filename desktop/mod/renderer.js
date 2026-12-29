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
        require("../../js/core/job-state.js");
        globalThis.appYaYandexDownload = require("../../js/sites/yandex/download-common.js");
        globalThis.appYaYandexDom = require("../../js/sites/yandex/player-dom.js");
        globalThis.createYandexDownloads = require("../../js/sites/yandex/download-ui.js");
        globalThis.createYandexPlayerUI = require("../../js/sites/yandex/player-ui.js");
        keys = require("../../js/sites/yandex/keyboard.js");
        keys.installSpacePlayPauseHotkey();
    }
    const yandexDownload = globalThis.appYaYandexDownload;
    const icons = globalThis.appYa.icons;
    const ICONS = {
        gear: (anchor) => { anchor.innerHTML = `<svg class="appYa-gear-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`; },
        music: `<svg class="appYa-toast-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
        warning: `<svg class="appYa-toast-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
        close: `<svg class="appYa-close-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
    };

    const playback = globalThis.appYaYandexDom.playback(document);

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
        }, 3000);
    };

    const downloads = globalThis.createYandexDownloads({
        icons,
        showNotice: showToast,
        async submitTrack(trackId) {
            if (!window.appYaDesktop) throw new Error("Связь с AppYa недоступна.");
            const result = await window.appYaDesktop.downloadTrack(trackId);
            if (!result?.jobId) throw new Error("Загрузка не была принята.");
            return { ...result, taskId: result.jobId };
        },
        async submitCollection(info) {
            if (!window.appYaDesktop) throw new Error("Связь с AppYa недоступна.");
            try {
                const result = await window.appYaDesktop.downloadCollection(info);
                if (!result?.jobId) throw new Error("Загрузка не была принята.");
                return result;
            } catch (error) {
                if (/AUTH|Authorization|SITE_LOGIN_REQUIRED/.test(error.message)) openSettingsModal();
                throw error;
            }
        },
    });

    const setButtonState = (button, state, percent, savedFile) =>
        downloads.setButtonState(button, state, { percent, savedFile });
    const jobs = new Map();
    let refreshList;
    function receiveDownload(job, silent = false) {
        if (!job?.jobId) return;
        const old = jobs.get(job.jobId);
        if (old && (old.generation > job.generation ||
            (old.generation === job.generation && old.revision >= job.revision))) return;
        jobs.set(job.jobId, job);
        if (job.finishedOrder) {
            const recent = [...jobs.values()].filter(item => item.finishedOrder)
                .sort((a, b) => b.finishedOrder - a.finishedOrder);
            for (const expired of recent.slice(20)) jobs.delete(expired.jobId);
        }
        refreshList?.();
        if (job.type !== "single") {
            downloads.acceptCollection(job.jobId, job);
            return;
        }
        const phase = { preparing: "resolving", transferring: "downloading" }[job.phase] ||
            job.phase || (job.bytesReceived > 0 ? "downloading" : "resolving");
        let state = job.status === "active" ? phase : job.status;
        let error = yandexDownload.errorMessages[job.errorCode];
        const savedFile = job.status === "completed" && job.savedFile?.name && job.savedFile?.path &&
            Number(job.savedFile.bytes) > 0 ? job.savedFile : null;
        if (state === "completed" && !savedFile) {
            state = "failed";
            error = "Не удалось подтвердить запись аудиофайла.";
        }
        downloads.acceptTrack(job.trackId, {
            taskId: job.jobId, generation: job.generation, revision: job.revision,
            state, phase, bytesReceived: job.bytesReceived, percent: job.percent, error, savedFile, warning: job.warning,
        }, silent);
    }
    const desktop = window.appYaDesktop;
    desktop?.onDownloadProgress?.(job => receiveDownload(job));
    function restoreDownloads() {
        desktop?.getDownloadState?.().then(snapshot => {
            for (const job of snapshot) receiveDownload(job, true);
        }).catch(() => showToast("Не удалось восстановить список загрузок", true));
    }
    restoreDownloads();

    const getCurrentlyPlayingTrackId = () => {
        if (
            typeof module !== "undefined" &&
            module.exports &&
            module.exports.currentTrackId
        ) {
            return module.exports.currentTrackId;
        }
        return playback.read().id;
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
        renderTrackDownloadButton: downloads.renderTrackDownloadButton,
        syncCollectionButton: downloads.syncCollectionButton,
        showDownloadNotice: (message) => showToast(message, true),
        downloadTrackById: downloads.requestTrack,
        requestCollectionDownload: downloads.requestCollection,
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

    window.appYaDesktop?.onWallpaperError?.((message) => showToast(message, true));

    function renderDownloads(list) {
        const rows = new Map(Array.from(list.children, row => [row.dataset.job, row]));
        if (!jobs.size) {
            list.textContent = "Нет загрузок";
            return;
        }
        if (!rows.size) list.textContent = "";
        const ordered = [...jobs.values()].sort((a, b) =>
            Number(Boolean(a.finishedOrder)) - Number(Boolean(b.finishedOrder)) ||
            b.finishedOrder - a.finishedOrder || b.generation - a.generation);
        for (const [index, job] of ordered.entries()) {
            let row = rows.get(job.jobId);
            if (!row) {
                row = document.createElement("article");
                row.dataset.job = job.jobId;
                row.innerHTML = `<strong></strong><div class="appYa-job-status"></div>
                    <progress max="100"></progress><div class="appYa-job-actions">
                    <button class="appYa-btn" data-action="folder">Открыть папку</button>
                    <button class="appYa-btn appYa-btn-danger" data-action="cancel">Отменить</button>
                    <button class="appYa-btn appYa-btn-primary" data-action="retry">Повторить ошибки</button></div>`;
                row.addEventListener("click", async event => {
                    const action = event.target.dataset.action;
                    if (!action) return;
                    event.target.disabled = true;
                    try {
                        const id = row.dataset.job;
                        if (action === "folder" && !await desktop.openDownloadFolder(id)) throw new Error();
                        if (action === "cancel") await desktop.cancelDownload(id);
                        if (action === "retry") await desktop.retryDownload(id);
                    } catch {
                        showToast(action === "folder" ? "Папка недоступна" : "Не удалось изменить задание", true);
                    } finally {
                        event.target.disabled = false;
                    }
                });
            }
            if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
            rows.delete(job.jobId);
            if (row.dataset.revision === String(job.revision)) continue;
            row.dataset.revision = String(job.revision);
            row.querySelector("strong").textContent = job.title || job.savedFile?.name || "Загрузка";
            const busy = job.status === "active";
            const phase = { preparing: "Подготовка", queued: "В очереди", saving: "Сохранение", transferring: "Скачивание" };
            const progress = row.querySelector("progress");
            progress.hidden = !busy;
            if (Number.isFinite(job.percent)) progress.value = job.percent;
            else progress.removeAttribute("value");
            const status = busy ? [phase[job.phase], job.total > 1 ? `${job.completed + job.failed} из ${job.total}` :
                Number.isFinite(job.percent) ? job.percent + "%" : ""].filter(Boolean).join(" · ")
                : globalThis.appYaCore.jobState.describeBatchResult(job);
            row.querySelector(".appYa-job-status").textContent = [
                status, job.warning, job.failed && (yandexDownload.errorMessages[job.errorCode] || job.errorCode),
            ].filter(Boolean).join(" · ");
            const folder = row.querySelector("[data-action=folder]");
            folder.hidden = !job.folder;
            folder.title = job.folder || "";
            row.querySelector("[data-action=cancel]").hidden = !busy;
            const retry = row.querySelector("[data-action=retry]");
            retry.hidden = !job.retryable;
            retry.textContent = job.total === 1 ? "Повторить" : `Повторить неудачные (${job.failed})`;
        }
        for (const row of rows.values()) row.remove();
    }

    const setupWallpaperSettings = (card, initial) => {
        const bridge = window.appYaDesktop;
        const button = card.querySelector("#appya-wallpaper-options");
        const general = card.querySelector("#appya-wallpaper-back");
        const history = card.querySelector("#appya-downloads-tab");
        const list = card.querySelector("#appya-downloads");
        const switches = (fields) => fields.map(([name, text]) => `
            <label class="appYa-switch-label">
                <input type="checkbox" class="appYa-checkbox" name="${name}">
                <span class="appYa-switch-slider"></span>${text}
            </label>`).join("");
        const panel = document.createElement("div");
        panel.className = "appYa-wallpaper-panel";
        panel.hidden = true;
        panel.innerHTML = `
            <div class="appYa-wallpaper-row">
                <label class="appYa-switch-label">
                    <input type="checkbox" class="appYa-checkbox" id="appya-wallpaper-check">
                    <span class="appYa-switch-slider"></span>Живые обои
                </label>
                <button type="button" class="appYa-btn" id="appya-wallpaper-identify">Показать номера</button>
            </div>
            <div id="appya-wallpaper-screen" role="group" aria-label="Экран"></div>
            <div class="appYa-wallpaper-layout">
                <label class="appYa-wallpaper-field">Режим экрана
                    <select class="appYa-select" name="view">
                        <option value="player">Плеер</option>
                        <option value="clock">Часы и очередь</option>
                        <option value="off">Выключено</option>
                    </select>
                </label>
                <div class="appYa-wallpaper-hint" role="status"></div>
            </div>
            <section id="appya-wallpaper-clock" class="appYa-settings-group">
                <h3>Часы и очередь</h3>
                <div class="appYa-clock-layout">
                    <div class="appYa-clock-options">
                        <label class="appYa-wallpaper-field">Положение часов
                            <select class="appYa-select" name="clockPosition">
                                <option value="center">Над очередью</option>
                                <option value="below">Под очередью</option>
                                <option value="bottom-right">Справа внизу</option>
                                <option value="bottom-left">Слева внизу</option>
                                <option value="top-right">Справа вверху</option>
                                <option value="top-left">Слева вверху</option>
                            </select>
                        </label>
                        <label class="appYa-wallpaper-field">
                            <span>Толщина цифр <output></output></span>
                            <input type="range" min="200" max="700" step="100" name="clockWeight">
                        </label>
                    </div>
                    <div class="appYa-clock-preview" aria-hidden="true">
                        <div class="appYa-preview-list"><i></i><i></i><i></i><i></i></div>
                        <div class="appYa-preview-face">
                            <span data-preview="source">Моя волна</span>
                            <b data-preview="time"></b>
                            <span data-preview="date"></span>
                        </div>
                    </div>
                </div>
                <div class="appYa-wallpaper-grid">
                    ${switches([["time", "Время"], ["seconds", "Секунды"], ["source", "Источник"], ["date", "Дата"],
                        ["queue", "Очередь треков"], ["likes", "Сердечки в очереди"], ["portrait", "Фото исполнителя"]])}
                </div>
            </section>
            <section class="appYa-settings-group" id="appya-wallpaper-player">
                <h3>Плеер</h3>
                <div class="appYa-wallpaper-grid">
                    ${switches([["lyrics", "Текст песни"], ["countdown", "Отсчёт до первой строки"],
                        ["progress", "Прогресс трека"], ["listeners", "Число слушателей"]])}
                </div>
            </section>
            <section class="appYa-settings-group" id="appya-wallpaper-background">
                <h3>Фон и движение</h3>
                <div class="appYa-wallpaper-grid">
                    <label class="appYa-wallpaper-field">Стиль фона
                        <select class="appYa-select" name="background">
                            <option value="liquid">Жидкий свет</option>
                            <option value="aurora">Северное сияние</option>
                            <option value="prism">Призма</option>
                            <option value="bokeh">Боке</option>
                            <option value="classic">Размытая обложка</option>
                        </select>
                    </label>
                    <label class="appYa-wallpaper-field">Анимация
                        <select class="appYa-select" name="animation">
                            <option value="wave">Волна</option>
                            <option value="pulse">Пульс</option>
                            <option value="drift">Плавный фон</option>
                            <option value="static">Статика</option>
                        </select>
                    </label>
                    <label class="appYa-wallpaper-field" id="appya-wallpaper-fps">Частота кадров
                        <select class="appYa-select" name="fps">
                            <option value="15">15 FPS</option>
                            <option value="30">30 FPS</option>
                            <option value="60">60 FPS</option>
                        </select>
                    </label>
                    <label class="appYa-wallpaper-field">
                        <span>Размытие фона <output></output></span>
                        <input type="range" min="0" max="15" name="blur">
                    </label>
                    <label class="appYa-wallpaper-field" id="appya-wallpaper-shade">
                        <span>Затемнение фото <output></output></span>
                        <input type="range" min="0" max="100" name="shade">
                    </label>
                </div>
            </section>
            <label class="appYa-switch-label">
                <input type="checkbox" class="appYa-checkbox" id="appya-wallpaper-pause">
                <span class="appYa-switch-slider"></span>Приостанавливать анимацию, когда экран закрыт окном
            </label>
        `;
        const content = card.querySelector(".appYa-settings-content");
        content.appendChild(panel);
        const find = (selector) => panel.querySelector(selector);
        const screen = find("#appya-wallpaper-screen");
        const pause = find("#appya-wallpaper-pause");
        const enabled = find("#appya-wallpaper-check");
        const hint = find(".appYa-wallpaper-hint");
        function showRange(input) {
            input.parentElement.querySelector("output").textContent = input.value +
                (input.name === "shade" ? "%" : input.name === "blur" ? " / 15" : "");
            if (input.name === "clockWeight") find('[data-preview="time"]').style.fontWeight = input.value;
        }
        const controls = panel.querySelectorAll("[name]");
        let settings = initial;
        let screens = [];
        let selected;
        let saving = false;

        function valuesFor(item) {
            return settings.wallpaperScreens?.find((entry) => entry.id === item.id) || item;
        }

        function showScreen() {
            pause.checked = settings.wallpaperAutoPause !== false;
            enabled.checked = settings.wallpaper === true;
            screens.forEach((item, index) => {
                const tab = screen.children[index];
                tab.setAttribute("aria-pressed", String(selected === item));
                const view = valuesFor(item).view;
                tab.lastChild.textContent = view === "player" ? "Плеер" : view === "clock" ? "Часы и очередь" : "Выключено";
            });
            hint.hidden = !!selected;
            hint.textContent = selected ? "" : "Нет доступных экранов";
            find('[name="view"]').disabled = !selected;
            const values = selected && valuesFor(selected);
            const off = !values || values.view === "off";
            find("#appya-wallpaper-background").hidden = off;
            find("#appya-wallpaper-clock").hidden = values?.view !== "clock";
            find("#appya-wallpaper-player").hidden = values?.view !== "player";
            if (!values) return;
            for (const control of controls) {
                if (control.type === "checkbox") control.checked = values[control.name];
                else control.value = values[control.name];
                if (control.type === "range") showRange(control);
            }
            find("#appya-wallpaper-fps").hidden = values.animation === "static";
            find("#appya-wallpaper-shade").hidden = values.view !== "clock" || !values.portrait;
            find('[name="countdown"]').disabled = !values.lyrics;
            find('[name="likes"]').disabled = !values.queue;
            find('[name="seconds"]').disabled = !values.time;
            find('[name="clockWeight"]').disabled = !values.time;
            if (values.view === "clock") {
                const preview = find(".appYa-clock-preview");
                preview.dataset.position = values.clockPosition;
                for (const name of ["source", "time", "date"]) {
                    find('[data-preview="' + name + '"]').style.visibility = values[name] ? "" : "hidden";
                }
                const now = new Date();
                find('[data-preview="time"]').textContent = now.toLocaleTimeString("ru-RU", {
                    hour: "2-digit", minute: "2-digit", second: values.seconds ? "2-digit" : undefined,
                });
                find('[data-preview="date"]').textContent = now.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
                find(".appYa-preview-list").style.visibility = values.queue ? "" : "hidden";
            }
        }

        function showScreens(items) {
            selected = items.find((item) => item.id === selected?.id) || items[0];
            screens = items;
            if (pages[cursor].tab === button) pages[cursor].id = selected?.id;
            screen.replaceChildren();
            for (const item of items) {
                const tab = document.createElement("button");
                tab.type = "button";
                tab.textContent = `Экран ${item.number}${item.number === 1 ? " · Основной" : ""}`;
                tab.title = [item.label, `${item.width} × ${item.height}`].filter(Boolean).join(" · ");
                tab.appendChild(document.createElement("span"));
                tab.addEventListener("click", () => visit(button, item.id));
                screen.appendChild(tab);
            }
            showScreen();
        }

        async function save(partial) {
            if (saving) return;
            saving = true;
            for (const control of [enabled, pause, ...controls]) control.disabled = true;
            try {
                settings = await bridge.updateSettings(partial);
            } catch {
                showToast("Не удалось сохранить настройку обоев", true);
            }
            for (const control of [enabled, pause, ...controls]) control.disabled = false;
            saving = false;
            showScreen();
        }

        const back = card.querySelector("#appya-step-back");
        const forward = card.querySelector("#appya-step-forward");
        const pages = [{ tab: general, scroll: 0 }];
        let cursor = 0;
        function openPage(page) {
            const { tab } = page;
            panel.hidden = tab !== button;
            list.hidden = tab !== history;
            card.querySelector(".appYa-general").hidden = tab !== general;
            for (const item of [general, button, history]) item.setAttribute("aria-pressed", String(item === tab));
            back.disabled = cursor === 0;
            forward.disabled = cursor === pages.length - 1;
            if (tab === button) {
                selected = screens.find(item => item.id === page.id) || selected || screens[0];
                page.id = selected?.id;
                showScreen();
            } else if (tab === history) {
                refreshList();
                restoreDownloads();
            }
            content.scrollTop = page.scroll;
        }
        function visit(tab, id) {
            const current = pages[cursor];
            if (current.tab === tab && current.id === id) return;
            current.scroll = content.scrollTop;
            pages.splice(cursor + 1, pages.length, { tab, id, scroll: 0 });
            if (pages.length > 64) pages.shift();
            cursor = pages.length - 1;
            openPage(pages[cursor]);
        }
        function step(direction) {
            if (!pages[cursor + direction]) return;
            pages[cursor].scroll = content.scrollTop;
            cursor += direction;
            openPage(pages[cursor]);
        }
        refreshList = () => { if (!list.hidden) renderDownloads(list); };
        history.addEventListener("click", () => visit(history));
        button.addEventListener("click", () => visit(button, selected?.id));
        general.addEventListener("click", () => visit(general));
        back.addEventListener("click", () => step(-1));
        forward.addEventListener("click", () => step(1));

        // Windows can report one side-button click through both Chromium and app-command.
        let lastNavigation;
        function navigate(direction, via) {
            const now = performance.now();
            if (lastNavigation?.direction === direction && lastNavigation.via !== via &&
                now - lastNavigation.at < 220) return;
            lastNavigation = { direction, via, at: now };
            step(direction);
        }
        function onNavigation(event) {
            let direction;
            if (event.type === "keydown") {
                if (event.key === "BrowserBack" || (event.altKey && event.key === "ArrowLeft")) direction = -1;
                if (event.key === "BrowserForward" || (event.altKey && event.key === "ArrowRight")) direction = 1;
            } else if (event.button === 3 || event.button === 4) {
                direction = event.button === 3 ? -1 : 1;
            }
            if (!direction) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.type !== "mousedown" && !event.repeat) navigate(direction, event.type);
        }
        const events = ["keydown", "mousedown", "mouseup", "auxclick"];
        for (const type of events) window.addEventListener?.(type, onNavigation, true);
        const unsubscribeNavigation = bridge.onSettingsNavigation?.(direction => {
            if (direction === -1 || direction === 1) navigate(direction, "native");
        });
        let screenRevision = 0;
        bridge.getWallpaperScreens?.().then(items => {
            if (!screenRevision) showScreens(items);
        }).catch(() => showToast("Не удалось получить список экранов", true));
        find("#appya-wallpaper-identify").addEventListener("click", async () => {
            try {
                await bridge.identifyWallpaperScreens();
            } catch {
                showToast("Не удалось показать номера экранов", true);
            }
        });
        enabled.addEventListener("change", () => save({ wallpaper: enabled.checked }));
        pause.addEventListener("change", () => save({ wallpaperAutoPause: pause.checked }));
        for (const control of controls) {
            if (control.type === "range") control.addEventListener("input", () => showRange(control));
            control.addEventListener("change", () => {
                if (!selected) return;
                const config = { id: selected.id };
                for (const input of controls) {
                    config[input.name] = input.type === "checkbox" ? input.checked :
                        input.type === "range" || input.name === "fps" ? Number(input.value) : input.value;
                }
                const others = (settings.wallpaperScreens || []).filter((item) => item.id !== selected.id);
                save({ wallpaperScreens: [...others, config] });
            });
        }
        const unsubscribe = bridge.onWallpaperScreensChanged?.(items => {
            screenRevision++;
            showScreens(items);
        });
        const unsubscribeSettings = bridge.onSettingsChanged?.((updated) => {
            settings = updated;
            if (!saving) showScreen();
        });
        return () => {
            refreshList = null;
            for (const type of events) window.removeEventListener?.(type, onNavigation, true);
            unsubscribeNavigation?.();
            unsubscribe?.();
            unsubscribeSettings?.();
        };
    };

    const openSettingsModal = async () => {
        if (!window.appYaDesktop) return;

        const existing = document.querySelector(".appYa-modal-overlay");
        if (existing) existing.querySelector(".appYa-modal-close")?.click();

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
        card.setAttribute("role", "dialog");
        card.setAttribute("aria-modal", "true");
        card.setAttribute("aria-label", "Настройки AppYa");

        card.innerHTML = `
            <div class="appYa-modal-header">
                <div class="appYa-modal-title">
                    <button type="button" class="appYa-step" id="appya-step-back" title="Назад" aria-label="Назад" disabled>
                        <svg viewBox="0 0 24 24"><path d="m15 6-6 6 6 6"/></svg>
                    </button>
                    <button type="button" class="appYa-step" id="appya-step-forward" title="Вперёд" aria-label="Вперёд" disabled>
                        <svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>
                    </button>
                    Настройки AppYa
                </div>
                <button type="button" class="appYa-modal-close" title="Закрыть" aria-label="Закрыть">${ICONS.close}</button>
            </div>
            <div class="appYa-tabs">
                <button type="button" id="appya-wallpaper-back" aria-pressed="true">Общие</button>
                <button type="button" id="appya-downloads-tab" aria-pressed="false">Загрузки</button>
                <button type="button" id="appya-wallpaper-options" aria-pressed="false">Живые обои</button>
            </div>

            <div class="appYa-settings-content">
            <div id="appya-downloads" hidden></div>
            <div class="appYa-general">

			<div class="appYa-modal-section">
				<div class="appYa-modal-label">Авторизация</div>
				<div class="appYa-auth-box">
					<div class="appYa-status-tag">
						<span class="appYa-status-text ${authStatus.authorized ? "authorized" : "unauthorized"}">${authStatus.source === "session" ? "Вход через Яндекс Музыку" : authStatus.authorized ? "Вход через AppYa" : "Нет авторизации"}</span>
					</div>
					<div>
						${authStatus.source === "session" ? "" : authStatus.authorized
                ? `<button class="appYa-btn appYa-btn-danger" id="appya-logout-btn">Отключить авторизацию AppYa</button>`
                : `<button class="appYa-btn appYa-btn-primary" id="appya-login-btn">Авторизовать</button>`
            }
					</div>
				</div>
			</div>

			<div class="appYa-modal-section">
                <label class="appYa-switch-label" title="Название и исполнитель передаются в LRCLIB, Песни.net, Lyricsnet и lyrics.ovh">
                    <input type="checkbox" class="appYa-checkbox" id="appya-lyrics-check" ${settings.externalLyrics !== false ? "checked" : ""}>
                    <span class="appYa-switch-slider"></span>Искать недостающие тексты
                </label>
                <label class="appYa-switch-label" title="AppYa заранее анализирует следующий трек, если запись сохранена в этом сеансе. Если текста нет, TinyASR показывает черновик. Звук остаётся на компьютере.">
                    <input type="checkbox" class="appYa-checkbox" id="appya-asr-model" ${settings.lyricsAnalysis !== false ? "checked" : ""}>
                    <span class="appYa-switch-slider"></span>Автоанализ текста · TinyASR
                </label>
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
                <label class="appYa-modal-label" for="appya-cover-select">Размер обложки</label>
                <select class="appYa-select" id="appya-cover-select">
                    ${["100", "200", "400", "600", "800", "1000"].map(size =>
                        `<option value="${size}" ${size === settings.coverQuality ? "selected" : ""}>${size} × ${size}</option>`).join("")}
                </select>
            </div>
            <div class="appYa-modal-section">
				<div class="appYa-modal-label">Звук</div>
				<button type="button" class="appYa-btn appYa-btn-primary" id="appya-equalizer-btn">Эквалайзер</button>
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
					<span>Нумеровать треки в альбомах</span>
				</label>
			</div>

			<div class="appYa-modal-section">
				<div class="appYa-modal-label">Параллельных скачиваний</div>
				<input type="number" min="1" max="16" class="appYa-input" id="appya-concurrency-input" value="${settings.downloadCount || 4}" />
			</div>
            </div>
            </div>
        `;

        card.querySelector("#appya-folder-display").textContent =
            settings.downloadFolder || "Папка «Музыка»";
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        syncSettingsButton();

        // Event handlers
        const cleanupWallpaper = setupWallpaperSettings(card, settings);
        let onKeyDown = null;
        const closeModal = () => {
            cleanupWallpaper();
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
            if (e.target === overlay && e.button === 0) closeModal();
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
                showToast("Авторизация AppYa отключена");
            });
        }

        overlay.querySelector("#appya-cover-select").addEventListener("change", event =>
            window.appYaDesktop.updateSettings({ coverQuality: event.target.value }));
        const qualitySelect = overlay.querySelector("#appya-quality-select");
        qualitySelect.addEventListener("change", async (e) => {
            await window.appYaDesktop.updateSettings({
                audioQuality: e.target.value,
            });
        });


        const lyricsCheck = overlay.querySelector("#appya-lyrics-check");
        const modelCheck = overlay.querySelector("#appya-asr-model");
        modelCheck.disabled = !lyricsCheck.checked;
        modelCheck.addEventListener("change", async () => {
            modelCheck.disabled = true;
            try {
                await window.appYaDesktop.updateSettings({ lyricsAnalysis: modelCheck.checked });
            } catch {
                modelCheck.checked = !modelCheck.checked;
                showToast("Не удалось сохранить настройку TinyASR", true);
            } finally { modelCheck.disabled = !lyricsCheck.checked; }
        });
        lyricsCheck.addEventListener("change", async () => {
            const enabled = lyricsCheck.checked;
            lyricsCheck.disabled = true;
            try {
                await window.appYaDesktop.updateSettings({ externalLyrics: enabled });
            } catch {
                lyricsCheck.checked = !enabled;
                showToast("Не удалось сохранить настройку текстов", true);
            } finally {
                lyricsCheck.disabled = false;
                modelCheck.disabled = !lyricsCheck.checked;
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
        // Detached/reused controls outside a native player surface can change ID.
        for (const button of document.querySelectorAll("[data-appya-download][data-appya-render-key]")) {
            if (button.dataset.appyaRenderKey.split("|", 1)[0] !== button.dataset.appyaTrackId)
                downloads.renderTrackDownloadButton(button);
        }
        syncSettingsButton();
    };

    const runtime = globalThis.appYaCore.startSiteRuntime({
        root: document.body || document.documentElement,
        adapter: { syncUi: syncDownloadControls },
    });
    const scheduleUiSync = runtime?.schedule || syncDownloadControls;

    playerUI.observePlayback((id, _source, media) => {
        playback.update(id, media?.currentTime, media?.paused);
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
