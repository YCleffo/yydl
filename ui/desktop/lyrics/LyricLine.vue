<script setup>
defineProps({
    line: { type: Object, required: true },
    reading: Boolean,
});
</script>

<template>
    <template v-if="line.reading && reading">
        <span lang="hy" dir="auto">{{ line.text }}</span>
        <span class="appYa-reading" lang="ru" dir="auto">{{ line.reading }}</span>
    </template>
    <template v-else>{{ line.text }}</template>
</template>
