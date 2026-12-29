<script setup>
import { onMounted, ref } from "vue";
import AppButton from "../components/AppButton.vue";
import AppSelect from "../components/AppSelect.vue";
import { preferenceValue, videoPreferences } from "../components/choices.js";

const { popup } = defineProps({ popup: { type: Object, required: true } });
const preferences = videoPreferences(globalThis.appYaCore.sources.list());
const values = ref({});
const saving = ref("");
const loaded = ref(false);
const error = ref("");

onMounted(async () => {
    try {
        const stored = await chrome.storage.local.get(preferences.map(item => item.key));
        for (const config of preferences) values.value[config.key] = preferenceValue(config, stored[config.key]);
        loaded.value = true;
    } catch { error.value = "Не удалось получить настройки."; }
});

async function select(config, value) {
    const old = values.value[config.key];
    saving.value = config.key;
    values.value[config.key] = value;
    error.value = "";
    try {
        await popup.savePreference(config, value);
    } catch {
        values.value[config.key] = old;
        error.value = "Не удалось сохранить качество.";
    } finally { saving.value = ""; }
}

async function openOptions() {
    try {
        await chrome.runtime.openOptionsPage();
    } catch { error.value = "Не удалось открыть настройки расширения."; }
}
</script>

<template>
    <section id="settingsView" class="quick-settings">
        <h2>Качество по умолчанию</h2>
        <template v-if="loaded">
            <AppSelect v-for="item in preferences" :key="item.key" :label="item.name" :options="item.options"
                       :disabled="!!saving" :model-value="values[item.key]" @update:model-value="select(item, $event)" />
            <p class="au-hint">Изменения сохраняются автоматически.</p>
        </template>
        <p v-if="error" role="alert" class="au-alert">{{ error }}</p>
        <AppButton id="siteOptions" icon="external" @click="openOptions">Все настройки</AppButton>
    </section>
</template>
