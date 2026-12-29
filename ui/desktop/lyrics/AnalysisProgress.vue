<script setup>
import AppProgress from "../../components/AppProgress.vue";

defineProps({ percent: Number, caption: String, detail: String, choose: Function, choosing: Boolean, error: String });
</script>

<template>
    <div v-if="caption || detail || choose" class="au appYa-recognition-progress">
        <div>
            <span v-if="error && choose" role="alert">{{ error }}</span>
            <template v-else>
                <span v-if="caption">{{ caption }}<b v-if="percent != null">{{ percent }}%</b></span>
                <span v-if="detail">{{ detail }}</span>
            </template>
            <button v-if="choose" type="button" class="appYa-audio-file" :disabled="choosing"
                    title="Обработать запись целиком в фоне. Выберите аудиофайл до 48 МБ"
                    aria-label="Выбрать аудиофайл для фонового анализа" @click="choose">
                {{ choosing ? "Открываю…" : "Аудиофайл" }}
            </button>
        </div>
        <AppProgress v-if="percent != null" :value="percent" :label="caption" />
    </div>
</template>
