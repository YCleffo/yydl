<script setup>
import { computed, nextTick } from "vue";
import AppBrand from "../components/AppBrand.vue";
import AppButton from "../components/AppButton.vue";
import AppIcon from "../components/AppIcon.vue";
import AppSelect from "../components/AppSelect.vue";
import MediaPreview from "./MediaPreview.vue";
import TransferActions from "./TransferActions.vue";
import QuickSettings from "./QuickSettings.vue";
import QueueView from "./QueueView.vue";
import { surfaceLabel } from "./presentation.js";

const { popup } = defineProps({ popup: { type: Object, required: true } });
const { state, config, site, choices, selected } = popup;
const sites = globalThis.appYaCore.sources.list();
const entity = computed(() => state.context?.entity);
const thumbnail = computed(() => entity.value?.bestThumbnail);
const source = computed(() => site.value?.name || state.site || "");
const empty = computed(() => state.context?.videoId && config.value.detectedMessage ||
    config.value.emptyMessage || "На этой странице медиа пока не обнаружено.");

async function showSettings(visible) {
    state.settings = visible;
    await nextTick();
    document.getElementById(visible ? "homeButton" : "settingsButton")?.focus({ preventScroll: true });
}
</script>

<template>
    <main id="popup" class="au popup" :data-state="state.phase">
        <header class="popup-head">
            <h1><AppBrand /></h1>
            <span v-if="state.settings" class="source-badge">Настройки</span>
            <span v-else id="sourceBadge" class="source-badge" :data-source="state.site">
                {{ source || (state.phase === "loading" ? "Определяем сайт" : "Нет источника") }}
            </span>
            <AppButton v-if="state.settings" id="homeButton" icon="back" variant="plain" aria-label="Назад"
                       title="Назад" @click="showSettings(false)" />
            <AppButton v-else id="settingsButton" icon="sliders" variant="plain" aria-label="Настройки"
                       title="Настройки" @click="showSettings(true)" />
        </header>
        <QuickSettings v-if="state.settings" :popup="popup" />
        <section id="mainView" :hidden="state.settings" class="media-view">
            <p v-if="state.phase === 'loading'" class="empty" role="status">Загружаем текущую страницу…</p>
            <template v-else-if="state.phase === 'unsupported'">
                <div class="empty">
                    <AppIcon name="logo" :size="32" />
                    <p>На этой странице AppYa пока ничего не обнаружил.</p>
                </div>
                <p class="au-hint">Поддерживаемые сайты</p>
                <ul class="supported-list">
                    <li v-for="item in sites" :key="item.id" :data-source="item.id">{{ item.name || item.label || item.id }}</li>
                </ul>
            </template>
            <template v-else-if="state.phase === 'error'">
                <p class="empty" role="alert">Не удалось получить данные страницы. Обновите вкладку и повторите попытку.</p>
                <AppButton icon="reset" @click="popup.refresh">Повторить</AppButton>
            </template>
            <template v-else-if="state.context">
                <MediaPreview v-if="entity" :entity="entity" :source="source" :surface="surfaceLabel(entity, config)" />
                <p v-else class="empty" role="status">{{ empty }}</p>
                <AppSelect v-if="choices?.options.length" :label="choices.title" class="quality-select"
                           :model-value="selected" :options="choices.options" @update:model-value="popup.selectFormat" />
                <p v-else-if="choices?.message" class="au-hint" role="status">{{ choices.message }}</p>
                <p v-if="thumbnail && choices?.showSize" class="au-hint thumb-size">
                    <AppIcon name="image" :size="15" /> Обложка {{ thumbnail.width }} × {{ thumbnail.height }}
                </p>
                <TransferActions :popup="popup" />
            </template>
        </section>
        <QueueView :popup="popup" />
    </main>
</template>
