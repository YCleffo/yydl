<script setup>
import { nextTick, useTemplateRef } from "vue";
import AppInput from "../components/AppInput.vue";
import AppButton from "../components/AppButton.vue";
import { toggleVariable, variables } from "./paths.js";

defineProps({ validation: String });
const folder = defineModel({ type: String, required: true });
const control = useTemplateRef("path");

async function toggle(token) {
    folder.value = toggleVariable(folder.value, token);
    await nextTick();
    control.value.focus();
}
</script>

<template>
    <div class="folder-field">
        <label for="downloadFolder" class="au-label">Папка в «Загрузках»</label>
        <AppInput id="downloadFolder" ref="path" v-model="folder" type="text" required spellcheck="false"
                  autocomplete="off" placeholder="music/%artist%/%album%/" aria-describedby="pathHint"
                  :aria-invalid="Boolean(validation)" />
        <p id="pathHint" :class="validation ? 'au-alert' : 'au-hint'">
            {{ validation || "Добавьте подпапки по тегам или оставьте структуру подборки." }}
        </p>
        <div class="path-buttons" role="group" aria-label="Добавить или убрать подпапку">
            <AppButton v-for="item in variables" :key="item.token" variant="plain" :data-var="item.token"
                       :aria-pressed="folder.toLowerCase().includes(item.token)"
                       :icon="folder.toLowerCase().includes(item.token) ? 'check' : 'plus'"
                       :title="item.title + ' · ' + item.token" @click="toggle(item.token)">
                {{ item.label }}
            </AppButton>
        </div>
    </div>
</template>
