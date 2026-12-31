<script setup>
import { computed, provide, useId, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import AppButton from "../components/AppButton.vue";
import AppSwitch from "../components/AppSwitch.vue";
import SoundControl from "./SoundControl.vue";
import GainControl from "./GainControl.vue";
import PresetPicker from "./PresetPicker.vue";

const { engine, standalone, hasQuality } = defineProps({
    engine: { type: Object, required: true },
    standalone: Boolean,
    hasQuality: Boolean,
});
const emit = defineEmits(["close", "page"]);
const dialog = useTemplateRef("dialog");
const read = () => ({
    ...engine.getSettingsSnapshot(),
    preset: engine.getPresetName(),
    presets: engine.presets,
});
engine.connectTransport?.();
const state = shallowRef(read());
const tab = ref("eq");
const tabs = { general: "Общее", eq: "Эквалайзер", volume: "Громкость", mix: "Сведение" };
if (hasQuality) tabs.quality = "Качество";
function selectTab(key) {
    tab.value = key;
    emit("page", key);
    const panel = dialog.value.closest("[data-appya-sound-panel]") || dialog.value;
    panel.scrollTop = 0;
    meters.value = engine.getMeters();
    protection.value = engine.getProtectionLabel();
}
const general = [
    ["echo", "Эхо"], ["chorus", "Хорус"], ["speed", "Скорость"],
    ["reverb", "Реверберация"], ["bass", "Бас"], ["tempo", "Темп"],
    ["flanger", "Флэнжер"], ["width", "Стереобаза"], ["pitch", "Тональность"],
];
const modes = { off: "Выкл.", peak: "По амплитуде", replay: "ReplayGain" };
const transitions = { none: "Без наложения", gap: "Пауза", cross: "Сведение" };
const sources = { peak: "По пику", tag: "Из тегов", scan: "Анализ", default: "По умолчанию" };
const sound = computed(() => state.value.sound);
provide("studio", { engine, sound });
const meters = shallowRef(engine.getMeters());
const response = shallowRef(engine.getCurve());
const preamp = shallowRef(engine.getAudioProtectionStatus());
const gradient = "appya-eq-" + useId();
const abscissas = response.value.map((_, i) => (i * 1000 / (response.value.length - 1)).toFixed(2) + ",");
const line = computed(() => response.value.map((db, i) => abscissas[i] + (50 - db * 3).toFixed(2)).join(" "));
const blockAuto = computed(() => !sound.value.mixing || !sound.value.autoNext || sound.value.pauseNext);
const manual = computed(() => !sound.value.mixing || !sound.value.manualCross);
const origin = computed(() => sources[meters.value.origin] || "Ожидание сигнала");
const master = computed(() => Number.isFinite(meters.value.masterDb) ? engine.formatDb(meters.value.masterDb) : "Без звука");
// A stroke writes one transaction per display frame. Interpolate skipped
// band centres on quick moves, including right-to-left and backtracking.
const cursor = shallowRef(null);
const stroke = new Map();
const lastBand = computed(() => engine.frequencies.filter(hz => hz < meters.value.rate / 2).length - 1);
let pointer, last, frame, chartBox, pendingCursor;
function paintBands() {
    if (frame != null) cancelAnimationFrame(frame);
    frame = null;
    chartBox = null;
    // Publish the cursor and the gains together so Vue paints once per frame.
    cursor.value = pendingCursor;
    if (stroke.size) engine.setBands(stroke);
    stroke.clear();
}
function point(event, box) {
    const index = Math.max(0, Math.min(lastBand.value, Math.round(19 * (event.clientX - box.left) / box.width)));
    const gain = Math.max(-15, Math.min(15, Math.round((50 - 100 * (event.clientY - box.top) / box.height) / 3 * 20) / 20));
    return { index, gain };
}
function trace(event) {
    if (pointer != null && event.pointerId !== pointer) return;
    // Reuse geometry only within one frame. A resize or scroll during a
    // stroke takes effect on the next frame, without a forced layout per move.
    chartBox ??= event.currentTarget.getBoundingClientRect();
    const { index, gain } = point(event, chartBox);
    frame ??= requestAnimationFrame(paintBands);
    if (pendingCursor?.index !== index || pendingCursor.gain !== gain) pendingCursor = { index, gain };
    if (pointer == null) return;
    if (last && last.index !== index) {
        const step = Math.sign(index - last.index);
        for (let i = last.index + step; i !== index; i += step) {
            const t = (i - last.index) / (index - last.index);
            stroke.set(i, Math.round(20 * (last.gain + t * (gain - last.gain))) / 20);
        }
    }
    stroke.set(index, gain);
    last = pendingCursor;
}
function leave() {
    if (pointer == null) pendingCursor = cursor.value = null;
}
function draw(event) {
    if (event.button !== 0 || pointer != null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    trace(event);
}
function finish(event) {
    if (event.pointerId !== pointer) return;
    if (event.type === "pointerup") trace(event);
    pointer = last = pendingCursor = null;
    paintBands();
}
function clearPoint(event) {
    if (pointer != null) return;
    leave();
    engine.setBand(point(event, event.currentTarget.getBoundingClientRect()).index, 0);
}
function reset() {
    engine.resetPage(tab.value);
}
const protection = ref(engine.getProtectionLabel());
const unsubscribe = engine.subscribe(kind => {
    const next = engine.getMeters();
    if (kind === "settings" || next.rate !== meters.value.rate) {
        state.value = read();
        response.value = engine.getCurve();
        preamp.value = engine.getAudioProtectionStatus();
    }
    if (tab.value === "volume" || kind === "settings" || next.rate !== meters.value.rate ||
        next.mode !== meters.value.mode || next.mixer !== meters.value.mixer) meters.value = next;
    if (tab.value === "eq") protection.value = engine.getProtectionLabel();
});

function closeOnEscape(event) {
    if (event.key === "Escape" && !event.defaultPrevented) emit("close");
}

onMounted(() => {
    if (standalone || document.activeElement?.matches?.(":focus-visible")) {
        dialog.value.querySelector(".appya-vibe-settings-close")?.focus?.({ preventScroll: true });
    }
    if (standalone) document.addEventListener("keydown", closeOnEscape);
});
onBeforeUnmount(() => {
    unsubscribe();
    paintBands();
    if (standalone) document.removeEventListener("keydown", closeOnEscape);
});
</script>

<template>
    <div class="au appya-vibe-settings-overlay" @click.self="$emit('close')">
        <div ref="dialog" class="appya-vibe-settings-dialog" :role="standalone ? 'dialog' : 'group'"
             :aria-modal="standalone || undefined" aria-label="Настройки звука AppYa">
            <header class="appya-vibe-settings-header">
                <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2.4">
                    <path d="M2 10v4m5-9v14m5-17v20m5-15v10m5-8v6" />
                </svg>
                <h2>Настройки звука</h2>
                <AppButton icon="close" class="appya-vibe-settings-close" aria-label="Закрыть настройки звука" @click="$emit('close')" />
            </header>
            <div class="yandex-studio-eq-root">
                <div class="ya-studio-nav">
                    <nav class="ya-segments" aria-label="Разделы настроек звука">
                        <button v-for="(label, key) in tabs" :key="key" type="button" :data-page="key"
                                :aria-pressed="tab === key" @click="selectTab(key)">{{ label }}</button>
                    </nav>
                    <AppButton v-if="tab !== 'quality'" class="yandex-studio-reset-btn" variant="plain" icon="reset"
                               title="Сбросить текущую вкладку" @click="reset">Сброс</AppButton>
                </div>
                <template v-if="tab === 'eq'">
                    <section class="ya-eq-chart">
                        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img"
                             aria-label="Частотная характеристика полос. Проведите по графику для настройки, правой кнопкой сбросьте полосу"
                             @pointerdown.prevent.stop="draw" @pointermove="trace" @pointerup.stop="finish"
                             @pointercancel="finish" @lostpointercapture="finish" @pointerleave="leave"
                             @contextmenu.prevent.stop="clearPoint">
                            <defs>
                                <linearGradient :id="gradient" x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
                                    <stop offset="0" stop-color="currentColor" stop-opacity=".32" />
                                    <stop offset="1" stop-color="currentColor" stop-opacity=".015" />
                                </linearGradient>
                            </defs>
                            <path d="M0 5 H1000 M0 50 H1000 M0 95 H1000" class="ya-chart-grid" />
                            <path v-for="i in 20" :key="i" :d="'M' + (i - 1) * 1000 / 19 + ' 5v90'" class="ya-chart-grid" />
                            <polygon :points="'0,100 ' + line + ' 1000,100'" :fill="'url(#' + gradient + ')'" />
                            <polyline :points="line" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" fill="none" />
                            <circle v-for="(_, i) in engine.labels" :key="i" :cx="i * 1000 / 19" :cy="50 - response[i * 16] * 3"
                                    r="2.8" fill="currentColor" />
                            <path v-if="cursor" :d="'M' + cursor.index * 1000 / 19 + ' 0v100'" stroke="currentColor"
                                  stroke-opacity=".65" vector-effect="non-scaling-stroke" />
                        </svg>
                        <output v-if="cursor" :class="{ 'at-end': cursor.index < 10 }">{{ engine.frequencies[cursor.index] }} Гц · {{ engine.formatDb(cursor.gain) }}</output>
                        <div><span>+15 дБ</span><span>0 дБ</span><span>−15 дБ</span></div>
                    </section>
                    <div class="yandex-studio-bands-scroll">
                        <div class="yandex-studio-bands-track">
                            <GainControl v-for="(label, index) in engine.labels" :key="index" :band="index" :range="engine.bandRange"
                                         v-memo="[state.bands[index], state.bandsEnabled, meters.rate]"
                                         :class="{ 'au-muted': !state.bandsEnabled || engine.frequencies[index] >= meters.rate / 2 }"
                                         :gain="state.bands[index]" :db="engine.formatDb(state.bands[index])" :label="label"
                                         @change="engine.setBand(index, $event)" />
                            <GainControl v-memo="[state.preampDb]" label="Предусиление" :range="engine.preampRange" :gain="state.preampDb"
                                         :db="engine.formatDb(state.preampDb)" @change="engine.setPreamp($event)" />
                        </div>
                    </div>
                    <PresetPicker :state="state" :engine="engine" />
                    <section class="ya-panel">
                        <div class="ya-eq-switches">
                            <AppSwitch class="yandex-opt-bands" label="Полосы" :model-value="state.bandsEnabled"
                                       @update:model-value="engine.setBandsEnabled($event)" />
                            <SoundControl name="autoHeadroom" label="Запас по уровню" title="Автоматически уменьшать предусиление с учётом полос и потолка" />
                            <AppSwitch class="yandex-opt-dynamics" label="Защита от перегруза" :model-value="state.dynamicsEnabled"
                                       @update:model-value="engine.setDynamicsEnabled($event)" />
                        </div>
                        <div class="ya-studio-pair">
                            <div>
                                <b>Предусиление {{ engine.formatDb(preamp.effectivePreampDb) }}</b>
                                <p class="yandex-studio-protection-status">{{ protection }}</p>
                            </div>
                            <SoundControl name="ceiling" label="Потолок" :min="-6" :max="0" :step=".1" unit="дБ"
                                          :disabled="!state.dynamicsEnabled && !sound.autoHeadroom" />
                        </div>
                    </section>
                </template>
                <template v-else-if="tab === 'general'">
                    <section class="ya-panel ya-effects">
                        <SoundControl v-for="[name, label] of general" :key="name" :name="name" :label="label"
                                      :min="name === 'pitch' ? -12 : ['speed', 'tempo'].includes(name) ? 50 : 0"
                                      :max="name === 'pitch' ? 12 : ['speed', 'tempo'].includes(name) ? 150 : 100"
                                      :step="name === 'pitch' ? .1 : 1" :unit="name === 'pitch' ? 'полут.' : '%'"
                                      :disabled="meters.mode === 'fallback' && !['speed', 'tempo'].includes(name)" />
                    </section>
                    <div class="ya-studio-pair">
                        <section class="ya-panel">
                            <h3>Воспроизведение</h3>
                            <SoundControl name="fadePause" label="Плавная пауза и продолжение" />
                            <SoundControl name="fadeSeek" label="Затухание при перемотке" />
                        </section>
                        <section class="ya-panel">
                            <h3>Стерео</h3>
                            <SoundControl name="balance" label="Баланс" :min="-100" />
                            <SoundControl name="suppressVoice" label="Подавление голоса" hint="Убирает общий сигнал левого и правого каналов" />
                        </section>
                    </div>
                    <p class="ya-note">Правая кнопка мыши возвращает регулятор к исходному значению.</p>
                </template>
                <template v-else-if="tab === 'volume'">
                    <section class="ya-panel">
                        <div class="ya-studio-pair">
                            <div class="ya-control-list">
                                <SoundControl name="smooth" label="Плавное изменение громкости" />
                                <SoundControl name="logarithmic" label="Логарифмическая шкала" />
                                <SoundControl name="loudness" label="Тонкомпенсация" hint="Подъём баса и верхов при тихом звуке" />
                            </div>
                            <div class="ya-control-list">
                                <SoundControl name="master" label="Громкость AppYa" />
                                <div class="ya-meter">
                                    <i :style="{ width: Math.min(100, Math.max(0, (60 + (meters.peakDb ?? -60)) / .6)) + '%' }"></i>
                                </div>
                                <p class="ya-note">{{ master }} · Пик {{ meters.peakDb > -100 ? engine.formatDb(meters.peakDb) : '—' }}</p>
                            </div>
                        </div>
                    </section>
                    <section class="ya-panel">
                        <div class="ya-panel-title">
                            <h3>Нормализация</h3>
                            <div class="ya-segments">
                                <button v-for="(label, key) in modes" :key="key" type="button" :aria-pressed="sound.normalization === key"
                                        @click="engine.setSound('normalization', key)">{{ label }}</button>
                            </div>
                        </div>
                        <p v-if="sound.normalization === 'off'" class="ya-note">
                            По амплитуде выравнивает пики. ReplayGain учитывает воспринимаемую громкость трека.
                        </p>
                        <template v-else>
                            <p class="ya-note">{{ origin }} · Поправка {{ engine.formatDb(meters.normalizationDb) }}
                                <template v-if="meters.origin === 'scan' && meters.lufs != null"> · {{ meters.lufs.toFixed(1) }} LUFS</template>
                            </p>
                            <div v-if="sound.normalization === 'peak'" class="ya-effects">
                                <SoundControl name="target" label="Целевой уровень" :min="-20" :max="0" :step=".1" unit="дБ" />
                                <SoundControl name="gainMin" label="Мин. усиление" :min="-25" :max="0" :step=".1" unit="дБ" />
                                <SoundControl name="gainMax" label="Макс. усиление" :max="20" :step=".1" unit="дБ" />
                            </div>
                            <div v-else class="ya-studio-pair">
                                <div class="ya-control-list">
                                    <SoundControl name="useTags" label="Использовать теги ReplayGain" />
                                    <label class="ya-ms">Источник
                                        <select :value="sound.tagSource" :disabled="!sound.useTags"
                                                @change="engine.setSound('tagSource', $event.target.value)">
                                            <option value="track">Трек</option><option value="album">Альбом</option>
                                        </select>
                                    </label>
                                    <SoundControl name="scan" label="Анализировать на лету" hint="Если нет тега, цель −18 LUFS" />
                                </div>
                                <div class="ya-control-list">
                                    <SoundControl name="tagPreamp" label="Усиление по тегам" :min="-20" :max="20" :step=".1" unit="дБ" :disabled="!sound.useTags" />
                                    <SoundControl name="scanPreamp" label="Усиление при анализе" :min="-20" :max="20" :step=".1" unit="дБ" :disabled="!sound.scan" />
                                    <SoundControl name="replayDefault" label="По умолчанию" :min="-20" :max="20" :step=".1" unit="дБ" />
                                </div>
                            </div>
                        </template>
                    </section>
                </template>
                <template v-else-if="tab === 'mix'">
                    <section class="ya-panel ya-mix-main">
                        <SoundControl name="mixing" label="Сведение AppYa" />
                        <SoundControl name="autoNext" label="Автопереход" />
                        <SoundControl name="pauseNext" label="Пауза на новом треке" :disabled="!sound.autoNext" />
                    </section>
                    <div class="ya-studio-pair">
                        <section class="ya-panel">
                            <h3>Ручной переход</h3>
                            <SoundControl name="manualCross" label="Наложить треки" :disabled="!sound.mixing" />
                            <SoundControl name="manualOverlap" label="Длина наложения" unit="мс" :disabled="manual" />
                            <SoundControl name="manualOut" label="Плавное затухание" :disabled="!sound.mixing" />
                            <SoundControl name="manualOutMs" label="В конце трека" unit="мс" :disabled="!sound.mixing || !sound.manualOut" />
                            <SoundControl name="manualIn" label="Плавное нарастание" :disabled="!sound.mixing" />
                            <SoundControl name="manualInMs" label="В начале трека" unit="мс" :disabled="!sound.mixing || !sound.manualIn" />
                        </section>
                        <section class="ya-panel">
                            <h3>Автоматический переход</h3>
                            <div class="ya-segments">
                                <button v-for="(label, key) in transitions" :key="key" type="button" :aria-pressed="sound.autoMode === key"
                                        :disabled="blockAuto" @click="engine.setSound('autoMode', key)">{{ label }}</button>
                            </div>
                            <SoundControl v-if="sound.autoMode === 'gap'" name="gapMs" label="Пауза" unit="мс" :disabled="blockAuto" />
                            <SoundControl v-else name="autoOverlap" label="Длина наложения" unit="мс" :disabled="blockAuto || sound.autoMode !== 'cross'" />
                            <SoundControl name="autoOut" label="Плавное затухание" :disabled="!sound.mixing" />
                            <SoundControl name="autoOutMs" label="В конце трека" unit="мс" :disabled="!sound.mixing || !sound.autoOut" />
                            <SoundControl name="autoIn" label="Плавное нарастание" :disabled="blockAuto" />
                            <SoundControl name="autoInMs" label="В начале трека" unit="мс" :disabled="blockAuto || !sound.autoIn" />
                        </section>
                    </div>
                    <p class="ya-note">{{ meters.mixer ? "Плеер подключён" : "Ожидание двухканального плеера" }} · Длительность задаётся в миллисекундах.</p>
                </template>
                <p v-if="tab !== 'quality' && meters.mode === 'compatibility'" class="ya-note">Звуковые эффекты работают в режиме совместимости браузера.</p>
                <p v-if="tab !== 'quality' && meters.mode === 'fallback'" class="ya-note">Работает резервный ограничитель. Эффекты и нормализация недоступны.</p>
            </div>
        </div>
    </div>
</template>
