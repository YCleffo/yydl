<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef } from "vue";
import AppIcon from "../../components/AppIcon.vue";
import LyricsEditor from "./LyricsEditor.vue";
import LyricsActions from "./LyricsActions.vue";
import LyricsScreen from "./LyricsScreen.vue";
import LyricsDialog from "./LyricsDialog.vue";
import AnalysisProgress from "./AnalysisProgress.vue";
import { analysisProgress } from "./analysisProgress.js";
import LyricStrip from "./LyricStrip.vue";
import VocalLanguage from "./VocalLanguage.vue";
import { useNativeReadings } from "./useNativeReadings.js";
import { useFullscreen } from "./useFullscreen.js";
import { useLyricClock } from "./useLyricClock.js";

const { host } = defineProps({ host: { type: Object, required: true } });
const mode = ref("hidden");
const trackId = ref("");
const button = useTemplateRef("trigger");
const search = shallowRef(null);
const timing = shallowRef(null);
const retry = shallowRef(null);
const searching = ref(false);
const catalog = shallowRef(null);
const live = ref(false);
const unverified = ref(false);
const canStream = ref(false);
const message = ref("");
const progress = shallowRef({});
const refresh = shallowRef(null);
const language = ref("");
const detected = ref("");
const reading = ref(true);
const syncNative = useNativeReadings();
const wave = ref(false);
const cover = shallowRef(null);
const coverKey = ref(0);
const coverButton = useTemplateRef("coverButton");
const fullButton = useTemplateRef("fullButton");
const screen = useTemplateRef("screen");
const fullKey = ref(0);
const dialog = ref(false);
const editing = ref(false);
const playing = shallowRef(null);
const expanded = computed(() => ["full", "edit", "search"].includes(mode.value));
const action = computed(() => search.value ? "Поиск текста" : "Текст песни");
let timeout, restoreFull, latestTrack, origin;
const full = useFullscreen(document, host, () => select("hidden"), openDialog);
const { controls, content, visible, requested } = full;
const clock = useLyricClock(() => mode.value !== "hidden" || visible.value || dialog.value);
const { lyrics, active, jump, intro } = clock;
const nativeSync = computed(() => !!lyrics.value?.lines && !lyrics.value.provider);
const screenProps = computed(() => ({
    lyrics: lyrics.value, trackId: trackId.value, active: active.value, jump: jump.value,
    status: message.value, seek: host.seek, reading: reading.value, language: language.value, detected: detected.value,
}));
const textActions = computed(() => ({
    catalog: catalog.value, canStream: canStream.value, live: live.value, unverified: unverified.value,
}));
const editorProps = computed(() => ({
    lyrics: lyrics.value, timing: timing.value, active: active.value, refresh: refresh.value, now: clock.now,
}));
const hasTools = computed(() => language.value || lyrics.value?.hasReadings || catalog.value || timing.value ||
    progress.value.caption || retry.value || search.value?.openGenius || (search.value && !search.value.instrumental));

function openDialog() {
    if (!latestTrack) return;
    origin = wave.value ? coverButton.value : button.value;
    playing.value = latestTrack;
    dialog.value = true;
    editing.value = false;
    select("hidden");
}

function closeDialog() {
    dialog.value = editing.value = false;
    const target = origin?.isConnected ? origin : coverButton.value || button.value;
    nextTick(() => target?.focus({ preventScroll: true }));
    clock.tick();
}

function chooseLanguage(next) {
    const lookup = search.value || retry.value || catalog.value;
    lookup?.chooseLanguage?.(next);
    if (search.value && !requested.value) select("search");
}

// The client can remount its bar or insert a download button after our first render.
const miniControls = [
    '[class*="PlayerBarDesktopWithBackgroundProgressBar_meta__"]',
    '[class^="PlayerBarDesktop_meta__"]',
    '[class*=" PlayerBarDesktop_meta__"]',
].join(", ");
function attach() {
    const node = button.value;
    const parent = node.parentElement;
    if (wave.value) {
        if (parent) node.remove();
        return;
    }
    const target = node.isConnected && parent?.matches(miniControls) ? parent : document.querySelector(miniControls);
    if (!target || target.closest('[class*="VibePlayerBar_root__"], [class*="FullscreenPlayer"]') ||
        (nativeSync.value && target.querySelector('[class*="SyncLyricsButton_icon__"]'))) {
        if (parent) node.remove();
        return;
    }
    const download = target.querySelector(':scope > [data-appya-download="player"]');
    if (download) {
        if (download.nextElementSibling !== node) download.after(node);
    } else if (parent !== target) target.prepend(node);
}

function select(next) {
    clearTimeout(timeout);
    timeout = null;
    mode.value = requested.value || wave.value || dialog.value ? "hidden" : next;
    if (mode.value === "compact" || (mode.value === "search" && !catalog.value && !language.value && !search.value?.pending))
        timeout = setTimeout(() => select("hidden"), 3000);
    clock.tick(true);
}

