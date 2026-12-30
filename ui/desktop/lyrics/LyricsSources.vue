<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import LyricsSelect from "./LyricsSelect.vue";
import LyricsPaste from "./LyricsPaste.vue";

const props = defineProps({ lookup: Object, retry: Boolean, pending: Boolean, choose: Function,
    choosing: Boolean, reject: Boolean, deepAction: String });
const busy = ref(false);
const pasting = ref(false);
const error = ref("");
const report = ref(null);
const rows = ref([]);
let refresh;
function stopReport() {
    clearTimeout(refresh);
    report.value?.close();
}
onBeforeUnmount(stopReport);
async function diagnostics() {
    const lookup = props.lookup;
    try {
        const entries = await lookup.diagnostics();
        if (!report.value?.open || props.lookup !== lookup) return;
        rows.value = entries;
        refresh = setTimeout(diagnostics, 1200);
    } catch { rows.value = [{ source: "Поиск", status: "Нет данных" }]; }
}
const sources = computed(() => [
    { value: "", label: busy.value ? "Открываю…" : "Источники", disabled: true },
    ...(props.retry && !props.pending ? [{ value: "retry",
        label: props.lookup?.draft?.value ? "Искать в интернете снова" : "Найти текст" }] : []),
    ...(props.deepAction ? [{ value: "deep", label: props.deepAction }] : []),
    ...(props.lookup?.diagnostics ? [{ value: "details", label: "Диагностика поиска" }] : []),
    ...(props.reject ? [{ value: "reject", label: "Не тот текст · найти другой" }] : []),
    ...(props.lookup?.importText ? [{ value: "paste", label: "Вставить текст или LRC…" }] : []),
    ...(props.lookup?.importFile ? [{ value: "file", label: "Открыть LRC или TXT…" }] : []),
    ...(props.choose ? [{ value: "audio", label: "Открыть аудиофайл…" }] : []),
    ...(props.lookup?.openSource ? [
        { value: "Lyricsify", label: "Lyricsify ↗" },
        { value: "TxTsong", label: "TxTsong.ru ↗" },
        { value: "Genius", label: "Genius ↗" },
        { value: "YouTube", label: "YouTube ↗" },
    ] : []),
]);

watch(() => props.lookup, () => {
    error.value = "";
    stopReport();
    pasting.value = busy.value = false;
});

async function select(source) {
    if (!source || busy.value) return;
    const lookup = props.lookup;
    error.value = "";
    if (source === "details") {
        rows.value = [];
        await nextTick();
        report.value?.showModal();
        return diagnostics();
    }
    if (source === "retry") return lookup.run();
    if (source === "deep") return lookup.deep();
    if (source === "reject") return lookup.reject();
    if (source === "audio") return props.choose?.();
    if (source === "paste") {
        pasting.value = true;
        await nextTick();
        return;
    }
    busy.value = true;
    try {
        const file = source === "file";
        const result = await (file ? lookup.importFile() : lookup.openSource(source));
        if (props.lookup === lookup && result === false)
            error.value = file ? "Проверьте формат файла и данные трека" : "Не удалось открыть сайт";
    } catch {
        if (props.lookup === lookup) error.value = "Не удалось открыть источник";
    } finally {
        if (props.lookup === lookup) {
            busy.value = false;
        }
    }
}
</script>

<template>
    <div v-if="sources.length > 1" class="au appYa-sources">
        <LyricsSelect model-value="" name="lyricsSource" label="Источник текста" :options="sources"
                      :disabled="busy || choosing" @update:model-value="select" />
        <span v-if="error" role="alert">{{ error }}</span>
    </div>
    <Teleport v-if="pasting && lookup" to="body">
        <LyricsPaste :lookup="lookup" @close="pasting = false" />
    </Teleport>
    <Teleport v-if="lookup?.diagnostics" to="body">
        <dialog ref="report" class="appYa-search-report" aria-label="Диагностика поиска"
                @close="stopReport" @click.self="stopReport" @keydown.stop>
            <section>
                <header>Диагностика поиска<button type="button" aria-label="Закрыть" @click="stopReport">×</button></header>
                <p>{{ lookup.track.artist }} · {{ lookup.track.title }}</p>
                <p v-if="!rows.length">Проверяю источники…</p>
                <dl v-else>
                    <div v-for="row in rows" :key="row.source"><dt>{{ row.source }}</dt><dd>{{ row.status }}</dd></div>
                </dl>
            </section>
        </dialog>
    </Teleport>
</template>
