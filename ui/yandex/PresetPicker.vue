<script setup>
import { nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import AppInput from "../components/AppInput.vue";
import AppButton from "../components/AppButton.vue";
import AppIcon from "../components/AppIcon.vue";

const props = defineProps({ engine: { type: Object, required: true }, state: { type: Object, required: true } });
const open = ref(false);
const editing = ref(false);
const name = ref("");
const removing = ref("");
const scope = useTemplateRef("scope");
const trigger = useTemplateRef("trigger");
const input = useTemplateRef("input");

function reset() {
    editing.value = false;
    open.value = false;
    removing.value = "";
}

function hideOutside(event) {
    if (!scope.value?.contains(event.target)) reset();
}

function escape(event) {
    if (!open.value && !editing.value) return;
    event.preventDefault();
    event.stopPropagation();
    reset();
    nextTick(() => trigger.value?.focus());
}

function create() {
    open.value = false;
    editing.value = true;
    name.value = "";
    nextTick(() => input.value?.focus());
}

function save() {
    if (!name.value.trim()) return;
    props.engine.saveCustomPreset(name.value);
    reset();
    nextTick(() => trigger.value?.focus());
}

watch(open, value => {
    removing.value = "";
    if (value) document.addEventListener("pointerdown", hideOutside, true);
    else document.removeEventListener("pointerdown", hideOutside, true);
});
onBeforeUnmount(() => document.removeEventListener("pointerdown", hideOutside, true));
</script>

<template>
    <div ref="scope" class="yandex-studio-presets-row" @keydown.esc="escape">
        <template v-if="editing">
            <AppInput ref="input" v-model="name" maxlength="40" aria-label="Название пресета" placeholder="Название пресета"
                      @keydown.enter.prevent.stop="save" />
            <AppButton variant="accent" icon="check" :disabled="!name.trim()" aria-label="Сохранить пресет" @click="save" />
            <AppButton variant="plain" icon="close" aria-label="Отменить" @click="reset" />
        </template>
        <template v-else>
            <div class="yandex-studio-preset-dropdown-wrap">
                <button ref="trigger" class="yandex-studio-preset-trigger" type="button" :aria-expanded="open" @click.stop="open = !open">
                    <span class="yandex-studio-preset-text">{{ state.preset }}</span>
                    <AppIcon name="down" :size="16" />
                </button>
                <div v-if="open" class="yandex-studio-presets-menu">
                    <div v-for="preset in state.presets" :key="preset.id" class="yandex-eq-preset-item"
                         :class="{ 'yandex-eq-preset-active': state.presetId === preset.id }" :data-preset-id="preset.id">
                        <button type="button" :aria-pressed="state.presetId === preset.id"
                                @click="engine.applyPreset(preset.id); reset()">
                            <span>{{ preset.name }}</span>
                            <AppIcon v-if="state.presetId === preset.id" name="check" :size="16" />
                        </button>
                        <template v-if="!preset.system">
                            <button v-if="removing === preset.id" class="yandex-preset-del" type="button"
                                    @click="engine.deletePreset(preset.id); removing = ''">Удалить</button>
                            <button v-else type="button" class="yandex-preset-del" :data-del-id="preset.id"
                                    :aria-label="'Удалить ' + preset.name" @click="removing = preset.id">×</button>
                        </template>
                    </div>
                </div>
            </div>
            <button type="button" class="yandex-studio-btn-add-preset" aria-label="Сохранить текущие настройки как пресет"
                    title="Сохранить текущие настройки как пресет" @click="create"><AppIcon name="plus" /></button>
        </template>
    </div>
</template>
