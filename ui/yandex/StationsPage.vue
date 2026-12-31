<script setup>
import { nextTick, onMounted, onBeforeUnmount, ref, shallowRef, useTemplateRef } from "vue";
import AppIcon from "../components/AppIcon.vue";
import AppButton from "../components/AppButton.vue";
import { usePageNavigation } from "./usePageNavigation.js";

const { readStations, visitWave, initialPage } = defineProps({
    initialPage: Object,
    readStations: { type: Function, required: true },
    visitWave: { type: Function, required: true },
});
const emit = defineEmits(["close"]);
const initial = readStations();
const stations = shallowRef(initial.stations);
const openWave = shallowRef(initial.openWave);
const loading = ref(!stations.value.length);
const page = useTemplateRef("page");
const scroll = useTemplateRef("scroll");
let savedTop = initialPage?.scroll;
const palette = ["#f462ab", "#55d5de", "#fb646e", "#927afa", "#ff9943", "#62c2fb", "#f3bc58", "#5bd6a3"];
let timer, observer, watching, frame;

function stop() {
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
    frame = null;
    observer?.disconnect();
    watching = null;
}

function watchRoot(root) {
    if (!root || root === watching || !observer) return;
    observer.disconnect();
    watching = root;
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["src"] });
}

function restoreScroll() {
    if (savedTop == null) return;
    nextTick(() => {
        if (scroll.value) scroll.value.scrollTop = savedTop;
        savedTop = null;
    });
}

function update(refresh = false) {
    frame = null;
    const next = readStations(refresh);
    openWave.value = next.openWave;
    watchRoot(next.root);
    stations.value = next.stations;
    if (next.stations.length) {
        clearTimeout(timer);
        loading.value = false;
        restoreScroll();
    }
}

function schedule() {
    if (!frame) {
        if (window.requestAnimationFrame) frame = window.requestAnimationFrame(() => update());
        else update();
    }
}

function retry(refresh = false) {
    stop();
    loading.value = true;
    const until = Date.now() + 5000;
    function check() {
        update(refresh);
        refresh = false;
        if (stations.value.length) return;
        if (Date.now() >= until) loading.value = false;
        else timer = setTimeout(check, watching ? 500 : 100);
    }
    check();
}

const close = () => emit("close");
usePageNavigation(page, window.appYaDesktop, close, direction => {
    if (direction === -1) close();
    else window.history?.forward?.();
});

const selecting = ref(false);
let inactive = false;
async function play(station) {
    if (selecting.value || inactive) return;
    selecting.value = true;
    try {
        const result = station.activate(() => !inactive, visitWave);
        const selected = result?.then ? await result : result;
        if (inactive) return;
        if (selected !== false) return emit("close");
    } catch {
        // The native wheel can be replaced while centring a distant station.
    } finally {
        selecting.value = false;
    }
    if (!inactive) retry();
}

const vStationIcon = (el, binding) => {
    if (binding.value !== binding.oldValue && binding.value?.cloneNode) el.replaceChildren(binding.value.cloneNode(true));
};

function deactivate() {
    inactive = true;
    stop();
}
defineExpose({
    snapshot: () => ({ scroll: scroll.value.scrollTop }),
    sync() {
        if (watching && watching.isConnected === false) retry();
        else if (loading.value && !watching) schedule();
    },
});

onMounted(() => {
    if (typeof MutationObserver !== "undefined") observer = new MutationObserver(schedule);
    if (stations.value.length) {
        watchRoot(initial.root);
        restoreScroll();
    }
    else retry();
});
onBeforeUnmount(deactivate);
</script>

<template>
    <section ref="page" class="au appya-page appya-stations-page" tabindex="-1" aria-label="Рекомендации Моей волны">
        <div class="appya-page-wrap">
            <header class="appya-page-head">
                <h1>Рекомендации</h1>
            </header>
            <div ref="scroll" class="appya-stations-scroll">
                <div v-if="!stations.length" class="appya-stations-empty" role="status">
                    <AppIcon name="logo" :size="36" />
                    <span v-if="loading">Загрузка станций…</span>
                    <template v-else>
                        <span>Станции пока недоступны</span>
                        <AppButton icon="reset" @click="retry(true)">Повторить</AppButton>
                        <AppButton v-if="openWave" @click="openWave()">Открыть «Мою волну»</AppButton>
                    </template>
                </div>
                <div v-else class="appya-station-grid" :aria-busy="selecting">
                    <button v-for="station in stations" :key="station.key" class="yandex-radio-item" type="button"
                            :style="{ '--tint': palette[station.index % palette.length] }"
                            :title="station.title" :aria-label="station.title" :disabled="selecting" @click.stop="play(station)">
                        <span class="appya-station-art" :class="{ artist: station.artist }" aria-hidden="true">
                            <img v-if="station.image" :src="station.image" alt="" loading="lazy" decoding="async">
                            <span v-else-if="station.icon" v-station-icon="station.icon"></span>
                            <AppIcon v-else name="logo" :size="50" />
                        </span>
                        <span class="appya-station-play" aria-hidden="true"><AppIcon name="play" :size="17" /></span>
                        <span class="yandex-radio-item-title">{{ station.title }}</span>
                    </button>
                </div>
            </div>
        </div>
    </section>
</template>
