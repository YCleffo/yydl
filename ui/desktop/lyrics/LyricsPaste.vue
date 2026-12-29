<script setup>
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import AppButton from "../../components/AppButton.vue";

const props = defineProps({ lookup: { type: Object, required: true } });
const emit = defineEmits(["close"]);
const dialog = useTemplateRef("paste");
const value = ref("");
const busy = ref(false);
const error = ref("");
const valid = computed(() => value.value.length <= 96000 && !!value.value.trim());

async function apply() {
    if (busy.value || !valid.value) return;
    busy.value = true;
    try {
        const accepted = await props.lookup.importText(value.value);
        if (accepted) emit("close");
        else error.value = "Проверьте строки, название, исполнителя и время в LRC";
    } catch {
        error.value = "Не удалось добавить текст";
    } finally { busy.value = false; }
}

onMounted(() => dialog.value.showModal());
onBeforeUnmount(() => dialog.value?.close());
</script>

<template>
    <dialog ref="paste" class="appYa-paste-lyrics au" aria-label="Вставить текст или LRC"
            @cancel.prevent="emit('close')" @keydown.stop @click.stop>
        <form @submit.prevent="apply">
            <header>
                <h2>Вставить текст или LRC</h2>
                <p>{{ lookup.track.title }} · {{ lookup.track.artist }}</p>
            </header>
            <textarea v-model="value" autofocus spellcheck="false" autocomplete="off" aria-label="Строки песни"
                      :readonly="busy" placeholder="Вставьте слова песни, по одной строке на каждую фразу"
                      @input="error = ''" @keydown.ctrl.enter.prevent="apply"></textarea>
            <div v-if="error || value.length > 96000" role="alert" class="au-alert">
                {{ value.length > 96000 ? "Слишком длинный текст. Максимум 96 000 символов" : error }}
            </div>
            <p v-else class="au-hint">Сохраним слова и готовые метки до закрытия приложения.</p>
            <footer>
                <AppButton @click="emit('close')">Отмена</AppButton>
                <AppButton type="submit" variant="accent" :busy="busy" :disabled="!valid" title="Ctrl + Enter">
                    Применить
                </AppButton>
            </footer>
        </form>
    </dialog>
</template>
