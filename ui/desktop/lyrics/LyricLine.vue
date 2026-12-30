<script setup>
import { inject, onBeforeUnmount, ref, watch } from "vue";

const props = defineProps({
    line: { type: Object, required: true },
    reading: Boolean,
    current: Boolean,
});
const now = inject("appYaLyricsNow", null);
const karaoke = ref(null);
let frame;
function paint() {
    if (!karaoke.value || !props.current) return;
    const time = now();
    for (const [i, word] of props.line.words.entries()) {
        const el = karaoke.value.children[i];
        const percent = Math.max(0, Math.min(100, Math.round(100 * (time - word.fromSec) / (word.toSec - word.fromSec)))) + "%";
        if (el.style.getPropertyValue("--sung") !== percent) el.style.setProperty("--sung", percent);
    }
    frame = requestAnimationFrame(paint);
}
watch(karaoke, () => {
    cancelAnimationFrame(frame);
    if (karaoke.value) paint();
}, { flush: "post" });
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
    <template v-if="line.reading && reading">
        <span lang="hy" dir="auto">{{ line.text }}</span>
        <span class="appYa-reading" lang="ru" dir="auto">{{ line.reading }}</span>
    </template>
    <span v-else-if="current && now && line.words?.length" ref="karaoke" class="appYa-karaoke" dir="auto">
        <template v-for="(word, i) in line.words" :key="i">{{ i ? " " : "" }}<span>{{ word.text }}</span></template>
    </span>
    <template v-else>{{ line.text }}</template>
</template>
