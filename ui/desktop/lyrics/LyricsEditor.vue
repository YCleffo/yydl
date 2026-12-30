<script setup>
import { onMounted, ref, useTemplateRef, watch } from "vue";

const props = defineProps({
    lyrics: { type: Object, required: true },
    active: { type: Number, required: true },
    timing: { type: Object, required: true },
    now: { type: Function, required: true },
    refresh: { type: Function, required: true },
});
const list = useTemplateRef("list");
const hint = ref("");
const editing = ref(-1);
const draft = ref("");

async function exportFile() {
    try {
        const result = await props.timing.exportLrc();
        hint.value = result === null ? "" : result ? "Файл сохранён" : "Не удалось сохранить LRC";
    } catch { hint.value = "Не удалось сохранить LRC"; }
}
function commit(i) {
    if (editing.value !== i) return;
    if (!props.timing.edit(i, draft.value)) {
        hint.value = "Введите текст строки";
        return;
    }
    editing.value = -1;
    hint.value = "";
    props.refresh();
}
const onsets = () => new Map(props.timing.marks.filter(mark => mark[2] !== "fragment"));
const marks = ref(onsets());
const offset = ref(props.timing.offset);
watch(() => props.lyrics, () => {
    marks.value = onsets();
    offset.value = props.timing.offset;
});

function shift(value) {
    props.timing.setOffset(value);
    offset.value = props.timing.offset;
    props.refresh();
}

function stamp(time) {
    return time == null ? "" : Math.floor(time / 60) + ":" + (time % 60).toFixed(1).padStart(4, "0");
}

function update(index) {
    if (index == null) props.timing.reset();
    else if (!props.timing.mark(index, props.now())) {
        hint.value = "Нарушен порядок строк";
        return;
    }
    hint.value = "";
    marks.value = onsets();
    offset.value = props.timing.offset;
    props.refresh();
}

onMounted(() => list.value.children[Math.max(0, props.active)]?.scrollIntoView({ block: "center" }));
</script>

<template>
    <div class="appYa-lyrics-editor">
        <section class="appYa-lyrics-shift" aria-label="Сдвинуть все строки">
            <button type="button" :disabled="offset <= -30" @click="shift(offset - .5)">Раньше на 0,5 с</button>
            <button type="button" :disabled="!offset" title="Сбросить сдвиг" @click="shift(0)">
                {{ (offset > 0 ? "+" : "") + offset.toFixed(1).replace(".", ",") }} с
            </button>
            <button type="button" :disabled="offset >= 30" @click="shift(offset + .5)">Позже на 0,5 с</button>
        </section>
        <small>{{ lyrics.untimed ? "Нажмите на первую строку в начале вокала" : "Нажмите на строку, когда она прозвучит" }}</small>
        <span role="status">{{ hint }}</span>
        <div ref="list">
            <section v-for="(line, index) in lyrics.lines" :key="index" class="appYa-edit-row">
                <input v-if="editing === index" v-model="draft" maxlength="720" aria-label="Текст строки"
                       :ref="el => el?.focus()" @keydown.stop @keydown.enter.prevent="commit(index)"
                       @keydown.esc.prevent="editing = -1" @blur="commit(index)" />
                <button v-else type="button" :class="{ 'is-current': index === active }"
                        :data-time="stamp(marks.has(index) ? Math.max(0, marks.get(index) + offset) : timing.edit ? line.fromSec : null)"
                        @click="update(index)">{{ line.text }}</button>
                <button v-if="timing.edit" type="button" class="appYa-pencil"
                        :aria-label="editing === index ? 'Сохранить строку' : 'Изменить строку'"
                        @mousedown.prevent @click="editing === index ? commit(index) : (editing = index, draft = line.text)">
                    {{ editing === index ? '✓' : '✎' }}
                </button>
            </section>
        </div>
        <footer class="appYa-edit-footer">
            <button type="button" :disabled="!timing.marks.length && !offset" @click="update()">Сбросить метки</button>
            <button v-if="timing.exportLrc" type="button" @click="exportFile">Экспорт LRC</button>
        </footer>
    </div>
</template>
