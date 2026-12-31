<script setup>
import { computed, ref, shallowRef, useTemplateRef, nextTick, onBeforeUnmount, watch } from "vue";
import { createIndex, pageSize } from "./catalog.mjs";
import { followLanguages, label } from "./language.mjs";
import { fold } from "./query.mjs";
import "./search.css";

const { catalog, native, host } = defineProps({ catalog: Object, native: Object, host: Object });
const field = useTemplateRef("field"), button = useTemplateRef("button");
const popup = useTemplateRef("popup"), filter = useTemplateRef("filter");
const text = ref(""), selected = ref([]), guesses = ref(true), open = ref(false);
const guessKey = "appya-playlist-guess-language";
try { guesses.value = localStorage.getItem(guessKey) !== "false"; } catch { /* Private profile. */ }
watch(guesses, value => {
    try { localStorage.setItem(guessKey, String(value)); } catch { /* Private profile. */ }
});
const term = ref(""), position = ref({}), result = shallowRef(null);
const offset = ref(0), original = ref(false);
const active = computed(() => !!text.value.trim() || selected.value.length > 0);
const caption = computed(() => !selected.value.length ? "Все языки" :
    label(selected.value[0]) + (selected.value.length > 1 ? " +" + (selected.value.length - 1) : ""));
const choices = computed(() => {
    const counts = result.value?.counts || new Map();
    const options = new Set([...counts.keys(), ...selected.value]);
    const search = fold(term.value);
    return [...options].filter(id => !search || fold(label(id)).includes(search) || id.startsWith(search))
        .map(id => ({ id, name: label(id), count: counts.get(id) || 0 }))
        .sort((a, b) => Number(a.id === "und") - Number(b.id === "und") || b.count - a.count || a.name.localeCompare(b.name, "ru"));
});

let timer, last, disposed = false;
const index = createIndex(catalog, () => schedule(35));
const unwatch = followLanguages(() => { if (active.value || open.value) schedule(60); });

function schedule(ms = 0) {
    clearTimeout(timer);
    if (!disposed) timer = setTimeout(render, ms);
}
function render() {
    if (disposed || !catalog.alive() || original.value) return;
    const q = text.value.trim();
    const state = index.search(q, selected.value, guesses.value, offset.value);
    result.value = state;
    offset.value = state.start;
    if (!active.value) return;
    const key = q + "\n" + state.tracks.map(t => t.id).join(",");
    if (key === last && catalog.current()) return;
    try {
        catalog.show(state.tracks, q);
        last = key;
    } catch {
        // A client update must leave the native search usable.
        useOriginal();
    }
}
function update(delay = 0) {
    offset.value = 0;
    index.setActive(open.value || active.value);
    if (!active.value) {
        catalog.clear();
        last = null;
    }
    schedule(delay);
}
watch(text, () => update(105));
watch([selected, guesses], () => update());
function toggle(id) {
    selected.value = selected.value.includes(id) ? selected.value.filter(code => code !== id) : [...selected.value, id];
}
function turn(step) {
    offset.value = Math.max(0, offset.value + step * pageSize);
    render();
}
function place() {
    if (!open.value || !button.value) return;
    const box = button.value.getBoundingClientRect();
    const width = Math.min(310, innerWidth - 24);
    const below = innerHeight - box.bottom - 20, above = box.top - 20;
    const down = below > 320 || below >= above;
    position.value = {
        width: width + "px", maxHeight: Math.max(160, Math.min(458, down ? below : above)) + "px",
        left: Math.max(12, Math.min(box.right - width, innerWidth - width - 12)) + "px",
        top: down ? box.bottom + 8 + "px" : "auto", bottom: down ? "auto" : innerHeight - box.top + 8 + "px",
    };
}
function close(focus = false) {
    open.value = false;
    term.value = "";
    if (!disposed) index.setActive(active.value);
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside, true);
    document.removeEventListener("scroll", place, true);
    window.removeEventListener("resize", place);
    if (focus) button.value?.focus({ preventScroll: true });
}
function outside(event) {
    if (!button.value?.contains(event.target) && !popup.value?.contains(event.target)) close();
}
function expand() {
    if (open.value) return close();
    open.value = true;
    index.setActive(true, true);
    render();
    place();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    nextTick(() => filter.value?.focus({ preventScroll: true }));
}
function arrow(direction) {
    const items = [...popup.value.querySelectorAll('[role="option"]')];
    const current = items.indexOf(document.activeElement);
    const next = items[current + direction];
    if (next) next.focus();
    else filter.value?.focus();
}
function useOriginal() {
    close();
    catalog.clear();
    index.setActive(false);
    original.value = true;
    native.root.removeAttribute("data-appya-search-hidden");
    host.removeAttribute("data-active");
    native.input.focus();
}
function returnToPlaylist() {
    native.reset();
    native.root.setAttribute("data-appya-search-hidden", "");
    original.value = false;
    last = null;
    update();
    nextTick(() => field.value?.focus());
}
function clear() {
    text.value = "";
    selected.value = [];
    field.value?.focus();
}
watch(active, enabled => host.toggleAttribute("data-active", enabled && !original.value));
onBeforeUnmount(() => {
    disposed = true;
    clearTimeout(timer);
    unwatch();
    close();
    index.dispose();
    native.root.removeAttribute("data-appya-search-hidden");
});
defineExpose({ sync() { if ((active.value || open.value) && !original.value) index.sync(); } });
</script>

