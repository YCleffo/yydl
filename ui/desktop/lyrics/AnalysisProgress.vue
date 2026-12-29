<script setup>
import AppProgress from "../../components/AppProgress.vue";

defineProps({ percent: Number, caption: String, detail: String });
</script>

<template>
    <div v-if="caption || detail" class="au appYa-recognition-progress">
        <div>
            <span v-if="caption">{{ caption }}<b v-if="percent != null">{{ percent }}%</b></span>
            <span v-if="detail">{{ detail }}</span>
        </div>
        <AppProgress v-if="percent != null" :value="percent" label="Проверено аудио" />
    </div>
</template>
