<script setup>
import LyricsSelect from "./LyricsSelect.vue";

const props = defineProps({ selected: { type: String, required: true } });
defineEmits(["change"]);

const options = [{ value: "auto", label: "Авто" }, ...globalThis.appYaLyricLanguages.options];
</script>

<template>
    <div class="au appYa-vocal" :class="{ 'appYa-vocal-wide': options.find(o => o.value === props.selected)?.label.length > 18 }">
        <LyricsSelect searchable name="vocalLanguage" label="Язык вокала" :options="options" :model-value="selected"
                      @update:model-value="$emit('change', $event)" />
    </div>
</template>
