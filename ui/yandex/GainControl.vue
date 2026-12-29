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
    const amount = event.type === "wheel" ? (event.altKey ? .05 : .2) : (event.altKey ? .1 : .5);
    emit("change", Math.round((props.gain + amount * delta) * 100) / 100);
};
</script>

<template>
    <div :class="preamp ? 'yandex-studio-preamp-slider-row' : 'yandex-studio-band'" :data-band-index="band"
         :title="'ПКМ — сбросить ' + label + ' в 0 дБ'" @contextmenu.stop.prevent="$emit('change', 0)">
        <span v-if="preamp" class="yandex-studio-limit">{{ range.min }} дБ</span>
        <div v-else class="yandex-studio-band-val" :title="db">{{ db.replace(" дБ", "") }}</div>
        <button type="button" class="yandex-studio-step-btn" :class="preamp ? 'yandex-preamp-step-down' : 'yandex-studio-step-up'"
                :aria-label="label + (preamp ? ' уменьшить' : ' увеличить')" @click="adjust(preamp ? -1 : 1, $event)">
            {{ preamp ? "−" : "+" }}
        </button>
        <div :class="preamp ? 'yandex-studio-preamp-slider-wrap' : 'yandex-studio-slider-wrap'">
            <div v-if="!preamp" class="yandex-studio-serif"></div>
            <input :class="preamp ? 'yandex-studio-preamp-slider' : 'yandex-studio-slider'" type="range"
                   :min="range.min" :max="range.max" step="0.05" :value="gain" :aria-label="label" :aria-valuetext="db"
                   :aria-orientation="preamp ? 'horizontal' : 'vertical'" @input="$emit('change', $event.target.valueAsNumber)"
                   @dblclick.prevent="$emit('change', 0)" @wheel.prevent.stop="adjust($event.deltaY < 0 ? 1 : -1, $event)" />
        </div>
        <button type="button" class="yandex-studio-step-btn" :class="preamp ? 'yandex-preamp-step-up' : 'yandex-studio-step-down'"
                :aria-label="label + (preamp ? ' увеличить' : ' уменьшить')" @click="adjust(preamp ? 1 : -1, $event)">
            {{ preamp ? "+" : "−" }}
        </button>
        <span v-if="preamp" class="yandex-studio-limit">+{{ range.max }} дБ</span>
        <span v-else class="yandex-studio-band-label">{{ label }}</span>
    </div>
</template>
