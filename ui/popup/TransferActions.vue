<script setup>
import { computed } from "vue";
import AppButton from "../components/AppButton.vue";
import AppProgress from "../components/AppProgress.vue";
import { downloadActions, jobDisplay } from "./presentation.js";

const { popup } = defineProps({ popup: { type: Object, required: true } });
const { state, transfers } = popup;
const jobs = globalThis.appYaCore.jobState;
const actions = computed(() => downloadActions(state.context));
const status = computed(() => jobDisplay(state.context, jobs));
const info = computed(() => {
    if (state.pending) return { tone: "loading", message: state.site === "yandex" ? "Подготовка скачивания…" : "Скачивание…" };
    return state.notice || status.value;
});
</script>

<template>
    <div v-if="actions.length" class="transfer-panel">
        <div class="actions">
            <AppButton v-for="(action, index) in actions" :key="action.kind" :icon="action.icon"
                       :variant="index ? 'neutral' : 'accent'" :data-label="action.label"
                       :busy="state.pending === action.kind" :disabled="status.active || !!state.pending"
                       @click="popup.download(action.kind)">
                {{ action.label }}
            </AppButton>
        </div>
        <div v-if="info.message" class="action-feedback">
            <p role="status" class="status" :data-kind="info.tone">{{ info.message }}</p>
            <AppButton v-if="status.cancellable" variant="plain" :busy="transfers.isCancelling(state.context.job)"
                       @click="transfers.cancel(state.context.job)">Отменить</AppButton>
            <AppButton v-else-if="status.retryable" variant="plain" data-label="Повторить" :disabled="!!state.pending"
                       @click="popup.download(status.kind || 'media')">Повторить</AppButton>
        </div>
        <AppProgress :hidden="!status.visible" :data-visible="!!status.visible" :value="status.percent" />
    </div>
    <p v-else-if="state.context.entity && state.site === 'youtube'" class="au-hint">
        Для этого видео пока нет доступного формата скачивания.
    </p>
</template>
