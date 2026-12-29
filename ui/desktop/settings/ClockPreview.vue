<script setup>
import { computed } from "vue";
const { values } = defineProps({ values: { type: Object, required: true }, weight: Number });
const now = new Date();
const time = computed(() => now.toLocaleTimeString("ru-RU", {
    hour: "2-digit", minute: "2-digit", second: values.seconds ? "2-digit" : undefined,
}));
const date = now.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
</script>

<template>
    <div class="appYa-clock-preview" :data-position="values.clockPosition" :data-background="values.background" aria-hidden="true">
        <div class="appYa-preview-face">
            <span v-if="values.source">Моя волна</span>
            <b v-if="values.time" :style="{ fontWeight: weight }">{{ time }}</b>
            <span v-if="values.date">{{ date }}</span>
        </div>
        <div v-if="values.queue" class="appYa-preview-list"><i></i><i></i><i></i></div>
    </div>
</template>
