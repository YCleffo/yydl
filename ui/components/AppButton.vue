<script setup>
import AppIcon from "./AppIcon.vue";

defineProps({
    variant: { type: String, default: "neutral" },
    icon: String,
    busy: Boolean,
    disabled: Boolean,
    type: { type: String, default: "button" },
});
</script>

<template>
    <button class="au-btn" :class="'au-btn--' + variant" :type="type" :disabled="disabled || busy"
            :aria-busy="busy || undefined">
        <span v-if="busy" class="au-spinner" aria-hidden="true"></span>
        <AppIcon v-else-if="icon" :name="icon" />
        <slot />
    </button>
</template>
