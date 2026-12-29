import { shallowReactive } from "vue";
import { activeItem } from "./presentation.js";

const key = job => JSON.stringify([job?.taskId, job?.generation, job?.kind]);

export function belongsToPage(job, context) {
    return Boolean(job && context?.entity &&
        (!job.source || job.source === context.source) &&
        (!job.entityId || job.entityId === context.entity.id) &&
        (!context.activeItemId || !job.itemId || job.itemId === context.activeItemId));
}

export function mergeCurrent(jobs, context, current, incoming) {
    if (!belongsToPage(incoming, context)) return current || null;
    if (!current || (current.replacedByTaskId && current.replacedByTaskId === incoming.taskId))
        return jobs.merge(null, incoming);
    if (!current.taskId || current.taskId !== incoming.taskId) {
        if (jobs.isActive(current) && (current.taskId || current.kind && incoming.kind && current.kind !== incoming.kind))
            return current;
        if (incoming.generation != null && current.generation != null && incoming.generation < current.generation)
            return current;
    }
    return jobs.merge(current, incoming);
}

export function createTransfers(api, jobs, state) {
    let port, reconnect, queueRequest, jobRequest, queueDirty;
    let stopped = false;
    const cancelling = shallowReactive(new Set());

    function applyJob(incoming) {
        const context = state.context;
        if (!context) return;
        context.job = mergeCurrent(jobs, context, context.job, incoming);
    }

    function pollJob() {
        clearTimeout(state.jobTimer);
        state.jobTimer = null;
        const { context, page } = state;
        if (stopped || !context?.entity?.id) return;
        const expected = key(context.job);
        if (jobRequest?.page === page && jobRequest.expected === expected) return jobRequest.promise;
        const request = { page, expected };
        jobRequest = request;
        const data = {
            source: context.source, entityId: context.entity.id, itemId: context.activeItemId,
            taskId: context.job?.replacedByTaskId || context.job?.taskId, kind: context.job?.kind,
        };
        request.promise = Promise.resolve().then(async () => {
            try {
                const response = await api.runtime.sendMessage({ action: "appya.media.job.get", data });
                if (!stopped && page === state.page && expected === key(state.context?.job) && response?.success)
                    applyJob(response.job);
            } catch {
                // A background worker restart is recoverable on the next poll.
            }
        }).finally(() => {
            if (jobRequest !== request) return;
            jobRequest = null;
            if (!stopped && page === state.page && !port)
                state.jobTimer = setTimeout(pollJob, jobs.isActive(state.context?.job) ? 500 : 1600);
        });
        return request.promise;
    }

    function scheduleQueue(delay) {
        clearTimeout(state.queueTimer);
        if (!stopped) state.queueTimer = setTimeout(pollQueue, delay);
    }

    function pollQueue() {
        clearTimeout(state.queueTimer);
        state.queueTimer = null;
        if (stopped) return;
        if (queueRequest) {
            queueDirty = true;
            return queueRequest;
        }
        queueRequest = Promise.resolve().then(async () => {
            try {
                const response = await api.runtime.sendMessage({ action: "appya.media.queue.get" });
                if (stopped || !response?.success || !Array.isArray(response.jobs)) return;
                const current = new Map(state.queue.map(job => [job.taskId, job]));
                state.queue = response.jobs.map(job => ({
                    ...jobs.merge(current.get(job.taskId), job), position: job.position,
                }));
            } catch {
                // Keep the last snapshot while reconnecting.
            }
        }).finally(() => {
            queueRequest = null;
            if (queueDirty) {
                queueDirty = false;
                scheduleQueue(150);
            } else if (!port) scheduleQueue(state.queue.length ? 700 : 1800);
        });
        return queueRequest;
    }

    function update(message) {
        if (message?.action !== "appya.media-popup-update") return;
        const job = message.job;
        if (state.tabId != null && job?.tabId === state.tabId && belongsToPage(job, state.context)) {
            applyJob(job);
            if (state.context.job?.replacedByTaskId) pollJob();
        }
        const index = job ? state.queue.findIndex(item => item.taskId === job.taskId) : -1;
        if (index >= 0 && jobs.isActive(job) && state.queue[index].generation === job.generation) {
            const queue = state.queue.slice();
            queue[index] = jobs.merge(queue[index], job);
            state.queue = queue;
        } else if (queueRequest) queueDirty = true;
        else if (!state.queueTimer) scheduleQueue(200);
    }

    function connect() {
        if (stopped || port || !api.runtime.connect) return;
        try {
            port = api.runtime.connect({ name: "appya.popup-updates" });
        } catch {
            reconnect = setTimeout(connect, 1500);
            return;
        }
        const current = port;
        clearTimeout(state.jobTimer);
        port.onMessage.addListener(message => { if (port === current) update(message); });
        port.onDisconnect.addListener(() => {
            if (port !== current) return;
            port = null;
            pollJob();
            pollQueue();
            reconnect = setTimeout(connect, 1500);
        });
    }

    async function cancel(job) {
        if (!job?.taskId || cancelling.has(key(job))) return;
        const { taskId, generation } = job;
        const page = state.page;
        const id = key(job);
        cancelling.add(id);
        try {
            const result = await api.runtime.sendMessage({ action: "appya.media.cancel", data: { taskId, generation } });
            if (!result?.success) throw Error();
            const current = state.context?.job;
            if (page === state.page && id === key(current) && jobs.isActive(current))
                state.context.job = { ...current, state: "cancelled", phase: "cancelled" };
        } catch {
            if (page === state.page) state.notice = { tone: "error", message: "Не удалось отменить загрузку." };
        } finally {
            cancelling.delete(id);
            pollQueue();
        }
    }

    async function download(kind, formatId) {
        const { page, context, tabId } = state;
        if (!context || state.pending || jobs.isActive(context.job)) return;
        state.pending = kind;
        state.notice = null;
        try {
            const result = await api.tabs.sendMessage(tabId, {
                action: "appya.download-current-media", kind, formatId: kind === "thumbnail" ? undefined : formatId || undefined,
            });
            if (!result?.success) throw Error(result?.error || "Не удалось начать скачивание");
            pollQueue();
            if (page !== state.page || stopped) return;
            if (!context.entity || ["thumbnail", "collection", "all"].includes(kind)) {
                state.notice = { tone: "success", message: Number.isSafeInteger(result.accepted)
                    ? jobs.describeBatch(result) : "Добавлено в очередь загрузок" };
                return;
            }
            const phase = result.pending ? "resolving" : "queued";
            const next = {
                taskId: result.taskId, generation: result.generation, state: phase, phase, percent: null,
                source: context.source, entityId: context.entity.id,
                kind: kind === "media" ? activeItem(context)?.kind || context.entity.type : kind,
            };
            const current = state.context.job;
            const same = next.taskId && current?.taskId === next.taskId &&
                (current.generation === next.generation || (next.generation == null && jobs.isActive(current)));
            if (!(current?.generation != null && next.generation != null && current.generation > next.generation))
                state.context.job = same ? jobs.merge(current, next) : next;
            pollJob();
        } catch (error) {
            if (page === state.page) state.notice = { tone: "error", message: error.message || "Ошибка скачивания" };
        } finally {
            if (page === state.page) state.pending = "";
        }
    }

    function stop() {
        stopped = true;
        clearTimeout(state.jobTimer);
        clearTimeout(state.queueTimer);
        clearTimeout(reconnect);
        const current = port;
        port = null;
        current?.disconnect?.();
    }

    return {
        start() { connect(); pollQueue(); },
        stop, pollJob, pollQueue, download, cancel, isCancelling: job => cancelling.has(key(job)),
    };
}
