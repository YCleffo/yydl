<script setup>
import { computed, onMounted, ref } from "vue";
import AppButton from "../../components/AppButton.vue";
import AppIcon from "../../components/AppIcon.vue";
import AppNumber from "../../components/AppNumber.vue";
import AppSelect from "../../components/AppSelect.vue";
import AppSwitch from "../../components/AppSwitch.vue";
import { coverOptions, qualityOptions } from "../../components/choices.js";

const { settings, account, readInterfaces } = defineProps({
    settings: { type: Object, required: true },
    account: Object,
    readInterfaces: Function,
    authFailed: Boolean,
    busy: String,
});
defineEmits(["auth-retry", "action", "save", "equalizer"]);
const covers = coverOptions(["100", "200", "400", "600", "800", "1000"]);
const quality = computed(() => globalThis.appYaYandexDownload.audioQuality(settings.audioQuality));
const deepModes = [{ value: "manual", label: "Вручную" }, { value: "auto", label: "Автоматически" },
    { value: "max", label: "Максимальное качество" }];
const recognitionModes = [{ value: "accurate", label: "Точный" }, { value: "fast", label: "Быстрый" }];
const adapters = ref([]);
onMounted(async () => {
    try { adapters.value = await readInterfaces?.() || []; } catch { /* offline */ }
});
const proxy = computed(() => ["http", "socks5"].includes(settings.lyricsRoute));
const routes = computed(() => {
    const options = [{ value: "", label: "Не повторять" },
        ...adapters.value.map(name => ({ value: "interface:" + name, label: name })),
        { value: "socks5", label: "Локальный SOCKS5" }, { value: "http", label: "Локальный HTTP-прокси" }];
    const value = settings.lyricsRoute;
    if (value?.startsWith("interface:") && !options.some(item => item.value === value))
        options.push({ value, label: value.slice(10) + " (недоступно)", disabled: true });
    return options;
});
const status = computed(() => !account ? "Проверяем вход…" : account.source === "session" ? "Вход через Яндекс Музыку"
    : account.authorized ? "Вход через AppYa" : "Нет авторизации");
</script>

