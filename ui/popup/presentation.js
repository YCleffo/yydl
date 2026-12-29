export function activeItem({ entity, activeItemId }) {
    return entity?.items?.find(item => item.id === activeItemId) || entity?.items?.[0];
}

export function formatChoices(context, config, planner) {
    const { quality } = config;
    const entity = context?.entity;
    if (!quality || !context) return null;
    const first = quality.item === "first-video";
    const item = first
        ? entity?.items?.[0] && { ...entity.items[0], kind: "video", metadata: entity.metadata }
        : entity?.items?.find(entry => entry.id === context.activeItemId) ||
            entity?.items?.find(entry => entry.kind === "video");
    if (!first && item?.kind !== "video") return null;
    const formats = item ? planner.list(item, {
        includeAdaptive: quality.includeAdaptive, preserveVariants: context.source === "youtube",
    }) : [];
    const options = formats.map(format => {
        const disabled = format.capability?.canDownload === false;
        return {
            value: String(format.id), disabled,
            label: planner.label(format) + (disabled ? " · недоступно" : ""),
            title: disabled ? format.capability.reason : undefined,
        };
    });
    const resolving = context.resolver?.state === "resolving";
    const message = resolving ? quality.resolvingMessage : context.resolver?.error || quality.emptyMessage;
    return { options, message, title: quality.title, showSize: first };
}

export function surfaceLabel(entity, config) {
    const labels = config.surfaceLabels;
    if (!labels || !entity) return "";
    return labels[entity.surface] || (entity.items?.length > 1
        ? labels.multiple?.replace("{count}", entity.items.length) : labels.single);
}

export function downloadActions(context) {
    const { entity, capabilities: can = {} } = context;
    const actions = [];
    function add(kind, label, icon) {
        actions.push({ kind, label, icon });
    }
    if (can.downloadMedia) {
        const { kind } = activeItem(context) || {};
        const label = entity?.items?.length > 1 ? "Скачать текущий"
            : kind === "video" ? "Скачать видео" : kind === "audio" ? "Скачать аудио" : "Скачать фото";
        add(kind === "audio" ? "audio" : "media", label, "download");
        if (can.downloadAudio && kind === "video") add("audio", "Скачать аудиодорожку", "note");
    } else {
        if (can.downloadVideo) add("video", "Скачать видео", "download");
        if (can.downloadAudio || (can.downloadTrack && entity?.type === "audio"))
            add("audio", "Скачать аудио", can.downloadVideo ? "note" : "download");
        else if (can.downloadTrack) add("track", "Скачать трек", "download");
        if (can.downloadThumbnail || entity?.type === "audio" && (entity.thumbnail || entity.bestThumbnail))
            add("thumbnail", "Скачать обложку", "image");
    }
    if (can.downloadCollection) add("collection", "Скачать коллекцию", "queue");
    if (can.downloadAll) add("all", "Скачать всё", "queue");
    return actions;
}

export function jobDisplay(context, state) {
    const job = context?.job;
    if (!job) return {};
    const { active, retryable, success } = state.presentation(job);
    const yandex = context.source === "yandex";
    const downloading = job.state === "downloading" && job.phase !== "waiting_network";
    const preparing = yandex && downloading && !(job.bytesReceived > 0);
    const visible = yandex ? downloading && !preparing : ["downloading", "processing", "saving"].includes(job.state);
    const kind = job.kind || activeItem(context)?.kind || context.entity?.type;
    return {
        active, retryable, visible, kind, cancellable: Boolean(active && job.taskId),
        percent: visible && downloading ? job.percent : null,
        tone: success ? "success" : retryable ? "error" : "loading",
        message: preparing ? "Готовим скачивание…" : state.describe({ ...job, kind }),
    };
}
