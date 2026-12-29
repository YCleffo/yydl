<script setup>
import AppSelect from "../../components/AppSelect.vue";

defineProps({ selected: { type: String, required: true } });
defineEmits(["change"]);

const options = [
    { value: "ru", label: "Русский" },
    { value: "en", label: "Английский" },
    { value: "hy", label: "Армянский" },
];
</script>

<template>
    <div class="au appYa-vocal">
        <AppSelect name="vocalLanguage" label="Язык вокала" :options="options" :model-value="selected"
                   @update:model-value="$emit('change', $event)" />
    </div>
</template>