<template>
    <div class="au appya-pl" @keydown.esc.stop="open ? close(true) : clear()">
        <button v-if="original" class="pl-link" type="button" @click="returnToPlaylist">← Вернуться к фильтрам плейлиста</button>
        <template v-else>
            <div class="pl-tools">
                <div class="pl-field">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/></svg>
                    <input ref="field" v-model="text" type="search" autocomplete="off" maxlength="160" spellcheck="false"
                           placeholder="Трек, исполнитель или альбом" aria-label="Поиск в плейлисте" @keydown.enter.stop.prevent="render" />
                    <button v-if="text" type="button" class="pl-small" aria-label="Очистить запрос" @click="text = ''; field.focus()">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12 M6 18 18 6"/></svg>
                    </button>
                </div>
                <button ref="button" type="button" class="pl-pick" :class="{ chosen: selected.length }"
                        aria-haspopup="dialog" :aria-expanded="open" :aria-label="'Язык песни. ' + caption"
                        @click="expand" @keydown.down.prevent="!open && expand()">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/></svg>
                    <span>{{ caption }}</span>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                </button>
            </div>
            <div v-if="active && result" class="pl-summary">
                <span role="status" aria-live="polite">
                    <template v-if="result.count">Найдено {{ result.count }}</template>
                    <template v-else-if="!result.busy">{{ result.incomplete ? "Нет совпадений среди загруженных" : "Ничего не найдено" }}</template>
                    <template v-if="result.busy || result.incomplete">{{ result.count || !result.busy ? " · " : "" }}Проверено {{ result.loaded }} из {{ result.total }}</template>
                    <template v-else-if="selected.length && result.inferred"> · По названию {{ result.inferred }}</template>
                </span>
                <button v-if="result.incomplete" class="pl-link" type="button" @click="index.retry">Повторить</button>
                <button class="pl-link" type="button" @click="clear">Сбросить</button>
                <button class="pl-link" type="button" @click="useOriginal">Поиск Яндекса</button>
                <div v-if="result.count > pageSize" class="pl-pages">
                    <button type="button" class="pl-small" :disabled="!offset" aria-label="Предыдущие результаты" @click="turn(-1)">‹</button>
                    {{ offset + 1 }}–{{ offset + result.tracks.length }}
                    <button type="button" class="pl-small" :disabled="offset + pageSize >= result.count" aria-label="Следующие результаты" @click="turn(1)">›</button>
                </div>
            </div>
        </template>
        <Teleport to="body">
            <section v-if="open" ref="popup" class="au appya-pl pl-popup" :style="position"
                     role="dialog" aria-label="Языки песен" @keydown.esc.prevent.stop="close(true)"
                     @keydown.down.prevent.stop="arrow(1)" @keydown.up.prevent.stop="arrow(-1)" @keydown.stop>
                <div class="pl-field">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/></svg>
                    <input ref="filter" v-model="term" type="search" autocomplete="off" placeholder="Найти язык" aria-label="Найти язык"
                           @keydown.enter.prevent="choices.length && toggle(choices[0].id)" />
                </div>
                <div class="pl-options" role="listbox" aria-label="Язык песни" aria-multiselectable="true">
                    <button v-if="!term" type="button" role="option" :aria-selected="!selected.length" @click="selected = []">
                        <span>Все языки</span>
                        <svg v-if="!selected.length" viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12 5 5 11-11"/></svg>
                    </button>
                    <button v-for="option in choices" :key="option.id" type="button" role="option"
                            :aria-selected="selected.includes(option.id)" @click="toggle(option.id)">
                        <span>{{ option.name }}</span><small>{{ option.count }}</small>
                        <svg v-if="selected.includes(option.id)" viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12 5 5 11-11"/></svg>
                    </button>
                    <p v-if="term && !choices.length && !result?.busy">Язык не найден</p>
                </div>
                <div v-if="result && (result.busy || result.incomplete)" class="pl-info">
                    Проверено {{ result.loaded }} из {{ result.total }}
                    <button v-if="result.incomplete" type="button" class="pl-link" @click="index.retry">Повторить</button>
                </div>
                <label class="pl-guess"><input v-model="guesses" type="checkbox" /> Учитывать язык по названию</label>
                <button type="button" class="pl-done" @click="close(true)">Готово</button>
            </section>
        </Teleport>
    </div>
</template>
