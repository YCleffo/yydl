<script setup>
import { computed, nextTick, onBeforeUnmount, provide, ref, shallowRef, useTemplateRef } from "vue";
import AppIcon from "../../components/AppIcon.vue";
import LyricsEditor from "./LyricsEditor.vue";
import LyricsActions from "./LyricsActions.vue";
import LyricsSources from "./LyricsSources.vue";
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
const mini = useTemplateRef("mini");
const search = shallowRef(null);
const timing = shallowRef(null);
const retry = shallowRef(null);
const searching = ref(false);
const catalog = shallowRef(null);
const unverified = ref(false);
const message = ref("");
const progress = shallowRef({});
const deepAction = ref("");
const canPickAudio = ref(false);
const choosing = ref(false);
const fileError = ref("");
const progressProps = computed(() => ({ ...progress.value, error: fileError.value }));
const refresh = shallowRef(null);
const language = ref("");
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
const lyricsDialog = useTemplateRef("lyricsDialog");
const editing = ref(false);
const playing = shallowRef(null);
const expanded = computed(() => ["full", "edit", "search"].includes(mode.value));
let timeout, restoreFull, latestTrack, origin, dismissed;
const full = useFullscreen(document, host, () => select("hidden"), openDialog);
const { controls, content, visible, requested, folding } = full;
const clock = useLyricClock(() => mode.value !== "hidden" || visible.value || folding.value || dialog.value);
const { lyrics, active, jump, intro } = clock;
provide("appYaLyricsNow", clock.now);
const nativeSync = computed(() => !!lyrics.value?.lines && !lyrics.value.provider);
const screenProps = computed(() => ({
    lyrics: lyrics.value, trackId: trackId.value, active: active.value, jump: jump.value,
    status: message.value, seek: host.seek, reading: reading.value, language: language.value,
}));
const source = computed(() => catalog.value || retry.value || search.value);
const sourceProps = computed(() => ({
    lookup: source.value,
    retry: !!(source.value?.run && !catalog.value && !source.value.instrumental),
    reject: !!catalog.value,
    pending: searching.value,
    deepAction: deepAction.value,
    choose: canPickAudio.value && host.chooseAudio ? chooseAudio : undefined,
    choosing: choosing.value,
}));
const editorProps = computed(() => ({
    lyrics: lyrics.value, timing: timing.value, active: active.value, refresh: refresh.value, now: clock.now,
}));
const hasTools = computed(() => language.value || lyrics.value?.hasReadings || catalog.value || timing.value ||
    progress.value.caption || progress.value.detail || source.value || sourceProps.value.choose);

function openDialog() {
    if (!latestTrack) return;
    if (dialog.value) return lyricsDialog.value?.reopen();
    const opener = wave.value ? coverButton.value : button.value;
    origin = opener && document.activeElement === opener ? opener : null;
    playing.value = latestTrack;
    dialog.value = true;
    editing.value = false;
    select("hidden");
}

function closeDialog() {
    dialog.value = editing.value = false;
    if (origin) {
        const target = origin.isConnected ? origin : coverButton.value || button.value;
        nextTick(() => target?.focus({ preventScroll: true }));
    }
    origin = null;
    clock.tick();
}

function chooseLanguage(next) {
    const lookup = search.value || retry.value || catalog.value;
    if (lookup?.chooseLanguage) lookup.chooseLanguage(next);
    else if (timing.value?.chooseLanguage) {
        timing.value.chooseLanguage(next);
        refresh.value?.();
    }
    if (search.value && !requested.value) select("search");
}

async function chooseAudio() {
    if (choosing.value || !latestTrack) return;
    const track = latestTrack;
    fileError.value = "";
    choosing.value = true;
    try {
        const result = await host.chooseAudio(track);
        if (track.id !== trackId.value) return;
        if (result === "duration") fileError.value = "Длительность не совпадает";
        else if (result !== "ready" && result !== "cancelled") fileError.value = "Нужен аудиофайл до 48 МБ";
    } catch {
        if (track.id === trackId.value) fileError.value = "Не удалось открыть файл";
    } finally { choosing.value = false; }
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
    if (mode.value === "compact" || (mode.value === "search" && !catalog.value &&
        !language.value && !search.value?.pending && !search.value?.importFile))
        timeout = setTimeout(() => select("hidden"), 3000);
    clock.tick(true);
}

function hide() {
    dismissed = trackId.value;
    restoreFull = false;
    select("hidden");
}

