<script setup>
import { computed } from "vue";
import AppSelect from "../../components/AppSelect.vue";

const props = defineProps({
    selected: { type: String, required: true },
    detected: String,
});
defineEmits(["change"]);

const languages = { hy: "Армянский", ru: "Русский", uk: "Украинский", en: "Английский" };
const options = computed(() => [
    { value: "auto", label: languages[props.detected] ? "Авто · " + languages[props.detected] : "Автоматически" },
    ...Object.entries(languages).map(([value, label]) => ({ value, label })),
]);
</script>

<template>
    <div class="au appYa-vocal">
        <AppSelect name="vocalLanguage" label="Язык вокала" :options="options" :model-value="selected"
                   @update:model-value="$emit('change', $event)" />
    </div>
</template>
