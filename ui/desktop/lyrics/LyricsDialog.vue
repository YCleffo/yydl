<script setup>
import { computed, nextTick, onMounted, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import AppIcon from "../../components/AppIcon.vue";
import { formatTime as time } from "./formatTime.js";
import "./dialog.css";

const props = defineProps({
    track: { type: Object, required: true },
    cover: Object,
    source: String,
    seek: Function,
    fullscreen: Function,
    choose: Function,
    choosing: Boolean,
});
const emit = defineEmits(["close"]);
const dialog = useTemplateRef("dialog");
const heading = useTemplateRef("heading");
const art = useTemplateRef("art");
const words = useTemplateRef("words");
const closing = ref(false);
let motion = [];
let origin;
const drag = ref(null);
const error = ref("");
const dom = globalThis.appYaYandexDom;
const selectors = {
    download: 'button:is([data-appya-download="player"],[data-appya-download="vibe-player"],[data-appya-download="fullscreen-player"])',
    playlist: 'button:is([data-test-id="PLAYERBAR_DESKTOP_PLAY_QUEUE_BUTTON"],[data-test-id="FULLSCREEN_PLAYER_QUEUE_BUTTON"])',
    like: 'button:is([data-test-id="LIKE_BUTTON"],[aria-label="Нравится"],[aria-label="Убрать из любимого"])',
    more: 'button:is([data-test-id="TRACK_CONTEXT_MENU_BUTTON"],[data-test-id="VIBE_CONTEXT_MENU_BUTTON"])',
    shuffle: 'button[data-test-id="SHUFFLE_BUTTON"]',
    repeat: 'button[data-test-id^="REPEAT_BUTTON"]',
};
const names = {
    previous: "Предыдущая песня", next: "Следующая песня", pause: "Пауза", play: "Воспроизвести",
    download: "Скачать текущий трек", playlist: "Очередь воспроизведения", like: "Нравится", more: "Ещё",
    shuffle: "Перемешать", repeat: "Повтор", folder: "Выбрать аудиофайл для анализа",
};
const playback = ["shuffle", "previous", "toggle", "next", "repeat"];
const shortcuts = ["download", "playlist", "more", "folder", "like"];
const state = ref({});
const available = computed(() => shortcuts.filter(key => key === "folder" ? props.choose : state.value[key]));
const actions = computed(() => playback.filter(key => !selectors[key] || state.value[key]));
const position = computed(() => drag.value ?? Math.max(0, Math.min(props.track.duration, props.track.position || 0)));
const icon = action => action === "toggle" ? (props.track.playing ? "pause" : "play") : action;
const poster = ref("");
function controlsForTrack() {
    const controls = dom?.findControls(document);
    if (!controls) return {};
    // Stay inside the live transport. Track rows can have identical test IDs.
    const buttons = { ...controls };
    for (const [key, selector] of Object.entries(selectors)) buttons[key] = controls.bar.querySelector(selector);
    return buttons;
}

function refresh() {
    const controls = controlsForTrack();
    const next = {};
    for (const key of [...playback, ...shortcuts]) {
        const button = controls[key];
        if (!button && !(key === "playlist" && props.fullscreen?.()?.showPlayQueue)) continue;
        const busy = button?.getAttribute("aria-busy") === "true";
        const repeat = key === "repeat" ? button.dataset.testId : "";
        const pressed = key === "repeat" ? repeat !== "REPEAT_BUTTON_NO_REPEAT" :
            key === "like" ? props.track.liked : key === "shuffle" ? button.getAttribute("aria-pressed") === "true" : undefined;
        next[key] = {
            disabled: !!button && (!dom.enabled(button) || busy), pressed, busy,
            one: repeat === "REPEAT_BUTTON_REPEAT_ONE",
            label: key === "toggle" ? names[icon(key)] : key === "like" && pressed ? "Убрать из любимого" :
                button?.getAttribute("aria-label") || names[key],
            phase: key === "download" ? button.dataset.phase : undefined,
        };
    }
    if ([...playback, ...shortcuts].some(key => {
        const prev = state.value[key], item = next[key];
        return item && prev ? Object.keys(item).some(field => item[field] !== prev[field]) : item !== prev;
    })) state.value = next;
}

watch(() => props.track.id, () => { drag.value = null; error.value = ""; poster.value = ""; });
watch(() => [props.track, props.cover], () => {
    // Reuse the cover that the client has already loaded. No separate metadata lookup.
    const image = props.cover?.querySelector("img") ||
        document.querySelector('[class*="PlayerBarDesktop"] [class*="AlbumCover"] img');
    poster.value = image?.currentSrc || image?.src || "";
    refresh();
}, { immediate: true });

async function activate(action) {
    if (action === "folder") return props.choose?.();
    const id = String(props.track.id);
    if (action === "playlist" || action === "more") {
        // Yandex popovers cannot open above a native modal dialog.
        await dismiss();
        await nextTick();
        if (dialog.value?.open) return;
    }
    if (String(props.track.id) !== id || String(dom?.playingTrackId?.(document) || id) !== id) return;
    const button = controlsForTrack()[action];
    if (!button && action === "playlist") return props.fullscreen?.()?.showPlayQueue?.();
    if (!dom?.enabled(button) || button.getAttribute("aria-busy") === "true") return;
    button.click();
    if (dialog.value?.open) refresh();
}
async function setTime(event) {
    const id = props.track.id;
    let ok = false;
    try { ok = await props.seek(id, event.target.valueAsNumber); } catch { /* Handled in the dialog. */ }
    if (id !== props.track.id) return;
    drag.value = null;
    error.value = ok ? "" : "Не удалось перемотать трек";
}
function animate(leaving) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return [];
    // Reverse a click during the transition without jumping to either end.
    if (motion.some(item => item.playState === "running")) {
        for (const item of motion) item.reverse();
        return motion;
    }
    const from = props.cover?.isConnected && props.cover.getBoundingClientRect();
    const artwork = art.value.getClientRects().length ? art.value : art.value.firstElementChild;
    const to = artwork.getBoundingClientRect();
    const linked = from?.width > 0 && from.height > 0 && to.width && to.height &&
        from.right > 0 && from.bottom > 0 && from.left < innerWidth && from.top < innerHeight;
    if (linked && origin !== props.cover) {
        origin?.removeAttribute("data-appya-lyrics-origin");
        origin = props.cover;
        origin.setAttribute("data-appya-lyrics-origin", "");
    }
    const column = words.value.getBoundingClientRect();
    const split = column.left > to.left + to.width / 2;
    const artCenter = to.left + to.width / 2;
    const x = linked ? from.left + from.width / 2 - artCenter : split ? innerWidth / 2 - artCenter : 0;
    const textOffset = innerWidth / 2 - (column.left + column.width / 2);
    const y = linked ? from.top + from.height / 2 - to.top - to.height / 2 : 32;
    const scale = linked ? Math.min(from.width / to.width, from.height / to.height) : .96;
    const options = {
        duration: leaving ? 310 : 390,
        easing: "cubic-bezier(.38,0,.26,1)",
        direction: leaving ? "reverse" : "normal",
        fill: leaving ? "both" : "none",
    };
    const enter = (element, first, last) => element.animate([first, last], options);
    const fade = Array.from(dialog.value.querySelectorAll(
        ":scope > header, .appYa-song-tools, .appYa-song-title, .appYa-song-position, .appYa-song-playback"
    ), node => node.animate([
        { opacity: 0, transform: "translateY(22px)" },
        { opacity: 0, transform: "translateY(17px)", offset: .4 },
        { opacity: 1, transform: "none" },
    ], options));
    motion = [
        dialog.value.querySelector(".appYa-song-scene").animate([
            { opacity: 0 }, { opacity: 1, offset: .55 }, { opacity: 1 },
        ], options),
        enter(artwork, { transform: `translate(${x}px,${y}px) scale(${scale})`, opacity: linked ? 1 : 0 },
            { transform: "none", opacity: 1 }),
        // Move the entire column, keeping scrollTop and word timing independent
        // of the transition. Stacked layouts already occupy the horizontal centre.
        enter(words.value, { transform: split ? `translateX(${textOffset}px)` : "translateY(-24px)", opacity: 0 },
            { transform: "none", opacity: 1 }),
        ...fade,
    ];
    return motion;
}

