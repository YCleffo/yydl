<script setup>
import { onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import AppButton from "../components/AppButton.vue";
import AppSwitch from "../components/AppSwitch.vue";
import GainControl from "./GainControl.vue";
import PresetPicker from "./PresetPicker.vue";

const { engine, standalone } = defineProps({
    engine: { type: Object, required: true },
    standalone: Boolean,
    header: Object,
});
const emit = defineEmits(["close"]);
const dialog = useTemplateRef("dialog");
const read = () => ({
    ...engine.getSettingsSnapshot(),
    preset: engine.getPresetName(),
    presets: engine.presets,
});
const state = shallowRef(read());
const protection = ref(engine.getProtectionLabel());
const unsubscribe = engine.subscribe(kind => {
    if (kind === "settings") state.value = read();
    protection.value = engine.getProtectionLabel();
});

function closeOnEscape(event) {
    if (event.key === "Escape" && !event.defaultPrevented) emit("close");
}

onMounted(() => {
    if (!standalone) return;
    dialog.value.querySelector(".appya-vibe-settings-close")?.focus?.();
    document.addEventListener("keydown", closeOnEscape);
});
onBeforeUnmount(() => {
    unsubscribe();
    if (standalone) document.removeEventListener("keydown", closeOnEscape);
});
</script>

<template>
    <div class="au" :class="{ 'appya-vibe-settings-overlay': standalone }" @click.self="standalone && $emit('close')">
        <div ref="dialog" :class="{ 'appya-vibe-settings-dialog': standalone }" :role="standalone ? 'dialog' : 'group'"
             :aria-modal="standalone || undefined" aria-label="Эквалайзер AppYa">
            <template v-if="standalone">
                <header class="appya-vibe-settings-header">
                    <h2>Настройки звука</h2>
                    <AppButton icon="close" class="appya-vibe-settings-close" aria-label="Закрыть настройки звука" @click="$emit('close')" />
                </header>
                <div class="appya-vibe-settings-toggle">
                    <AppSwitch class="yandex-eq-switch" label="Эквалайзер" :model-value="state.enabled"
                               :aria-label="state.enabled ? 'Выключить эквалайзер' : 'Включить эквалайзер'"
                               @update:model-value="engine.setEnabled($event)" />
                    <AppButton v-if="state.enabled" class="yandex-studio-reset-btn" variant="plain" icon="reset"
                               @click="engine.resetEqualizer()">Сброс</AppButton>
                </div>
            </template>
            <Teleport v-else-if="header" :to="header">
                <button v-if="state.enabled" type="button" class="yandex-studio-reset-btn"
                        title="Сбросить в ноль" @click.stop="engine.resetEqualizer()">Сброс</button>
            </Teleport>
            <div v-if="state.enabled" class="yandex-studio-eq-root">
                <div class="yandex-studio-preamp-row">
                    <div class="yandex-studio-preamp-head">
                        <span class="yandex-studio-preamp-title">Предусиление</span>
                        <span class="yandex-studio-preamp-val">{{ engine.formatDb(state.preampDb) }}</span>
                    </div>
                    <GainControl label="Предусиление" :range="engine.preampRange" :gain="state.preampDb"
                                 :db="engine.formatDb(state.preampDb)" @change="engine.setPreamp($event)" />
                    <div class="yandex-studio-protection-status">{{ protection }}</div>
                </div>
                <div class="yandex-studio-bands-scroll" :class="{ 'au-muted': !state.bandsEnabled }">
                    <div class="yandex-studio-bands-track">
                        <GainControl v-for="(label, index) in engine.labels" :key="index" :band="index" :range="engine.bandRange"
                                     :gain="state.bands[index]" :db="engine.formatDb(state.bands[index])" :label="label"
                                     @change="engine.setBand(index, $event)" />
                    </div>
                </div>
                <PresetPicker :state="state" :engine="engine" />
                <div class="yandex-studio-dynamics-panel">
                    <div class="yandex-studio-dynamics-toggles">
                        <AppSwitch class="yandex-opt-bands" label="Полосы" :model-value="state.bandsEnabled"
                                   @update:model-value="engine.setBandsEnabled($event)" />
                        <AppSwitch class="yandex-opt-dynamics" label="Защита от перегруза" :model-value="state.dynamicsEnabled"
                                   @update:model-value="engine.setDynamicsEnabled($event)" />
                    </div>
                    <div class="yandex-studio-audio-help">Защита приглушает пики громкости. Чтобы сбросить одну полосу, нажмите на неё правой кнопкой мыши.</div>
                </div>
            </div>
        </div>
    </div>
</template>
