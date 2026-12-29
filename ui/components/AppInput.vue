<script setup>
import { useTemplateRef } from "vue";

const model = defineModel({ type: [String, Number], required: true });
const input = useTemplateRef("input");
defineExpose({ focus: () => input.value.focus() });
</script>

<template>
    <input ref="input" v-model="model" class="au-control">
</template>
