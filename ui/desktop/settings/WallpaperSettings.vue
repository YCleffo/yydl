<script setup>
import { computed, ref, watch } from "vue";
import AppButton from "../../components/AppButton.vue";
import AppIcon from "../../components/AppIcon.vue";
import AppSelect from "../../components/AppSelect.vue";
import AppSlider from "../../components/AppSlider.vue";
import AppSwitch from "../../components/AppSwitch.vue";
import { optionsOf } from "../../components/choices.js";
import ClockPreview from "./ClockPreview.vue";

const { settings, screen } = defineProps({
    settings: { type: Object, required: true },
    screens: { type: Array, required: true },
    screen: Object,
    failed: Boolean,
    busy: String,
});
const emit = defineEmits(["change", "select", "identify", "retry", "save"]);
const modes = { player: "Плеер", clock: "Часы и очередь", off: "Выключено" };
const views = optionsOf(Object.entries(modes));
const positions = optionsOf([
    ["center", "Над очередью"], ["below", "Под очередью"], ["bottom-right", "Справа внизу"],
    ["bottom-left", "Слева внизу"], ["top-right", "Справа вверху"], ["top-left", "Слева вверху"],
]);
const backgrounds = optionsOf([
    ["liquid", "Жидкий свет"], ["aurora", "Северное сияние"], ["prism", "Призма"],
    ["bokeh", "Боке"], ["classic", "Размытая обложка"],
]);
const animations = optionsOf([["wave", "Волна"], ["pulse", "Пульс"], ["drift", "Плавный фон"], ["static", "Статика"]]);
const rates = [15, 30, 60].map(value => ({ value, label: value + " FPS" }));
const clock = [
    ["time", "Время"], ["seconds", "Секунды", "time"], ["source", "Источник"], ["date", "Дата"],
    ["queue", "Очередь треков"], ["likes", "Сердечки в очереди", "queue"], ["portrait", "Фото исполнителя"],
];
const player = [
    ["lyrics", "Текст песни"], ["countdown", "Отсчёт до первой строки", "lyrics"],
    ["interactiveLyrics", "Прокрутка и перемотка по строкам", "lyrics"],
    ["progress", "Прогресс трека"], ["listeners", "Число слушателей"],
];

const config = item => settings.wallpaperScreens?.find(entry => entry.id === item.id) || item;
const values = computed(() => screen && config(screen));
const isClock = computed(() => values.value?.view === "clock");
const weight = ref();
watch(() => [screen?.id, values.value?.clockWeight], () => { weight.value = values.value?.clockWeight; }, { immediate: true });

function change(name, value) {
    if (screen) emit("change", screen, name, value);
}
</script>

<template>
    <div class="appYa-wallpaper-panel">
        <div class="appYa-setting-row">
            <AppSwitch id="appya-wallpaper-check" label="Живые обои" :model-value="!!settings.wallpaper"
                       @update:model-value="$emit('save', { wallpaper: $event })" />
            <AppButton id="appya-wallpaper-identify" icon="screen" :disabled="!screens.length || !!busy"
                       :busy="busy === 'identify'" @click="$emit('identify')">Показать номера</AppButton>
        </div>
        <div v-if="failed || !screens.length" role="status" class="appYa-empty">
            <p>{{ failed ? "Не удалось получить список экранов" : "Нет доступных экранов" }}</p>
            <AppButton icon="reset" @click="$emit('retry')">Обновить</AppButton>
        </div>
        <div v-else id="appya-wallpaper-screen" role="group" aria-label="Экран">
            <AppButton v-for="item in screens" :key="item.id" :aria-pressed="item.id === screen?.id"
                       :title="item.label" @click="$emit('select', item.id)">
                <span>Экран {{ item.number }}{{ item.number === 1 ? " · Основной" : "" }}</span>
                <span class="au-hint">{{ item.width }} × {{ item.height }} · {{ modes[config(item).view] }}</span>
            </AppButton>
        </div>
        <template v-if="values">
            <AppSelect name="view" label="Режим экрана" :options="views" :model-value="values.view"
                       @update:model-value="change('view', $event)" />
            <template v-if="values.view !== 'off'">
                <section :id="isClock ? 'appya-wallpaper-clock' : 'appya-wallpaper-player'" class="appYa-section">
                    <h2><AppIcon :name="isClock ? 'queue' : 'note'" :size="21" /> {{ modes[values.view] }}</h2>
                    <div v-if="isClock" class="appYa-settings-pair appYa-clock-layout">
                        <div>
                            <AppSelect name="clockPosition" label="Положение часов" :options="positions" :model-value="values.clockPosition"
                                       @update:model-value="change('clockPosition', $event)" />
                            <AppSlider name="clockWeight" label="Толщина цифр" :min="200" :max="700" :step="100"
                                       :disabled="!values.time" :model-value="values.clockWeight" @preview="weight = $event"
                                       @update:model-value="change('clockWeight', $event)" />
                        </div>
                        <ClockPreview :values="values" :weight="weight" />
                    </div>
                    <div class="appYa-settings-pair">
                        <AppSwitch v-for="[key, label, parent] in (isClock ? clock : player)" :key="key" :name="key"
                                   :label="label" :model-value="values[key]" :disabled="!!parent && !values[parent]"
                                   @update:model-value="change(key, $event)" />
                    </div>
                </section>
                <section id="appya-wallpaper-background" class="appYa-section">
                    <h2><AppIcon name="image" :size="21" /> Фон и движение</h2>
                    <div class="appYa-settings-pair">
                        <AppSelect name="background" label="Стиль фона" :options="backgrounds" :model-value="values.background"
                                   @update:model-value="change('background', $event)" />
                        <AppSelect name="animation" label="Анимация" :options="animations" :model-value="values.animation"
                                   @update:model-value="change('animation', $event)" />
                        <AppSelect v-if="values.animation !== 'static'" id="appya-wallpaper-fps" name="fps" label="Частота кадров"
                                   :model-value="values.fps" :options="rates" @update:model-value="change('fps', $event)" />
                        <AppSlider name="blur" label="Размытие" :max="15" unit=" / 15" :model-value="values.blur"
                                   @update:model-value="change('blur', $event)" />
                        <AppSlider v-if="isClock && values.portrait" id="appya-wallpaper-shade" name="shade" label="Затемнение фото"
                                   :max="100" unit="%" :model-value="values.shade" @update:model-value="change('shade', $event)" />
                    </div>
                </section>
            </template>
        </template>
        <AppSwitch id="appya-wallpaper-pause" label="Приостанавливать анимацию, когда экран закрыт окном"
                   :model-value="settings.wallpaperAutoPause !== false" @update:model-value="$emit('save', { wallpaperAutoPause: $event })" />
    </div>
</template>
