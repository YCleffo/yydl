import { computed, shallowReactive } from "vue";
import { needsRefresh, pageKey, readContext } from "./context.js";
import { createTransfers, mergeCurrent } from "./transfers.js";
import { formatChoices } from "./presentation.js";

export function createPopup(api, core) {
    // Media descriptors can be large. Only their root snapshots and job references change.
    const state = shallowReactive({
        phase: "loading", site: null, tabId: null, tabUrl: null, context: null, page: 0,
        queue: [], pending: "", pendingQuality: "", notice: null, settings: false,
        contextTimer: null, jobTimer: null, queueTimer: null,
    });
    const transfers = createTransfers(api, core.jobState, state);
    const site = computed(() => core.sources.get(state.site));
    const config = computed(() => site.value?.popup || {});
    const choices = computed(() => formatChoices(state.context, config.value, core.formatPlanner));
    const selected = computed(() => state.pendingQuality || state.context?.selectedFormatId || "");
    let tabRevision = 0;
    let qualityRevision = 0;
    let contextRequest;
    let stopped = false;

    function resetPage() {
        clearTimeout(state.jobTimer);
        state.jobTimer = null;
        state.page++;
        state.pending = state.pendingQuality = "";
        state.notice = null;
        qualityRevision++;
    }

    function acceptContext(incoming, revision) {
        const previous = state.context;
        const samePage = previous && pageKey(previous) === pageKey(incoming);
        if (!samePage) resetPage();
        const job = mergeCurrent(core.jobState, incoming, samePage ? previous.job : null, incoming.job);
        const preserve = samePage && (state.pendingQuality || qualityRevision !== revision);
        const next = shallowReactive({ ...incoming, job });
        if (preserve) next.selectedFormatId = previous.selectedFormatId;
        state.context = next;
        const formats = choices.value?.options;
        if (formats?.length) {
            const match = formats.find(option => option.value === String(next.selectedFormatId) &&
                (!option.disabled || config.value.quality.allowSelectedUnavailable));
            next.selectedFormatId = (match || formats.find(option => !option.disabled))?.value || "";
        }
        if (!samePage && next.entity?.id) transfers.pollJob();
    }

    function scheduleContext() {
        if (!stopped && state.phase === "supported" && needsRefresh(config.value, state.context))
            state.contextTimer = setTimeout(pollContext, 900);
    }

    async function pollContext() {
        clearTimeout(state.contextTimer);
        state.contextTimer = null;
        if (stopped || state.phase !== "supported" || !needsRefresh(config.value, state.context)) return;
        const page = state.page;
        if (contextRequest === page) return;
        contextRequest = page;
        const quality = qualityRevision;
        try {
            const incoming = await api.tabs.sendMessage(state.tabId, { action: "appya.get-page-context" });
            if (page === state.page && incoming?.source === state.site && incoming.supported) acceptContext(incoming, quality);
        } catch {
            // Keep the last track visible while the tab is changing its player.
        } finally {
            if (contextRequest === page) {
                contextRequest = null;
                scheduleContext();
            }
        }
    }

    async function refresh() {
        if (stopped) return;
        const revision = ++tabRevision;
        const current = () => revision === tabRevision && !stopped;
        resetPage();
        clearTimeout(state.contextTimer);
        contextRequest = null;
        Object.assign(state, { context: null, contextTimer: null, tabId: null, site: null, tabUrl: null, phase: "loading" });
        try {
            const [tab] = await api.tabs.query({ active: true, currentWindow: true });
            if (!current()) return;
            state.tabId = tab?.id ?? null;
            state.tabUrl = tab?.url || null;
            state.site = core.detectSiteFromUrl(tab?.url);
            if (!state.site || state.tabId == null) {
                state.phase = "unsupported";
                return;
            }
            const incoming = await readContext(api, state.tabId, state.site, current);
            if (!current()) return;
            if (incoming?.source !== state.site || !incoming.supported) throw Error("Неверный адаптер страницы");
            acceptContext(incoming, qualityRevision);
            state.phase = "supported";
            scheduleContext();
        } catch {
            if (current()) state.phase = "error";
        }
    }

    async function selectFormat(formatId) {
        const revision = ++qualityRevision;
        state.pendingQuality = formatId;
        state.notice = null;
        try {
            const result = await api.tabs.sendMessage(state.tabId, { action: config.value.quality.action, formatId });
            if (!result?.success) throw Error();
            if (revision === qualityRevision) state.context.selectedFormatId = result.formatId || formatId;
        } catch {
            if (revision === qualityRevision) state.notice = { message: "Не удалось изменить качество.", tone: "error" };
        } finally {
            if (revision === qualityRevision) {
                state.pendingQuality = "";
                qualityRevision++;
            }
        }
    }

    async function savePreference(preference, quality) {
        const { page, tabId } = state;
        const active = preference.key === config.value.preference?.key && state.context;
        const revision = active ? ++qualityRevision : null;
        if (active) state.pendingQuality = "";
        await api.storage.local.set({ [preference.key]: quality });
        if (!active || page !== state.page || revision !== qualityRevision) return;
        try {
            const result = await api.tabs.sendMessage(tabId, { action: preference.action, quality });
            if (result?.success && result.formatId && page === state.page && revision === qualityRevision) {
                state.context.selectedFormatId = result.formatId;
                qualityRevision++;
            }
        } catch {
            // Saved defaults still apply when the next page is opened.
        }
    }

    function onUpdate(tabId, changes) {
        if (tabId === state.tabId && (changes.url && changes.url !== state.tabUrl ||
            changes.status === "complete" && state.phase === "error")) refresh();
    }
    function start() {
        api.tabs.onActivated?.addListener(refresh);
        api.tabs.onUpdated?.addListener(onUpdate);
        transfers.start();
        return refresh();
    }
    function stop() {
        if (stopped) return;
        stopped = true;
        resetPage();
        clearTimeout(state.contextTimer);
        transfers.stop();
        api.tabs.onActivated?.removeListener(refresh);
        api.tabs.onUpdated?.removeListener(onUpdate);
    }

    return {
        state, site, config, choices, selected, transfers,
        start, stop, refresh, pollContext, pollJob: transfers.pollJob, selectFormat, savePreference,
        download: kind => transfers.download(kind, selected.value),
    };
}
