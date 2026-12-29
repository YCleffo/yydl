<script setup>
import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import AppButton from "../../components/AppButton.vue";
import AppIcon from "../../components/AppIcon.vue";
import AppProgress from "../../components/AppProgress.vue";

const { host, active } = defineProps({ host: { type: Object, required: true }, active: Boolean });
const ordered = shallowRef([]);
const busy = ref(new Map());
const phases = { preparing: "Подготовка", queued: "В очереди", saving: "Сохранение", transferring: "Скачивание" };

function status(job) {
    const progress = job.total > 1 ? (job.completed + job.failed) + " из " + job.total :
        Number.isFinite(job.percent) ? job.percent + "%" : "";
    const text = job.status === "active" ? [phases[job.phase], progress].filter(Boolean).join(" · ") :
        globalThis.appYaCore.jobState.describeBatchResult(job);
    const error = job.failed && (globalThis.appYaYandexDownload.errorMessages[job.errorCode] || job.errorCode);
    return [text, job.warning, error].filter(Boolean).join(" · ");
}

function refresh() {
    if (!active) return;
    ordered.value = [...host.jobs.values()].sort((a, b) =>
        Number(Boolean(a.finishedOrder)) - Number(Boolean(b.finishedOrder)) ||
        b.finishedOrder - a.finishedOrder || b.generation - a.generation);
}

async function act(job, action) {
    const id = job.jobId;
    if (busy.value.has(id)) return;
    busy.value.set(id, action);
    try {
        if (action === "folder" && !await host.bridge.openDownloadFolder(id)) throw Error();
        if (action === "cancel") await host.bridge.cancelDownload(id);
        if (action === "retry") await host.bridge.retryDownload(id);
    } catch {
        host.notify(action === "folder" ? "Папка недоступна" : "Не удалось изменить задание", true);
    } finally {
        busy.value.delete(id);
    }
}

watch(() => active, current => {
    if (current) {
        refresh();
        host.restoreDownloads();
    }
}, { immediate: true });
onBeforeUnmount(host.observeJobs(refresh));
</script>

<template>
    <div id="appya-downloads" :hidden="!active">
        <div v-if="!ordered.length" class="appYa-empty">
            <AppIcon name="download" :size="38" />
            <h2>Пока нет загрузок</h2>
            <p class="au-hint">Здесь появятся текущие и недавние загрузки.</p>
        </div>
        <article v-for="job in ordered" :key="job.jobId" class="appYa-section" :data-job="job.jobId">
            <strong>{{ job.title || job.savedFile?.name || "Загрузка" }}</strong>
            <p class="au-hint" :class="{ 'au-alert': job.failed }">{{ status(job) }}</p>
            <AppProgress v-if="job.status === 'active'" :value="job.percent" />
            <div v-if="job.folder || job.status === 'active' || job.retryable" class="appYa-job-actions">
                <AppButton v-if="job.folder" data-action="folder" icon="folder" :title="job.folder"
                           :disabled="busy.has(job.jobId)" :busy="busy.get(job.jobId) === 'folder'"
                           @click="act(job, 'folder')">Открыть папку</AppButton>
                <AppButton v-if="job.status === 'active'" data-action="cancel" variant="danger"
                           :disabled="busy.has(job.jobId)" :busy="busy.get(job.jobId) === 'cancel'"
                           @click="act(job, 'cancel')">Отменить</AppButton>
                <AppButton v-if="job.retryable" data-action="retry" icon="reset" variant="accent"
                           :disabled="busy.has(job.jobId)" :busy="busy.get(job.jobId) === 'retry'"
                           @click="act(job, 'retry')">
                    {{ job.total === 1 ? "Повторить" : "Повторить неудачные (" + job.failed + ")" }}
                </AppButton>
            </div>
        </article>
    </div>
</template>
