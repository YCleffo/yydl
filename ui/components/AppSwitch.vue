<script setup>
defineOptions({ inheritAttrs: false });
defineProps({
    label: { type: String, required: true },
    hint: String,
    disabled: Boolean,
});
const model = defineModel({ type: Boolean, required: true });
</script>

<template>
    <label class="au-switch" :class="{ 'au-muted': disabled }">
        <span class="au-switch-copy">
            <span class="au-label">{{ label }}</span>
            <span v-if="hint" class="au-hint">{{ hint }}</span>
        </span>
        <input v-bind="$attrs" v-model="model" type="checkbox" role="switch" :disabled="disabled"
               :aria-checked="model" :aria-label="$attrs['aria-label'] || label">
    </label>
</template>
