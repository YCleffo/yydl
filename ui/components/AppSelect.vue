<script setup>
import AppIcon from "./AppIcon.vue";

defineOptions({ inheritAttrs: false });
const model = defineModel({ type: [String, Number], required: true });
defineProps({
    label: { type: String, required: true },
    options: { type: Array, required: true },
});
</script>

<template>
    <label class="au-field">
        <span class="au-label">{{ label }}</span>
        <span class="au-choice">
            <select v-bind="$attrs" v-model="model" class="au-control">
                <option v-for="item in options" :key="item.value" :value="item.value" :disabled="item.disabled" :title="item.title">
                    {{ item.label }}
                </option>
            </select>
            <AppIcon name="down" :size="16" />
        </span>
    </label>
</template>
