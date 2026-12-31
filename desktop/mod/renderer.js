"use strict";

(() => {
    if (window.__APPYA_DESKTOP_INITIALIZED__) return;
    window.__APPYA_DESKTOP_INITIALIZED__ = true;

    // The installer loads the shared page scripts before this desktop adapter.
    let keys;
    if (typeof module !== "undefined" && module.exports) {
        require("../../ui/injected/icons.js");
        require("../../js/core/runtime.js");
        require("../../ui/injected/actions.js");
        require("../../js/core/job-state.js");
        globalThis.appYaYandexDownload = require("../../js/sites/yandex/download-common.js");
        globalThis.appYaYandexDom = require("../../js/sites/yandex/player-dom.js");
        globalThis.createYandexDownloads = require("../../ui/injected/yandex/downloads.js");
        globalThis.createYandexPlayerUI = require("../../ui/injected/yandex/player.js");
        globalThis.appYaDesktopControls = require("../../ui/injected/yandex/desktop.js");
        keys = require("../../js/sites/yandex/keyboard.js");
        keys.installSpacePlayPauseHotkey();
    }
    const yandexDownload = globalThis.appYaYandexDownload;
    const icons = globalThis.appYa.icons;
    const controls = globalThis.appYaDesktopControls;
    const { showToast } = controls;
    const playback = globalThis.appYaYandexDom.playback(document);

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
        openSettings: openSettingsModal,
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
    const syncSettingsButton = () => controls.syncSettingsButton(playerUI.createSidebarItem, openSettingsModal);
    window.appYaDesktop?.onWallpaperError?.((message) => showToast(message, true));

    let closeSettings;
    function openSettingsModal() {
        if (!desktop) return;
        if (closeSettings) return closeSettings();
        closeSettings = loadAppYaUI().openSettings({
            bridge: desktop,
            jobs,
            observeJobs(listener) {
                refreshList = listener;
                return () => { if (refreshList === listener) refreshList = null; };
            },
            restoreDownloads,
            notify: showToast,
            sync(opened, close) {
                closeSettings = opened ? close : null;
                syncSettingsButton();
            },
            equalizer: () => window.appYaEqualizer?.toggleDesktopModal,
        });
    }

    let playlistSearch, unsupportedSearch;
    function syncPlaylistSearch() {
        if (typeof loadAppYaUI !== "function") return;
        const root = document.querySelector('[class*="SearchPlaylistInput_root__"]');
        try {
            if (playlistSearch && (playlistSearch.root !== root || !playlistSearch.host.isConnected ||
                !playlistSearch.catalog.alive())) {
                playlistSearch.remove();
                playlistSearch = null;
            }
            if (!root || root === unsupportedSearch) return;
            playlistSearch ??= loadAppYaUI().mountPlaylistSearch(root);
            playlistSearch?.view.sync();
        } catch (error) {
            unsupportedSearch = root;
            playlistSearch?.remove();
            playlistSearch = null;
            console.warn("[AppYa] Оставлен штатный поиск плейлиста", error.message);
        }
    }

    const syncDownloadControls = () => {
        playerUI.syncPlayerUI();
        // Detached/reused controls outside a native player surface can change ID.
        for (const button of document.querySelectorAll("[data-appya-download][data-appya-render-key]")) {
            if (button.dataset.appyaRenderKey.split("|", 1)[0] !== button.dataset.appyaTrackId)
                downloads.renderTrackDownloadButton(button);
        }
        syncSettingsButton();
        syncPlaylistSearch();
        globalThis.appYaVibeSpectrum?.sync();
    };

    const runtime = globalThis.appYaCore.startSiteRuntime({
        root: document.body || document.documentElement,
        adapter: {
            syncUi: syncDownloadControls,
            syncChanges(records) {
                if (!playerUI.syncListChanges(records)) syncDownloadControls();
            },
        },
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
            getCurrentCollectionInfo,
            syncSettingsButton,
            syncDownloadControls,
            setButtonState,
            showToast,
        };
    }
})();
