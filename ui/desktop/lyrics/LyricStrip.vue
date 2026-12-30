<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { formatTime } from "./formatTime.js";
import LyricLine from "./LyricLine.vue";

const props = defineProps({
    lyrics: Object,
    trackId: { type: String, required: true },
    active: { type: Number, required: true },
    intro: String,
    jump: Boolean,
    mini: Boolean,
    expanded: Boolean,
    reading: Boolean,
    seek: Function,
    status: String,
});
const emit = defineEmits(["expand"]);
const busy = computed(() => !!props.status && !/^(?:Текст не найден|Инструментальная композиция|Текст не проверен)/.test(props.status));
const strip = useTemplateRef("strip");
const manual = ref(false);
const error = ref("");
let observer, motion, request = 0;

function centeredTop(view, row) {
    return row ? Math.max(0, row.offsetTop + (row.offsetHeight - view.clientHeight) / 2) : 0;
}

function stopMotion() {
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion = null;
}

function center(immediate) {
    const view = strip.value;
    if (manual.value || !view?.clientHeight || (props.mini && !props.expanded)) return;
    const row = view.querySelector(props.active < 0 && !props.mini ? "[data-row='0']" : "[aria-current=true]");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const top = Math.min(centeredTop(view, row), Math.max(0, view.scrollHeight - view.clientHeight));
    if (!immediate && motion?.top === top) return;
    stopMotion();
    const from = view.scrollTop;
    if (immediate || reduce || Math.abs(top - from) < 1) {
        view.scrollTop = top;
        return;
    }
    // A new timing object can arrive every few frames. Keep the animation
    // alive for the same destination, or retarget from the current pixel.
    const duration = props.mini ? 300 : 380;
    const start = performance.now();
    const run = motion = { top };
    function step(now) {
        if (motion !== run) return;
        const t = Math.min(1, Math.max(0, (now - start) / duration));
        const progress = props.mini ? t * t * (3 - 2 * t) : 1 - (1 - t) ** 3;
        view.scrollTop = from + (top - from) * progress;
        if (t < 1) run.frame = requestAnimationFrame(step);
        else motion = null;
    }
    run.frame = requestAnimationFrame(step);
}

function resume() {
    manual.value = false;
    nextTick(() => center(false));
}

function explore() {
    if (!props.lyrics?.lines.length || manual.value) return;
    if (props.mini && !props.expanded) {
        emit("expand");
        nextTick(() => {
            center(true);
            manual.value = true;
        });
        return;
    }
    stopMotion();
    manual.value = true;
}

function navigate(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || !props.lyrics?.lines.length) return;
    if (["PageUp", "PageDown"].includes(event.key)) {
        event.stopPropagation();
        explore();
        return;
    }
    const last = props.lyrics.lines.length - 1;
    const index = Number(event.target.dataset.row ?? Math.max(0, props.active));
    const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: last }[event.key];
    if (!Number.isInteger(to)) return;
    event.preventDefault();
    event.stopPropagation();
    explore();
    nextTick(() => {
        const row = strip.value?.querySelector('[data-row="' + Math.max(0, Math.min(to, last)) + '"]');
        if (!row) return;
        row.focus({ preventScroll: true });
        const view = strip.value;
        view.scrollTop = centeredTop(view, row);
    });
}

function title(line) {
    if (!props.seek || !Number.isFinite(line.fromSec)) return;
    const approx = props.lyrics.estimated && !line.anchored;
    return (approx ? "Перейти примерно к " : "Перейти к ") + formatTime(line.fromSec);
}

async function go(index) {
    const line = props.lyrics?.lines[index];
    if (!Number.isFinite(line?.fromSec) || !props.seek) return;
    const seq = ++request;
    const id = props.trackId;
    let ok = false;
    try { ok = await props.seek(id, line.fromSec + .01, index); } catch { /* Keep the selection on failure. */ }
    if (seq !== request || props.trackId !== id) return;
    error.value = ok ? "" : "Не удалось перемотать трек";
    if (ok) resume();
}

watch(() => [props.active, props.trackId, props.expanded, props.lyrics, props.reading],
    ([active, id, open, lyrics], [oldActive, oldId, wasOpen, oldLyrics]) => {
        if (id !== oldId || open !== wasOpen) {
            request++;
            manual.value = false;
            error.value = "";
        }
        // Earlier rows may arrive or reflow while the same phrase is sung.
        // Compensate before paint instead of sliding past that phrase twice.
        const sameCue = !motion && active >= 0 && lyrics?.lines[active]?.fromSec === oldLyrics?.lines[oldActive]?.fromSec;
        center(props.jump || open !== wasOpen || id !== oldId || sameCue);
    }, { flush: "post" });

onMounted(() => {
    center(true);
    observer = new ResizeObserver(() => center(true));
    observer.observe(strip.value);
});
onBeforeUnmount(() => {
    request++;
    stopMotion();
    observer?.disconnect();
});
defineExpose({ manual, resume, error });
</script>

<template>
    <div ref="strip" :class="mini ? 'appYa-lyrics-lines' : 'appYa-song-scroll'" :data-manual="manual || undefined"
         role="region" aria-label="Строки песни" @wheel.stop.passive="explore" @touchmove.stop.passive="explore"
         @pointerdown.self="mini && explore($event)" @keydown="navigate">
        <template v-if="lyrics?.lines.length">
            <div v-if="!mini && !lyrics.untimed && lyrics.lines[0].fromSec > 0" class="appYa-lyric-dots"
                 :aria-current="active < 0 ? 'true' : null" aria-label="Вступление">
                <i v-for="i in 4" :key="i"></i>
            </div>
            <div v-if="mini && active < 0 && !lyrics.untimed" class="appYa-mini-intro" aria-current="true">{{ intro }}</div>
            <button v-for="(line, index) in lyrics.lines" :key="lyrics.generated ? line.fromSec : index"
                    :class="[mini ? 'appYa-mini-line' : 'appYa-lyric-line', { 'appYa-lyrics-preview': lyrics.untimed && !index }]"
                    :data-row="index" :title="title(line)" :aria-current="index === active ? 'true' : null"
                    :tabindex="index === Math.max(0, active) ? 0 : -1" :disabled="!seek || !Number.isFinite(line.fromSec)"
                    dir="auto" type="button" @click.stop="go(index)">
                <LyricLine :current="index === active" v-if="mini" :line="line" :reading="reading" />
                <span v-else class="appYa-line-words"><LyricLine :current="index === active" :line="line" :reading="reading" /></span>
            </button>
        </template>
        <div v-else class="appYa-song-empty" role="status">
            <span v-if="busy" class="appYa-lyrics-loader" aria-hidden="true"><i v-for="n in 4" :key="n"></i></span>
            <p class="appYa-song-status">{{ status }}</p>
        </div>
    </div>
    <slot :manual="manual" :resume="resume" :error="error" />
</template>
