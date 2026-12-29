<script setup>
import { ref, watch } from "vue";
import AppInput from "./AppInput.vue";
import AppButton from "./AppButton.vue";

const props = defineProps({
    id: { type: String, required: true },
    label: { type: String, required: true },
    max: { type: Number, required: true },
    min: { type: Number, default: 1 },
});
const model = defineModel({ type: Number, required: true });
const draft = ref(model.value);
watch(model, value => { draft.value = value; });
function commit(value) {
    const n = Number(value);
    if (value !== "" && Number.isSafeInteger(n)) model.value = Math.max(props.min, Math.min(props.max, n));
    draft.value = model.value;
}
</script>

<template>
    <div class="au-stepper">
        <label :for="id" class="au-label">{{ label }}</label>
        <div class="au-stepper-control">
            <AppButton icon="minus" variant="plain" :aria-label="'Уменьшить — ' + label" :disabled="model <= min" @click="commit(model - 1)" />
            <AppInput :id="id" v-model="draft" type="number" inputmode="numeric" :min="min" :max="max"
                      @change="commit($event.target.value)" @keydown.enter.prevent="commit($event.target.value)" />
            <AppButton icon="plus" variant="plain" :aria-label="'Увеличить — ' + label" :disabled="model >= max" @click="commit(model + 1)" />
        </div>
    </div>
</template>
