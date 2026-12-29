<script setup>
import { onMounted, onBeforeUnmount, shallowRef, ref, useTemplateRef } from "vue";
import AppIcon from "../components/AppIcon.vue";

const { readStations } = defineProps({ readStations: { type: Function, required: true } });
const emit = defineEmits(["close"]);
const initial = readStations();
const stations = shallowRef(initial.stations);
const loading = ref(!stations.value.length);
const button = useTemplateRef("close");
let timer, observer, watching, attempts = 0;

function stop() {
    clearInterval(timer);
    timer = null;
    observer?.disconnect();
    watching = null;
}

function watchRoot(root) {
    if (!observer || root === watching) return;
    observer.disconnect();
    watching = root;
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["src"] });
}

function update() {
    const next = readStations();
    if (next.stations.length) {
        clearInterval(timer);
        timer = null;
        loading.value = false;
        watchRoot(next.root);
    }
    stations.value = next.stations;
}

function onKey(event) {
    if (event.key === "Escape") emit("close");
}

function play(station) {
    emit("close");
    station.activate();
}

// Keep the site's own station artwork without parsing markup or HTML strings.
const vStationIcon = (el, binding) => {
    if (binding.value === binding.oldValue) return;
    if (binding.value?.cloneNode) el.replaceChildren(binding.value.cloneNode(true));
};

onMounted(() => {
    button.value?.focus?.();
    window.addEventListener("keydown", onKey);
    if (typeof MutationObserver !== "undefined") observer = new MutationObserver(update);
    if (initial.root && stations.value.length) watchRoot(initial.root);
    else {
        // A route change may leave the wheel unmounted for several frames.
        timer = setInterval(() => {
            update();
            if (++attempts >= 50 && !stations.value.length) {
                loading.value = false;
                stop();
            }
        }, 100);
    }
});
onBeforeUnmount(() => {
    window.removeEventListener("keydown", onKey);
    stop();
});
</script>

<template>
    <div class="yandex-radio-modal-overlay" @click.self="$emit('close')">
        <section class="yandex-radio-modal-card" role="dialog" aria-modal="true" aria-label="Станции и настроение">
            <header class="yandex-radio-modal-header">
                <div class="yandex-radio-modal-title">Моя волна · Станции и настроение</div>
                <button ref="close" type="button" class="yandex-radio-modal-close" aria-label="Закрыть" @click="$emit('close')">
                    <AppIcon name="close" :size="21" />
                </button>
            </header>
            <div class="yandex-radio-modal-grid">
                <div v-if="!stations.length" class="yandex-radio-modal-empty" role="status">
                    <span v-if="loading" class="yyidl-download-spinner"></span>
                    {{ loading ? "Загрузка станций…" : "Станции не загрузились. Попробуйте открыть рекомендации снова." }}
                </div>
                <button v-for="station in stations" :key="station.key" class="yandex-radio-item" type="button" :title="station.title"
                        :aria-label="station.title" @click.stop="play(station)">
                    <div class="yandex-radio-item-cover">
                        <img v-if="station.image" :src="station.image" alt="" loading="lazy">
                        <span v-else-if="station.icon" v-station-icon="station.icon"></span>
                        <AppIcon v-else name="logo" :size="36" />
                    </div>
                    <div class="yandex-radio-item-title">{{ station.title }}</div>
                </button>
            </div>
        </section>
    </div>
</template>
