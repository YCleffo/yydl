<script setup>
import { computed, nextTick, ref, watch } from "vue";
import AppSelect from "../../components/AppSelect.vue";
import LyricsPaste from "./LyricsPaste.vue";

const props = defineProps({ lookup: Object });
const choice = ref("");
const busy = ref(false);
const pasting = ref(false);
const error = ref("");
const sources = computed(() => [
    { value: "", label: busy.value ? "Открываю…" : "Источники", disabled: true },
    ...(props.lookup?.importText ? [{ value: "paste", label: "Вставить текст или LRC…" }] : []),
    ...(props.lookup?.importFile ? [{ value: "file", label: "Открыть LRC или TXT…" }] : []),
    ...(props.lookup?.openSource ? [
        { value: "Lyricsify", label: "Lyricsify ↗" },
        { value: "TxTsong", label: "TxTsong.ru ↗" },
        { value: "Genius", label: "Genius ↗" },
        { value: "YouTube", label: "YouTube ↗" },
    ] : []),
]);

watch(() => props.lookup, () => {
    choice.value = error.value = "";
    pasting.value = busy.value = false;
});

async function select(source) {
    if (!source || busy.value) return;
    const lookup = props.lookup;
    error.value = "";
    if (source === "paste") {
        pasting.value = true;
        await nextTick();
        choice.value = "";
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
            choice.value = "";
            busy.value = false;
        }
    }
}
</script>

<template>
    <div v-if="sources.length > 1" class="au appYa-sources">
        <AppSelect v-model="choice" name="lyricsSource" label="Источник текста" :options="sources"
                   :disabled="busy" @update:model-value="select" />
        <span v-if="error" role="alert">{{ error }}</span>
    </div>
    <Teleport v-if="pasting && lookup" to="body">
        <LyricsPaste :lookup="lookup" @close="pasting = false" />
    </Teleport>
</template>
