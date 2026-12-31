<script setup>
import { computed } from "vue";
const props = defineProps({
    range: { type: Object, required: true },
    label: { type: String, required: true },
    gain: { type: Number, required: true },
    db: { type: String, required: true },
    band: Number,
});
const emit = defineEmits(["change"]);
const preamp = computed(() => props.band == null);
const adjust = (delta, event) => {
    const amount = event.type === "wheel" ? .05 : (event.altKey ? .1 : .5);
    emit("change", Math.round((props.gain + amount * delta) * 100) / 100);
};
function fineTune(event) {
    if (!event.altKey || !event.deltaY) return;
    event.preventDefault();
    event.stopPropagation();
    adjust(event.deltaY < 0 ? 1 : -1, event);
}
</script>

<template>
    <div :class="preamp ? 'ya-preamp' : 'yandex-studio-band'" :data-band-index="band"
         :title="'Alt + колесо — точная настройка. ПКМ — сбросить ' + label + ' в 0 дБ'" @contextmenu.stop.prevent="$emit('change', 0)">
        <div class="yandex-studio-band-val" :class="{ 'ya-adjusted': gain }" :title="db">{{ db.replace(" дБ", "") }}</div>
        <button type="button" class="yandex-studio-step-btn" :aria-label="label + ' увеличить'" @click="adjust(1, $event)">+</button>
        <div class="yandex-studio-slider-wrap" :style="{ '--pos': (gain - range.min) * 100 / (range.max - range.min) + '%' }">
            <div class="yandex-studio-serif"></div>
            <input :class="preamp ? 'yandex-studio-preamp-slider' : 'yandex-studio-slider'" type="range"
                   :min="range.min" :max="range.max" step="0.05" :value="gain" :aria-label="label" :aria-valuetext="db"
                   aria-orientation="vertical" @input="$emit('change', $event.target.valueAsNumber)"
                   @dblclick.prevent="$emit('change', 0)" @wheel="fineTune" />
        </div>
        <button type="button" class="yandex-studio-step-btn" :aria-label="label + ' уменьшить'" @click="adjust(-1, $event)">−</button>
        <span class="yandex-studio-band-label">{{ preamp ? "Preamp" : label }}</span>
    </div>
</template>