function show() {
    const lookup = search.value;
    if (!lookup) return select(expanded.value ? "hidden" : "full");
    if (mode.value === "search" && (lookup.pending || language.value || catalog.value)) return select("hidden");
    if (!lookup.instrumental && !lookup.draft?.offline && !lookup.result) lookup.run();
    message.value = searchStatus(lookup);
    select("search");
}

function searchStatus(lookup) {
    if (lookup.instrumental) return "Инструментальная композиция";
    if (lookup.unverified && !lookup.liveOnly) return lookup.draft?.listening || lookup.draft?.offline?.started
        ? "Проверяю текст по вокалу…" : "Текст не проверен";
    if (lookup.draft?.offline?.started) return "Распознаю первые строки…";
    if (lookup.pending) return "Ищу текст…";
    if (lookup.draft?.selection === "auto" && !lookup.draft.detected) {
        if (!lookup.draft.listening) return "Язык не определён";
        if (lookup.draft.speech === false) return "Жду вокал…";
        return lookup.draft.checked >= 6 ? "Уточните язык вокала" : "Определяю язык…";
    }
    return lookup.draft?.listening ? "Распознаю слова…" : "Текст не найден";
}

async function genius() {
    const lookup = search.value;
    let opened = false;
    try { opened = await lookup.openGenius(); } catch { /* The external browser was not available. */ }
    if (lookup !== search.value || (mode.value !== "search" && !dialog.value)) return;
    if (opened) select("hidden");
    else message.value = "Не удалось открыть Genius";
}

function draw(track, value, alignment, update, audio, lookup, artwork, onWave, target) {
    latestTrack = track;
    if (dialog.value) playing.value = track;
    if (onWave && !wave.value) select("hidden");
    wave.value = onWave;
    if (artwork && cover.value === artwork && coverButton.value && !coverButton.value.isConnected) coverKey.value++;
    cover.value = artwork;
    full.sync(!dialog.value && Boolean(value?.provider || lookup));
    if (content.value && ((fullButton.value && !fullButton.value.isConnected) ||
        (screen.value && !screen.value.$el.isConnected))) fullKey.value++;
    const changed = trackId.value !== track.id;
    const fresh = value !== lyrics.value;
    if (changed || !alignment) editing.value = false;
    trackId.value = track.id;
    refresh.value = update;
    timing.value = alignment;
    catalog.value = lookup?.result && lookup.reject ? lookup : null;
    retry.value = value?.draft && !catalog.value ? lookup : null;
    canStream.value = !!lookup?.canStream;
    live.value = !!lookup?.liveOnly;
    unverified.value = !!lookup?.unverified;
    language.value = (!value || value.draft || value.estimated) && lookup?.chooseLanguage && lookup.draft?.selection || "";
    detected.value = lookup?.draft?.detected || "";
    searching.value = Boolean(lookup?.pending);
    const next = analysisProgress(track, target, alignment, value);
    if (next.percent !== progress.value.percent || next.caption !== progress.value.caption ||
        next.detail !== progress.value.detail) progress.value = next;
    clock.update(track, value, audio);
    attach();
    if (nativeSync.value && visible.value) full.finish(track);
    const native = nativeSync.value && reading.value ? content.value?.querySelector('[class*="SyncLyricsScroller_root__"]') : null;
    syncNative(native, native ? value : null);
    if (lookup && !value) {
        message.value = searchStatus(lookup);
        if (search.value !== lookup) {
            restoreFull = mode.value === "full" || restoreFull;
            search.value = lookup;
            select(!changed && expanded.value ? "search" : "hidden");
        } else if (mode.value === "search" && !catalog.value && !language.value && !lookup.pending && !timeout) select("search");
        return;
    }
    if (fresh || changed || search.value) {
        const showFull = mode.value === "search" || restoreFull;
        const found = !!search.value;
        search.value = null;
        restoreFull = false;
        if (showFull) select("full");
        else if (changed || found) select(mode.value === "full" ? "full" : "compact");
    }
    message.value = value?.provider || (nativeSync.value ? "Яндекс Музыка" : "Загружаю текст…");
    if (lookup?.preview && !value?.draft && !lookup.timing?.verified) message.value += " · без проверки";
}

onBeforeUnmount(() => {
    clearTimeout(timeout);
    button.value?.remove();
});
defineExpose({ draw, finish: full.finish, isOpen: () => dialog.value || requested.value });
</script>

