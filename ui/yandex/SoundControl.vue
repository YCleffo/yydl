<script setup>
import { computed, inject } from "vue";
import AppSwitch from "../components/AppSwitch.vue";

const props = defineProps({
    name: { type: String, required: true },
    label: { type: String, required: true },
    hint: String,
    min: { type: Number, default: 0 },
    max: { type: Number, default: 100 },
    step: { type: Number, default: 1 },
    unit: { type: String, default: "%" },
    disabled: Boolean,
});
const { engine, sound } = inject("studio");
const value = computed(() => sound.value[props.name]);
const time = computed(() => props.unit === "мс");
const display = computed(() => {
    if (props.unit === "дБ") return engine.formatDb(value.value);
    if (props.name === "balance") {
        if (!value.value) return "Центр";
        return (value.value < 0 ? "Л " : "П ") + Math.abs(value.value) + "%";
    }
    return String(value.value).replace(".", ",") + (props.unit === "%" ? "" : " ") + props.unit;
});
function set(v) {
    if (!props.disabled) engine.setSound(props.name, v);
}
function reset() {
    set(engine.defaults[props.name]);
}
function setTime(event) {
    const input = event.target;
    if (input.value) set(input.valueAsNumber);
    input.value = String(sound.value[props.name]);
}
</script>

<template>
    <AppSwitch v-if="typeof value === 'boolean'" :label="label" :hint="hint" :disabled="disabled" :data-sound="name"
               :model-value="value" @update:model-value="set" @contextmenu.prevent.stop="reset" />
    <label v-else-if="time" class="ya-ms" :class="{ 'au-muted': disabled }" @contextmenu.prevent.stop="reset">
        {{ label }}
        <span><input type="number" min="50" max="15000" step="50" :data-sound="name" :aria-label="label"
                     :value="value" :disabled="disabled" @change="setTime" @keydown.enter="$event.target.blur()"> мс</span>
    </label>
    <label v-else class="ya-range" :class="{ 'au-muted': disabled }" @contextmenu.prevent.stop="reset">
        <span>{{ label }}<b>{{ display }}</b></span>
        <input type="range" :data-sound="name" :aria-label="label" :aria-valuetext="display" :min="min" :max="max"
               :style="{ '--pos': (value - min) * 100 / (max - min) + '%' }" :value="value" :step="step"
               :disabled="disabled" @input="set($event.target.valueAsNumber)" @dblclick.prevent="reset">
    </label>
</template>
