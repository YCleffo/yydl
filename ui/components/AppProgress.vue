<script setup>
defineProps({
    value: Number,
    label: { type: String, default: "Ход загрузки" },
});
</script>

<template>
    <progress class="au-progress" max="100" :aria-label="label" :value.attr="Number.isFinite(value) ? value : null"></progress>
</template>