function show() {
    if (expanded.value) return hide();
    dismissed = null;
    select(search.value ? "search" : "full");
}

function searchStatus(lookup) {
    if (lookup.instrumental) return "Инструментальная композиция";
    if (lookup.pending) return "Ищу текст в интернете…";
    if (lookup.draft?.preparing) return "Готовлю текст и метки. Начну с 0:00";
    if (lookup.unverified) return lookup.draft?.listening || lookup.draft?.offline?.started
        ? "Проверяю текст по вокалу…" : "Текст не проверен";
    if (lookup.draft?.scanned || lookup.draft?.checked >= lookup.track?.duration - .25)
        return "Текст не найден, слова распознать не удалось";
    if (lookup.draft?.offline) return "Анализирую запись…";
    if (lookup.draft?.listening) return "Распознаю вокал…";
    // A dormant draft on a paused track is not a pending catalog request.
    if (lookup.settled) return "Текст не найден";
    return "Ищу текст…";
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
    if (changed) {
        fileError.value = "";
        dismissed = null;
    }
    const fresh = value !== lyrics.value;
    if (changed || !alignment) editing.value = false;
    trackId.value = track.id;
    refresh.value = update;
    timing.value = alignment;
    catalog.value = lookup?.result && lookup.reject ? lookup : null;
    retry.value = value?.generated && !catalog.value ? lookup : null;
    unverified.value = !!lookup?.unverified;
    const selected = lookup?.chooseLanguage ? lookup.draft?.selection :
        target === alignment && alignment?.chooseLanguage && (alignment.selection || alignment.language);
    language.value = (!value || value.generated || value.estimated) && !lookup?.pending && selected || "";
    searching.value = Boolean(lookup?.pending);
    const model = target && host.modelProgress?.(target.language, target.reviewLanguage || alignment?.alternate, target.detect);
    deepAction.value = lookup?.canDeep ? (lookup.deepRunning ? "Отменить глубокий анализ" : "Глубокий анализ") : "";
    const next = lookup?.deepStatus || analysisProgress(track, target, alignment, value, model);
    canPickAudio.value = !!(next.canChoose || (lookup?.canDeep && !lookup.deepRunning));
    if (!lookup?.deepStatus && selected === "auto" && target?.detected && value?.provider !== "Глубокий анализ") {
        const label = globalThis.appYaLyricLanguages.options.find(option => option.value === target.detected)?.label;
        if (label) next.detail = [label, next.detail].filter(Boolean).join(" · ");
    }
    if (next.percent !== progress.value.percent || next.caption !== progress.value.caption ||
        next.detail !== progress.value.detail || next.canChoose !== progress.value.canChoose) progress.value = next;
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
            select(expanded.value ? "search" : "hidden");
        } else if (mode.value === "search" && !catalog.value && !language.value && !lookup.pending && !lookup.importFile && !timeout)
            select("search");
        return;
    }
    if (fresh || changed || search.value) {
        const showFull = mode.value === "search" || restoreFull;
        const found = !!search.value;
        search.value = null;
        restoreFull = false;
        if (dismissed === track.id) select("hidden");
        else if (showFull) select("full");
        else if (changed || found) select(mode.value === "full" ? "full" : "compact");
    }
    message.value = value?.provider || (nativeSync.value ? "Яндекс Музыка" : "Загружаю текст…");
    if (lookup?.preview && !lookup.timing?.verified) message.value += " · без проверки";
}

onBeforeUnmount(() => {
    clearTimeout(timeout);
    button.value?.remove();
});
defineExpose({ draw, finish: full.finish, isOpen: () => dialog.value || requested.value });
</script>