<template>
    <button ref="trigger" class="appYa-lyrics-trigger" type="button" :title="action" :aria-label="action"
            aria-controls="appYa-lyrics-panel" :aria-expanded="expanded || visible" :data-action="search ? 'search' : 'lyrics'"
            @click.stop.prevent="show">
        <AppIcon :name="search ? 'search' : 'lyrics'" :size="24" />
    </button>
    <section id="appYa-lyrics-panel" class="appYa-lyrics" :data-mode="mode" :hidden="mode === 'hidden' || !!content || wave || dialog"
             aria-label="Текст песни AppYa" @keydown.esc="select('hidden')">
        <div>
            <button v-if="!search" type="button" @click="select(mode === 'compact' ? 'full' : 'hidden')">
                {{ expanded ? "Свернуть" : "Текст" }}
            </button>
            <span role="status">{{ message }}</span>
            <button v-if="search?.openGenius" type="button" title="Открыть поиск Genius в браузере" @click="genius">Genius ↗</button>
            <button v-if="retry" type="button" class="appYa-lyrics-retry" :disabled="searching" @click="retry.run()">
                {{ searching ? "Ищу…" : "Искать текст" }}
            </button>
            <button v-if="timing" type="button" class="appYa-lyrics-edit"
                    @click="select(mode === 'edit' ? 'full' : 'edit')">{{ mode === "edit" ? "Готово" : "Уточнить" }}</button>
            <button type="button" class="appYa-lyrics-expand" aria-label="Развернуть текст песни"
                    title="Развернуть текст песни" @click="full.toggle"><AppIcon name="expand" :size="17" /></button>
            <button type="button" title="Скрыть текст" aria-label="Скрыть текст" @click="select('hidden')">×</button>
        </div>
        <LyricStrip v-if="lyrics" :lyrics="lyrics" :active="active" :intro="intro" :jump="jump" :reading="reading" :full="mode === 'full'" />
        <VocalLanguage v-if="language && expanded" :selected="language" :detected="detected" @change="chooseLanguage" />
        <button v-if="lyrics?.hasReadings && mode === 'full'" type="button" class="appYa-toggle-reading"
                :aria-pressed="reading" @click="reading = !reading">Произношение</button>
        <div v-if="(catalog || progress.caption || progress.detail) && expanded && mode !== 'edit'" class="appYa-analysis">
            <LyricsActions v-if="catalog" v-bind="textActions" />
            <AnalysisProgress v-bind="progress" />
        </div>
        <LyricsEditor v-if="timing && mode === 'edit'" v-bind="editorProps" :key="trackId" />
    </section>
    <Teleport v-if="content && !nativeSync" :key="'button-' + fullKey" :to="controls || content">
        <button ref="fullButton" class="appYa-fullscreen-lyrics-button" :class="{ 'appYa-lyrics-pinned': !controls }"
                type="button" :aria-pressed="visible" title="Текст песни"
                aria-label="Текст песни" @click.stop="full.toggle"><AppIcon name="lyrics" :size="26" /></button>
    </Teleport>
    <Teleport v-if="visible" :key="'screen-' + fullKey" :to="content">
        <LyricsScreen ref="screen" v-bind="screenProps"
                      @language="chooseLanguage" @toggle-reading="reading = !reading" @close="full.toggle">
            <LyricsActions v-if="catalog" v-bind="textActions" />
            <button v-if="timing" type="button" class="appYa-full-edit" @click="openDialog(); editing = true">Уточнить</button>
            <AnalysisProgress v-bind="progress" />
        </LyricsScreen>
    </Teleport>
    <Teleport v-if="cover" :key="coverKey" :to="cover">
        <button ref="coverButton" class="appya-vibe-cover-lyrics" data-appya-vibe-action="lyrics" type="button"
                title="Текст и распознавание" aria-label="Текст и распознавание" aria-haspopup="dialog"
                aria-controls="appYa-lyrics-dialog" :aria-expanded="dialog" @click.stop.prevent="openDialog">
            <AppIcon name="recognition" :size="21" />
        </button>
    </Teleport>
    <LyricsDialog v-if="dialog" :track="playing" :cover="cover" :seek="host.seek" :source="lyrics ? message : ''"
                  @close="closeDialog">
        <LyricsEditor v-if="editing && timing" v-bind="editorProps" :key="trackId" />
        <LyricsScreen v-else embedded v-bind="screenProps" />
        <template v-if="hasTools" #tools>
            <AnalysisProgress v-bind="progress" />
            <VocalLanguage v-if="language" :selected="language" :detected="detected" @change="chooseLanguage" />
            <button v-if="lyrics?.hasReadings" type="button" class="appYa-toggle-reading"
                    :aria-pressed="reading" @click="reading = !reading">Произношение</button>
            <button v-if="search?.openGenius" type="button" title="Открыть поиск Genius в браузере" @click="genius">Genius ↗</button>
            <button v-if="!catalog && (retry || (search && !search.instrumental))" type="button" class="appYa-lyrics-retry"
                    :disabled="searching" @click="(retry || search).run()">{{ searching ? "Ищу…" : "Искать текст" }}</button>
            <LyricsActions v-if="catalog" v-bind="textActions" />
            <button v-if="timing" type="button" class="appYa-lyrics-edit" :aria-pressed="editing"
                    @click="editing = !editing">{{ editing ? "Готово" : "Уточнить" }}</button>
        </template>
    </LyricsDialog>
</template>
