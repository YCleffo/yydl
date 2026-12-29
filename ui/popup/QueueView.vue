<script setup>
import AppButton from "../components/AppButton.vue";
import AppIcon from "../components/AppIcon.vue";

const { popup } = defineProps({ popup: { type: Object, required: true } });
const { state, transfers } = popup;
const jobs = globalThis.appYaCore.jobState;
</script>

<template>
    <section id="queueView" class="queue-view" :hidden="!state.queue.length || state.settings" aria-labelledby="queueTitle">
        <h2 id="queueTitle"><AppIcon name="queue" /> Очередь загрузок <span>{{ state.queue.length }}</span></h2>
        <article v-for="job in state.queue" :key="job.taskId" class="queue-item">
            <div>
                <p class="queue-item-title" :title="job.title">{{ jobs.kindLabel(job.kind) }} · {{ job.title || "Медиафайл" }}</p>
                <p class="queue-item-status">{{ jobs.describe(job) }}</p>
            </div>
            <AppButton variant="plain" icon="close" :busy="transfers.isCancelling(job)"
                       :aria-label="'Отменить загрузку ' + (job.title || jobs.kindLabel(job.kind))"
                       title="Отменить" @click="transfers.cancel(job)" />
        </article>
    </section>
</template>
