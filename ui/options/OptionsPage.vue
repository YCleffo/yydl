<script setup>
import AppBrand from "../components/AppBrand.vue";
import AppButton from "../components/AppButton.vue";
import AppIcon from "../components/AppIcon.vue";
import AppNumber from "../components/AppNumber.vue";
import AppSelect from "../components/AppSelect.vue";
import AppSwitch from "../components/AppSwitch.vue";
import { coverOptions, qualityOptions } from "../components/choices.js";
import FolderField from "./FolderField.vue";
import TrackExample from "./TrackExample.vue";
import { useOptions, preferences, sizes } from "./useOptions.js";

const { loading, saving, saved, error, fields, original, validation, dirty, read, save, discard } = useOptions(chrome.storage);
const covers = coverOptions(sizes);
const version = chrome.runtime.getManifest().version;
</script>

<template>
    <div class="au settings-page">
        <header class="settings-head">
            <AppBrand />
            <span class="version">v{{ version }}</span>
        </header>
        <main class="settings-shell">
            <div class="settings-title">
                <h1>Настройки</h1>
                <div v-if="original" class="save-group">
                    <span v-if="saved && !dirty" class="saved-state" role="status"><AppIcon name="check" /> Сохранено</span>
                    <AppButton v-if="dirty" variant="plain" :disabled="saving" @click="discard">Отменить</AppButton>
                    <AppButton type="submit" form="settingsForm" variant="accent" :busy="saving" :disabled="!dirty || !!validation">
                        {{ saving ? "Сохраняем…" : "Сохранить" }}
                    </AppButton>
                </div>
            </div>
            <p v-if="loading" role="status">Загружаем настройки…</p>
            <div v-if="error" class="save-error" role="alert">
                <p class="au-alert">{{ error }}</p>
                <AppButton v-if="!original" icon="reset" @click="read">Повторить</AppButton>
            </div>
            <form v-if="original" id="settingsForm" @submit.prevent="save">
                <fieldset class="settings-grid" :disabled="saving">
                    <div class="settings-main">
                        <section class="setting-block">
                            <h2><AppIcon name="note" :size="21" /> Яндекс Музыка</h2>
                            <div class="settings-pair">
                                <AppSelect id="audioQuality" v-model="fields.audioQuality" label="Качество звука" :options="qualityOptions" />
                                <AppSelect id="coverResolution" v-model="fields.coverQuality" label="Размер обложки" :options="covers" />
                            </div>
                            <AppSwitch id="aiSuspicion" v-model="fields.aiSuspicion" class="separated"
                                       label="Пропускать треки ИИ" hint="Ставит дизлайк и переключает на следующий трек." />
                        </section>
                        <section class="setting-block">
                            <h2><AppIcon name="download" :size="21" /> Загрузки</h2>
                            <FolderField v-model="fields.downloadFolder" :validation="validation" />
                            <AppSwitch id="numberingTracks" v-model="fields.numberingTracks" class="separated"
                                       label="Нумеровать треки в альбомах" hint="Добавляет номер трека в начало имени файла." />
                            <AppNumber id="downloadCount" v-model="fields.downloadCount" :max="8" class="separated" label="Одновременных загрузок" />
                        </section>
                        <section v-if="preferences.length" class="setting-block">
                            <h2><AppIcon name="video" :size="21" /> Качество видео</h2>
                            <div class="settings-pair">
                                <AppSelect v-for="config in preferences" :id="config.key" :key="config.key"
                                           v-model="fields[config.key]" :options="config.options" :label="config.name" />
                            </div>
                            <p class="au-hint">Применится при следующем открытии страницы с видео.</p>
                        </section>
                    </div>
                    <TrackExample :settings="fields" />
                </fieldset>
            </form>
        </main>
    </div>
</template>
