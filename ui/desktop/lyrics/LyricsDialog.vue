<script setup>
import { computed, onMounted, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import AppIcon from "../../components/AppIcon.vue";
import "./dialog.css";

const props = defineProps({
    track: { type: Object, required: true },
    cover: Object,
    source: String,
    seek: Function,
});
const emit = defineEmits(["close"]);
const dialog = useTemplateRef("dialog");
const drag = ref(null);
const error = ref("");
const dom = globalThis.appYaYandexDom;
const actions = ["previous", "toggle", "next"];
const names = { previous: "Предыдущая песня", next: "Следующая песня", pause: "Пауза", play: "Воспроизвести" };
const time = value => Math.floor(value / 60) + ":" + String(Math.floor(value % 60)).padStart(2, "0");
const position = computed(() => drag.value ?? Math.max(0, Math.min(props.track.duration, props.track.position || 0)));
const icon = action => action === "toggle" ? (props.track.playing ? "pause" : "play") : action;
const poster = ref("");
const enabled = ref({});

watch(() => props.track.id, () => { drag.value = null; error.value = ""; poster.value = ""; });
watch(() => [props.track, props.cover], () => {
    // Reuse the cover that the client has already loaded. No separate metadata lookup.
    const image = props.cover?.querySelector("img") ||
        document.querySelector('[class*="PlayerBarDesktop"] [class*="AlbumCover"] img');
    poster.value = image?.currentSrc || image?.src || "";
    const controls = dom?.findControls(document);
    const next = Object.fromEntries(actions.map(key => [key, !!dom?.enabled(controls?.[key])]));
    if (actions.some(key => next[key] !== enabled.value[key])) enabled.value = next;
}, { immediate: true });

function activate(action) {
    const button = dom?.findControls(document)?.[action];
    if (dom?.enabled(button)) button.click();
}
async function setTime(event) {
    const id = props.track.id;
    let ok = false;
    try { ok = await props.seek(id, event.target.valueAsNumber); } catch { /* Handled in the dialog. */ }
    if (id !== props.track.id) return;
    drag.value = null;
    error.value = ok ? "" : "Не удалось перемотать трек";
}
function outside(event) {
    const { left, right, top, bottom } = dialog.value.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) emit("close");
}

onMounted(() => dialog.value.showModal());
onBeforeUnmount(() => dialog.value?.close());
</script>

<template>
    <dialog id="appYa-lyrics-dialog" ref="dialog" class="appYa-lyrics-dialog" aria-labelledby="appYa-lyrics-heading"
            @cancel.prevent="emit('close')" @click.self="outside" @keydown.stop>
        <header>
            <AppIcon name="recognition" :size="23" />
            <strong id="appYa-lyrics-heading">Текст песни</strong>
            <span v-if="source" role="status">{{ source }}</span>
            <button type="button" aria-label="Закрыть" title="Закрыть (Esc)" autofocus @click="emit('close')">
                <AppIcon name="close" :size="21" />
            </button>
        </header>
        <div class="appYa-song-layout">
            <section class="appYa-song-player" aria-label="Сейчас играет">
                <div class="appYa-song-art">
                    <img v-if="poster" :src="poster" alt="" referrerpolicy="no-referrer">
                    <AppIcon v-else name="note" :size="38" />
                </div>
                <div class="appYa-song-title">
                    <strong :title="track.title">{{ track.title }}</strong>
                    <span :title="track.artist">{{ track.artist }}</span>
                </div>
                <div v-if="track.duration > 0" class="appYa-song-position">
                    <input type="range" min="0" :max="track.duration" :value="position" step="0.1" :disabled="!seek"
                           :style="{ '--played': position / track.duration * 100 + '%' }" aria-label="Позиция в треке"
                           :aria-valuetext="time(position)" @input="drag = $event.target.valueAsNumber" @change="setTime"
                           @pointercancel="drag = null" @blur="drag = null">
                    <span>{{ time(position) }}</span><span v-if="error" role="alert">{{ error }}</span><span>{{ time(track.duration) }}</span>
                </div>
                <div v-if="enabled.toggle" class="appYa-song-playback">
                    <button v-for="action in actions" :key="action" type="button" :data-control="action"
                            :aria-label="names[icon(action)]" :title="names[icon(action)]"
                            :disabled="!enabled[action]" @click="activate(action)">
                        <AppIcon :name="icon(action)" :size="action === 'toggle' ? 23 : 21" />
                    </button>
                </div>
            </section>
            <slot />
        </div>
        <div v-if="$slots.tools" class="appYa-song-tools">
            <slot name="tools" />
        </div>
    </dialog>
</template>
