<script setup>
import { onMounted, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import AppIcon from "../../components/AppIcon.vue";
import LyricLine from "./LyricLine.vue";
import VocalLanguage from "./VocalLanguage.vue";

const props = defineProps({
    lyrics: Object,
    trackId: { type: String, required: true },
    active: { type: Number, required: true },
    jump: Boolean,
    status: String,
    seek: Function,
    language: String,
    detected: String,
    reading: Boolean,
    embedded: Boolean,
});
const emit = defineEmits(["close", "toggleReading", "language"]);
const scroller = useTemplateRef("scroller");
const manual = ref(false);
const error = ref("");
let timer, observer;

function center(immediate) {
    const view = scroller.value;
    const row = view?.querySelector(props.active < 0 ? ".appYa-lyric-dots" : "[aria-current=true]");
    if (manual.value || !view) return;
    if (!row) {
        if (immediate && view.scrollTop) view.scrollTo({ top: 0, behavior: "instant" });
        return;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const top = row.offsetTop + row.offsetHeight / 2 - view.clientHeight * .48;
    view.scrollTo({ top: Math.max(0, top), behavior: immediate || reduce ? "instant" : "smooth" });
}

function resume() {
    clearTimeout(timer);
    manual.value = false;
    center(false);
}

function explore() {
    if (!props.lyrics?.lines?.length) return;
    manual.value = true;
    clearTimeout(timer);
    timer = setTimeout(resume, 4000);
}

async function go(index) {
    const line = props.lyrics?.lines[index];
    if (!line || !props.seek) return;
    const id = props.trackId;
    let ok = false;
    try { ok = await props.seek(id, line.fromSec + .01); } catch { /* Show a local failure below. */ }
    if (props.trackId !== id) return;
    error.value = ok ? "" : "Не удалось перемотать трек";
    if (ok) resume();
}

watch(() => [props.active, props.trackId, props.lyrics, props.reading], ([index, id], [previous, oldId]) => {
    if (id !== oldId) {
        clearTimeout(timer);
        manual.value = false;
        error.value = "";
    }
    center(props.jump || id !== oldId || Math.abs(previous - index) > 1);
}, { flush: "post" });

onMounted(() => {
    center(true);
    observer = new ResizeObserver(() => center(true));
    observer.observe(scroller.value);
});
onBeforeUnmount(() => {
    observer?.disconnect();
    clearTimeout(timer);
});
</script>

<template>
    <section class="appYa-full-lyrics" aria-label="Текст песни" @click.stop>
        <div ref="scroller" class="appYa-song-scroll" tabindex="0" role="region" aria-label="Строки песни"
             @wheel.passive="explore" @touchmove.passive="explore"
             @keydown.up="explore" @keydown.down="explore" @keydown.page-up="explore" @keydown.page-down="explore">
            <template v-if="lyrics?.lines.length">
                <div v-if="lyrics.untimed || lyrics.lines[0].fromSec > 0" class="appYa-lyric-dots"
                     :aria-current="!lyrics.untimed && active < 0" :aria-label="lyrics.untimed ? 'Ожидание первой метки' : 'Вступление'">
                    <i v-for="i in 4" :key="i"></i>
                </div>
                <button v-for="(line, index) in lyrics.lines" :key="index" class="appYa-lyric-line"
                        type="button" :aria-current="index === active" :tabindex="index === Math.max(0, active) ? 0 : -1"
                        :disabled="!seek || lyrics.untimed" dir="auto" @click="go(index)">
                    <LyricLine :line="line" :reading="reading" />
                </button>
            </template>
            <p v-else class="appYa-song-status" role="status">{{ status }}</p>
        </div>
        <footer v-if="!embedded || manual || error">
            <span v-if="!embedded || error">{{ error || (lyrics && (status || lyrics.provider || "Яндекс Музыка")) }}</span>
            <VocalLanguage v-if="!embedded && language && !manual" :selected="language" :detected="detected" @change="emit('language', $event)" />
            <slot v-if="!embedded && !manual" />
            <button v-if="!embedded && lyrics?.hasReadings && !manual" type="button" class="appYa-toggle-reading"
                    :aria-pressed="reading" @click="emit('toggleReading')">Произношение</button>
            <button v-if="manual" type="button" @click="resume">К текущей строке</button>
            <button v-if="!embedded" type="button" aria-label="Скрыть текст" title="Скрыть текст" @click="emit('close')">
                <AppIcon name="close" :size="19" />
            </button>
        </footer>
    </section>
</template>
