<script setup>
import { useTemplateRef } from "vue";
import AppBrand from "../../components/AppBrand.vue";
import AppButton from "../../components/AppButton.vue";
import GeneralSettings from "./GeneralSettings.vue";
import DownloadHistory from "./DownloadHistory.vue";
import WallpaperSettings from "./WallpaperSettings.vue";
import { useSettings } from "./useSettings.js";
import { useNavigation, tabs } from "./useNavigation.js";

const { host } = defineProps({ host: { type: Object, required: true } });
const emit = defineEmits(["close"]);
const close = () => emit("close");
const card = useTemplateRef("card");
const content = useTemplateRef("content");
const {
    settings, save, changeScreen, saving, failed, reload, busy, action,
    screens, screensFailed, readScreens, account, authFailed, readAuth,
} = useSettings(host);
const { current, screen, visit, step, canBack, canForward } = useNavigation(host.bridge, screens, card, content, close);

function equalizer() {
    const toggle = host.equalizer();
    if (!toggle) return host.notify("Эквалайзер пока не загрузился", true);
    close();
    toggle();
}
</script>

<template>
    <div class="au appYa-modal-overlay" @click.self="close" @keydown.stop>
        <div ref="card" class="appYa-modal-card" role="dialog" aria-modal="true" aria-label="Настройки AppYa" tabindex="-1">
            <header class="appYa-modal-header">
                <AppBrand title="AppYa" />
                <span v-if="saving" role="status" class="au-hint">Сохраняем…</span>
                <div class="appYa-steps">
                    <AppButton id="appya-step-back" variant="plain" icon="back" title="Назад" aria-label="Назад"
                               :disabled="!canBack" @click="step(-1)" />
                    <AppButton id="appya-step-forward" variant="plain" icon="forward" title="Вперёд" aria-label="Вперёд"
                               :disabled="!canForward" @click="step(1)" />
                </div>
                <AppButton class="appYa-modal-close" variant="plain" icon="close" title="Закрыть" aria-label="Закрыть" @click="close" />
            </header>
            <div class="appYa-tabs" role="group" aria-label="Разделы настроек">
                <AppButton v-for="tab in tabs" :id="tab.id" :key="tab.name" :icon="tab.icon"
                           :aria-pressed="current.tab === tab.name" @click="visit(tab.name)">{{ tab.label }}</AppButton>
            </div>
            <div ref="content" class="appYa-settings-content">
                <DownloadHistory :active="current.tab === 'downloads'" :host="host" />
                <div v-if="!settings && current.tab !== 'downloads'" class="appYa-empty" role="status">
                    <p>{{ failed ? "Не удалось получить настройки" : "Загружаем настройки…" }}</p>
                    <AppButton v-if="failed" icon="reset" @click="reload">Повторить</AppButton>
                </div>
                <template v-if="settings">
                    <GeneralSettings :hidden="current.tab !== 'general'" :settings="settings"
                                     :read-interfaces="host.bridge.lyricsInterfaces" :account="account" :auth-failed="authFailed" :busy="busy" @auth-retry="readAuth"
                                     @action="action" @save="save" @equalizer="equalizer" />
                    <WallpaperSettings :hidden="current.tab !== 'screens'" :settings="settings" :screens="screens"
                                       :screen="screen" :failed="screensFailed" :busy="busy" @retry="readScreens"
                                       @identify="action('identify')" @select="visit('screens', $event)"
                                       @save="save" @change="changeScreen" />
                </template>
            </div>
        </div>
    </div>
</template>
