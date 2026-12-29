<script setup>
import AppIcon from "./AppIcon.vue";

defineProps({ title: { type: String, default: "yydl" } });
</script>

<template>
    <span class="au-brand">
        <span class="au-logo"><AppIcon name="logo" :size="23" /></span>
        {{ title }}
    </span>
</template>