async function dismiss() {
    if (closing.value) return;
    closing.value = true;
    // Keep the dialog in the top layer (and its focus trap active) until
    // the cover has returned to its original location.
    await Promise.allSettled(animate(true).map(item => item.finished));
    if (closing.value && dialog.value?.open) emit("close");
}

defineExpose({
    dismiss,
    reopen() {
        if (!closing.value) return;
        closing.value = false;
        animate(false);
    },
});
onMounted(() => {
    dialog.value.showModal();
    heading.value.focus({ preventScroll: true });
    animate(false);
});
onBeforeUnmount(() => {
    origin?.removeAttribute("data-appya-lyrics-origin");
    for (const item of motion) item.cancel();
    dialog.value?.close();
});
</script>

<template>
    <dialog id="appYa-lyrics-dialog" ref="dialog" class="appYa-lyrics-dialog" aria-labelledby="appYa-lyrics-heading"
            @cancel.prevent="dismiss" :data-closing="closing || undefined" @keydown.stop>
        <div class="appYa-song-scene" aria-hidden="true">
            <img v-if="poster" :src="poster" alt="" referrerpolicy="no-referrer">
        </div>
        <header>
            <AppIcon name="recognition" :size="23" />
            <strong id="appYa-lyrics-heading" ref="heading" tabindex="-1" autofocus>Текст песни</strong>
            <span v-if="source" role="status">{{ source }}</span>
            <button type="button" aria-label="Свернуть текст песни" title="Свернуть (Esc)" @click="dismiss">
                <AppIcon name="down" :size="26" />
            </button>
        </header>
        <div class="appYa-song-layout">
            <section class="appYa-song-player" aria-label="Сейчас играет">
                <div ref="art" class="appYa-song-art">
                    <img v-if="poster" :src="poster" alt="" referrerpolicy="no-referrer">
                    <AppIcon v-else name="note" :size="38" />
                    <div v-if="available.length" class="appYa-song-shortcuts">
                        <button v-for="key in available" :key="key" type="button" :data-control="key"
                                :aria-label="state[key]?.label || names[key]" :title="state[key]?.label || names[key]"
                                :aria-pressed="state[key]?.pressed" :aria-busy="state[key]?.busy"
                                :disabled="key === 'folder' ? choosing : state[key]?.disabled" @click="activate(key)">
                            <AppIcon :name="state[key]?.phase === 'success' ? 'check' : state[key]?.phase === 'error' ? 'alert' : key" :size="22" />
                        </button>
                    </div>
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
                <div v-if="state.toggle" class="appYa-song-playback">
                    <button v-for="action in actions" :key="action" type="button" :data-control="action"
                            :aria-label="state[action]?.label || names[icon(action)]" :title="state[action]?.label || names[icon(action)]"
                            :aria-pressed="state[action]?.pressed" :disabled="!state[action] || state[action].disabled" @click="activate(action)">
                        <AppIcon :name="icon(action)" :size="action === 'toggle' ? 23 : 21" />
                        <small v-if="state[action]?.one">1</small>
                    </button>
                </div>
            </section>
            <div ref="words" class="appYa-song-words"><slot /></div>
        </div>
        <div v-if="$slots.tools" class="appYa-song-tools">
            <slot name="tools" />
        </div>
    </dialog>
</template>
