<script setup>
import { useTemplateRef, watch } from "vue";
import AppButton from "../../components/AppButton.vue";
import GeneralSettings from "./GeneralSettings.vue";
import DownloadHistory from "./DownloadHistory.vue";
import WallpaperSettings from "./WallpaperSettings.vue";
import { useSettings } from "./useSettings.js";
import { useNavigation, tabs } from "./useNavigation.js";

const { host, initialPage } = defineProps({ host: { type: Object, required: true }, initialPage: Object });
const emit = defineEmits(["close"]);
const close = () => emit("close");
const card = useTemplateRef("card");
const content = useTemplateRef("content");
const {
    settings, save, changeScreen, saving, failed, reload, busy, action,
    screens, screensFailed, readScreens, account, authFailed, readAuth,
} = useSettings(host);
const { current, screen, visit, snapshot } = useNavigation(host.bridge, screens, card, content, close, initialPage);
if (initialPage?.scroll) {
    // Restoring before the IPC snapshot arrives would clamp the scroll to zero.
    watch(settings, () => {
        if (content.value && current.value.tab === initialPage.tab) content.value.scrollTop = initialPage.scroll;
    }, { once: true, flush: "post" });
}
defineExpose({ snapshot });

function equalizer() {
    const toggle = host.equalizer();
    if (!toggle) return host.notify("Эквалайзер пока не загрузился", true);
    close();
    toggle();
}
</script>

<template>
    <section ref="card" class="au appya-page appya-settings-page" aria-label="Настройки AppYa" tabindex="-1" @keydown.stop>
        <div class="appya-page-wrap">
            <header class="appya-page-head">
                <h1>Настройки AppYa</h1>
                <span v-if="saving" role="status" class="au-hint">Сохраняем…</span>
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
    </section>
</template>
