<script setup>
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef, watch } from "vue";
import AppIcon from "../../components/AppIcon.vue";
import "./select.css";

const props = defineProps({
    label: { type: String, required: true },
    name: { type: String, required: true },
    options: { type: Array, required: true },
    modelValue: { type: String, required: true },
    searchable: Boolean,
    disabled: Boolean,
});
const emit = defineEmits(["update:modelValue"]);
const id = "appYa-choices-" + useId();
const button = useTemplateRef("button");
const popup = useTemplateRef("popup");
const search = useTemplateRef("search");
const list = useTemplateRef("list");
const open = ref(false);
const cursor = ref(0);
const query = ref("");
const selected = computed(() => props.options.find(option => option.value === props.modelValue));
const visible = computed(() => {
    const key = query.value.trim().toLowerCase().replace(/ё/g, "е");
    return props.options.filter(item => !item.disabled && (!key ||
        (item.label + " " + item.value).toLowerCase().replace(/ё/g, "е").includes(key)));
});
const current = computed(() => open.value && visible.value[cursor.value] ? id + "-" + cursor.value : undefined);

// A top-layer popover also works inside the Wave's modal and a scrolling mini player.
function place() {
    const rect = button.value?.getBoundingClientRect();
    if (!rect?.width || !popup.value) return close(false);
    const above = rect.top > innerHeight - rect.bottom;
    const space = above ? rect.top : innerHeight - rect.bottom;
    const style = popup.value.style;
    style.maxHeight = Math.max(0, Math.min(350, space - 20)) + "px";
    style.top = above ? "auto" : rect.bottom + 8 + "px";
    style.bottom = above ? innerHeight - rect.top + 8 + "px" : "auto";
    const width = popup.value.offsetWidth;
    style.left = Math.max(10, Math.min(innerWidth - width - 10, rect.left + (rect.width - width) / 2)) + "px";
}

function reveal() {
    const view = list.value;
    const item = view?.children[cursor.value];
    if (!item) return;
    if (item.offsetTop < view.scrollTop) view.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > view.scrollTop + view.clientHeight)
        view.scrollTop = item.offsetTop + item.offsetHeight - view.clientHeight;
}

function outside(event) {
    if (!button.value?.contains(event.target) && !popup.value?.contains(event.target)) close(false);
}

function close(focus = true) {
    if (!open.value) return;
    open.value = false;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside, true);
    window.removeEventListener("resize", place);
    popup.value?.hidePopover();
    if (focus) button.value?.focus({ preventScroll: true });
}

async function toggle(event) {
    if (open.value) return close(!event?.detail);
    if (props.disabled) return;
    query.value = "";
    cursor.value = Math.max(0, visible.value.indexOf(selected.value));
    open.value = true;
    await nextTick();
    if (!open.value || !popup.value?.isConnected) return;
    popup.value.showPopover();
    place();
    reveal();
    (search.value || list.value)?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("resize", place);
}

function choose(item, focus = true) {
    if (!item || item.disabled) return;
    close(focus);
    emit("update:modelValue", item.value);
}

function navigate(event) {
    if (event.isComposing) return;
    const key = event.key;
    if (key === "Tab") return close();
    if (!["Escape", "Enter", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(key)) return;
    if (props.searchable && ["Home", "End", " "].includes(key)) return;
    event.preventDefault();
    if (key === "Escape") return close();
    if (key === "Enter" || key === " ") return choose(visible.value[cursor.value]);
    const count = visible.value.length;
    if (!count) return;
    cursor.value = key === "Home" ? 0 : key === "End" ? count - 1 :
        (cursor.value + (key === "ArrowUp" ? -1 : 1) + count) % count;
    reveal();
}

watch(visible, items => {
    if (!open.value) return;
    cursor.value = Math.max(0, items.indexOf(selected.value));
    nextTick(reveal);
});
onBeforeUnmount(() => close(false));
</script>

<template>
    <div class="au-field">
        <span class="au-label">{{ label }}</span>
        <span class="au-choice">
            <button ref="button" type="button" class="au-control appYa-choice" :name="name" :value="modelValue"
                    :disabled="disabled" aria-haspopup="listbox" :aria-expanded="open" :aria-controls="open ? id : undefined"
                    :aria-label="label + ' · ' + selected?.label" :title="label" @click.stop="toggle"
                    @keydown.down.stop.prevent="toggle" @keydown.up.stop.prevent="toggle">
                <span>{{ selected?.label }}</span>
                <AppIcon name="down" :size="16" />
            </button>
        </span>
    </div>
    <div v-if="open" ref="popup" popover="manual" class="au appYa-choice-popup"
         @keydown.stop="navigate" @click.stop @wheel.stop>
        <label v-if="searchable" class="appYa-choice-search">
            <AppIcon name="search" :size="17" />
            <input ref="search" v-model="query" autocomplete="off" spellcheck="false" placeholder="Найти язык"
                   role="combobox" aria-label="Найти язык" aria-autocomplete="list" aria-expanded="true"
                   :aria-controls="id" :aria-activedescendant="current" />
        </label>
        <div ref="list" :id="id" role="listbox" :aria-label="label" :tabindex="searchable ? undefined : -1"
             :aria-activedescendant="searchable ? undefined : current">
            <div v-for="(item, index) in visible" :key="item.value" :id="id + '-' + index"
                 role="option" :aria-selected="item.value === modelValue" :data-value="item.value"
                 :class="{ 'is-current': index === cursor }" @pointermove="cursor = index"
                 @mousedown.prevent @click="choose(item, $event.detail === 0)">
                {{ item.label }}
                <AppIcon v-if="item.value === modelValue" name="check" :size="17" />
            </div>
        </div>
        <p v-if="!visible.length" role="status">Язык не найден</p>
    </div>
</template>
