<script setup>
import { ref, watch } from "vue";

defineOptions({ inheritAttrs: false });
defineProps({
    label: { type: String, required: true },
    min: { type: Number, default: 0 },
    max: { type: Number, required: true },
    unit: { type: String, default: "" },
});
const model = defineModel({ type: Number, required: true });
const draft = ref(model.value);
watch(model, value => { draft.value = value; });
const emit = defineEmits(["preview"]);
function preview(event) {
    draft.value = event.target.valueAsNumber;
    emit("preview", draft.value);
}
</script>

<template>
    <label class="au-field au-slider">
        <span class="au-label">{{ label }} <output>{{ draft }}{{ unit }}</output></span>
        <input v-bind="$attrs" type="range" :min="min" :max="max" :value="draft"
               @input="preview" @change="model = $event.target.valueAsNumber">
    </label>
</template>