<template>
    <button ref="trigger" class="appYa-lyrics-trigger" type="button" :title="expanded ? 'Скрыть текст' : 'Текст песни'"
            aria-label="Текст песни" aria-controls="appYa-lyrics-panel" :aria-expanded="expanded || visible"
            :aria-pressed="expanded || visible" data-action="lyrics"
            @click.stop.prevent="show">
        <AppIcon name="lyrics" :size="24" />
    </button>
    <section id="appYa-lyrics-panel" class="appYa-lyrics" :data-mode="mode" :hidden="mode === 'hidden' || !!content || wave || dialog"
             aria-label="Текст песни AppYa" @keydown.esc.stop="hide">
        <div>
            <button v-if="mode === 'compact'" type="button" @click="show">Текст</button>
            <span v-if="mode === 'full' && mini?.manual" class="appYa-mini-follow">
                <button type="button" @click="mini.resume">К текущей строке</button>
            </span>
            <span v-else role="status">{{ message }}</span>
            <button v-if="timing" type="button" class="appYa-lyrics-edit"
                    @click="select(mode === 'edit' ? 'full' : 'edit')">{{ mode === "edit" ? "Готово" : "Уточнить" }}</button>
            <button type="button" class="appYa-lyrics-expand" aria-label="Развернуть текст песни"
                    title="Развернуть текст песни" @click="full.toggle"><AppIcon name="expand" :size="17" /></button>
        </div>
        <LyricStrip v-if="lyrics" ref="mini" mini :lyrics="lyrics" :track-id="trackId" :active="active" :intro="intro"
                    :jump="jump" :reading="reading" :expanded="mode === 'full'" :seek="host.seek" @expand="select('full')" />
        <span v-if="mini?.error" role="alert">{{ mini.error }}</span>
        <VocalLanguage v-if="language && expanded" :selected="language" @change="chooseLanguage" />
        <button v-if="lyrics?.hasReadings && mode === 'full'" type="button" class="appYa-toggle-reading"
                :aria-pressed="reading" @click="reading = !reading">Произношение</button>
        <div v-if="hasTools && expanded && mode !== 'edit'" class="appYa-analysis">
            <LyricsActions v-if="catalog" :catalog="catalog" :unverified="unverified" />
            <LyricsSources v-bind="sourceProps" />
            <AnalysisProgress v-bind="progressProps" />
        </div>
        <LyricsEditor v-if="timing && mode === 'edit'" v-bind="editorProps" :key="trackId" />
    </section>
    <Teleport v-if="content && !nativeSync" :key="'button-' + fullKey" :to="controls || content">
        <button ref="fullButton" class="appYa-fullscreen-lyrics-button" :class="{ 'appYa-lyrics-pinned': !controls }"
                type="button" :aria-pressed="visible" :title="visible ? 'Скрыть текст' : 'Текст песни'"
                aria-label="Текст песни" @click.stop="full.toggle"><AppIcon name="lyrics" :size="26" /></button>
    </Teleport>
    <Teleport v-if="visible || folding" :key="'screen-' + fullKey" :to="content">
        <LyricsScreen ref="screen" v-bind="screenProps" :inert="!!folding"
                      @language="chooseLanguage" @toggle-reading="reading = !reading">
            <LyricsSources v-bind="sourceProps" />
            <LyricsActions v-if="catalog" :catalog="catalog" :unverified="unverified" />
            <button v-if="timing" type="button" class="appYa-full-edit" @click="openDialog(); editing = true">Уточнить</button>
            <AnalysisProgress v-bind="progressProps" />
        </LyricsScreen>
    </Teleport>
    <Teleport v-if="cover" :key="coverKey" :to="cover">
        <button ref="coverButton" class="appya-vibe-cover-lyrics" data-appya-vibe-action="lyrics" type="button"
                title="Текст песни" aria-label="Текст песни" aria-haspopup="dialog"
                aria-controls="appYa-lyrics-dialog" :aria-expanded="dialog" :aria-pressed="dialog"
                @click.stop.prevent="dialog ? lyricsDialog?.dismiss() : openDialog()">
            <AppIcon name="recognition" :size="21" />
        </button>
    </Teleport>
    <LyricsDialog v-if="dialog" ref="lyricsDialog" :track="playing" :cover="cover" :seek="host.seek" :source="lyrics ? message : ''"
                  :fullscreen="host.fullscreen" :choose="sourceProps.choose" :choosing="choosing" @close="closeDialog">
        <LyricsEditor v-if="editing && timing" v-bind="editorProps" :key="trackId" />
        <LyricsScreen v-else embedded v-bind="screenProps" />
        <template v-if="hasTools" #tools>
            <AnalysisProgress v-bind="progressProps" />
            <VocalLanguage v-if="language" :selected="language" @change="chooseLanguage" />
            <button v-if="lyrics?.hasReadings" type="button" class="appYa-toggle-reading"
                    :aria-pressed="reading" @click="reading = !reading">Произношение</button>
            <LyricsSources v-bind="sourceProps" />
            <LyricsActions v-if="catalog" :catalog="catalog" :unverified="unverified" />
            <button v-if="timing" type="button" class="appYa-lyrics-edit" :aria-pressed="editing"
                    @click="editing = !editing">{{ editing ? "Готово" : "Уточнить" }}</button>
        </template>
    </LyricsDialog>
</template>