<template>
    <div class="appYa-general">
        <div class="appYa-setting-row appYa-account">
            <AppIcon name="user" :size="20" />
            <span class="au-label">{{ authFailed ? "Не удалось проверить вход" : status }}</span>
            <AppButton v-if="authFailed" icon="reset" @click="$emit('auth-retry')">Повторить</AppButton>
            <template v-else-if="account && account.source !== 'session'">
                <AppButton v-if="account.authorized" id="appya-logout-btn" :disabled="!!busy" :busy="busy === 'logout'"
                           variant="danger" @click="$emit('action', 'logout')">Выйти из AppYa</AppButton>
                <AppButton v-else id="appya-login-btn" variant="accent" :disabled="!!busy" :busy="busy === 'login'"
                           @click="$emit('action', 'login')">Войти</AppButton>
            </template>
            <AppIcon v-else-if="account" class="appYa-online" name="check" />
        </div>
        <section class="appYa-section">
            <div class="appYa-setting-row">
                <h2><AppIcon name="note" :size="21" /> Звук и обложка</h2>
                <AppButton id="appya-equalizer-btn" icon="sliders" @click="$emit('equalizer')">Эквалайзер</AppButton>
            </div>
            <div class="appYa-settings-pair">
                <AppSelect id="appya-quality-select" label="Качество звука" :options="qualityOptions" :model-value="quality"
                           @update:model-value="$emit('save', { audioQuality: $event })" />
                <AppSelect id="appya-cover-select" label="Размер обложки" :options="covers" :model-value="settings.coverQuality"
                           @update:model-value="$emit('save', { coverQuality: $event })" />
            </div>
        </section>
        <section class="appYa-section">
            <h2><AppIcon name="lyrics" :size="21" /> Тексты песен</h2>
            <AppSwitch id="appya-lyrics-check" label="Искать недостающие тексты" :model-value="settings.externalLyrics !== false"
                       hint="Если Яндекс не дал текст, искать слова и метки по названию и исполнителю в интернет-каталогах."
                       @update:model-value="$emit('save', { externalLyrics: $event })" />
            <div v-if="settings.externalLyrics !== false" class="appYa-setting-row">
                <div>
                    <span class="au-label">Повторить запрос при сбое</span>
                    <p v-if="proxy" class="au-hint">Используется уже запущенный прокси на этом компьютере (127.0.0.1). Только для поиска текстов.</p>
                    <p v-else class="au-hint">Выбранная сеть используется только для повторного поиска текста. Сайт может увидеть ваш IP вне VPN.</p>
                </div>
                <AppSelect id="appya-lyrics-route" label="Резервное подключение" :options="routes"
                           :model-value="settings.lyricsRoute || ''"
                           @update:model-value="$emit('save', { lyricsRoute: $event })" />
            </div>
            <AppNumber v-if="proxy && settings.externalLyrics !== false" id="appya-lyrics-proxy-port"
                       label="Порт локального прокси" :min="1" :max="65535" :model-value="settings.lyricsProxyPort || 1080"
                       @update:model-value="$emit('save', { lyricsProxyPort: $event })" />
            <p v-if="settings.lyricsLite" class="au-hint">AppYa Lite · Для текста без времени откройте «Уточнить» и нажимайте на строки в такт песне.</p>
            <template v-else>
                <AppSwitch id="appya-asr-model" label="Синхронизация и анализ записи" :disabled="settings.externalLyrics === false"
                           :model-value="settings.lyricsAnalysis !== false"
                           hint="AppYa показывает текст Яндекса сразу. Для строк без времени анализирует вокал и готовит очередь в фоне. Звук остаётся на компьютере."
                           @update:model-value="$emit('save', { lyricsAnalysis: $event })" />
                <div class="appYa-setting-row">
                    <div>
                        <span class="au-label">Авторасшифровка</span>
                        <p class="au-hint">Если текст не найден, точный режим приглушает фон и сверяет повторы. Быстрый режим меньше нагружает процессор.</p>
                    </div>
                    <AppSelect id="appya-lyrics-mode" label="Режим" :options="recognitionModes"
                               :disabled="settings.externalLyrics === false || settings.lyricsAnalysis === false"
                               :model-value="settings.lyricsMode || 'accurate'"
                               @update:model-value="$emit('save', { lyricsMode: $event })" />
                </div>
                <div class="appYa-setting-row">
                    <div>
                        <span class="au-label">Глубокий анализ</span>
                        <p class="au-hint">{{ settings.lyricsDeepMode === "max"
                            ? "Проверять текущий и следующие треки в фоне при наличии ресурсов. Модели займут до 2,4 ГБ."
                            : settings.lyricsDeepMode === "auto" ? "Запускать при отсутствии текста или неполной расшифровке. Модели займут до 2,4 ГБ."
                                : "Запуск из меню «Источники». Готовые расшифровки сохраняются на компьютере." }}</p>
                    </div>
                    <AppSelect id="appya-deep-mode" label="Запуск" :options="deepModes"
                               :disabled="settings.externalLyrics === false || settings.lyricsAnalysis === false"
                               :model-value="settings.lyricsDeepMode || 'manual'"
                               @update:model-value="$emit('save', { lyricsDeepMode: $event })" />
                </div>
                <AppSwitch id="appya-lyrics-before-play" label="Готовить текст до старта"
                           :disabled="settings.externalLyrics === false || settings.lyricsAnalysis === false"
                           :model-value="settings.lyricsBeforePlay !== false"
                           hint="Пока идёт поиск текста, плеер молчит. Если есть полная запись, AppYa заранее сверит метки с вокалом. Затем громкость плавно нарастёт."
                           @update:model-value="$emit('save', { lyricsBeforePlay: $event })" />
            </template>
        </section>
        <section class="appYa-section">
            <h2><AppIcon name="download" :size="21" /> Загрузки</h2>
            <div class="appYa-setting-row">
                <div>
                    <span class="au-label">Папка для скачивания</span>
                    <p id="appya-folder-display" class="au-hint">{{ settings.downloadFolder || "Папка «Музыка»" }}</p>
                </div>
                <AppButton id="appya-choose-folder-btn" icon="folder" :disabled="!!busy" :busy="busy === 'folder'"
                           @click="$emit('action', 'folder')">Выбрать</AppButton>
            </div>
            <AppSwitch id="appya-numbering-check" label="Нумеровать треки в альбомах"
                       :model-value="settings.numberingTracks !== false" @update:model-value="$emit('save', { numberingTracks: $event })" />
            <AppNumber id="appya-concurrency-input" label="Одновременных загрузок" :max="16" :model-value="settings.downloadCount || 4"
                       @update:model-value="$emit('save', { downloadCount: $event })" />
        </section>
    </div>
</template>
