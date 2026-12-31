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
    <span v-if="current && now && line.words?.length" ref="karaoke" class="appYa-karaoke" dir="auto">
        <template v-for="(word, i) in line.words" :key="i">{{ i ? " " : "" }}<span>{{ word.text }}</span></template>
    </span>
    <span v-else-if="line.reading && reading" :lang="/[Ա-Ֆա-և]/u.test(line.text) ? 'hy' : undefined" dir="auto">{{ line.text }}</span>
    <template v-else>{{ line.text }}</template>
    <span v-if="line.reading && reading" class="appYa-reading" lang="ru" dir="auto">{{ line.reading }}</span>
</template>
