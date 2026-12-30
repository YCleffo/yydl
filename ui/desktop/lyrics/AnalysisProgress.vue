<script setup>
import AppProgress from "../../components/AppProgress.vue";

defineProps({ percent: Number, caption: String, detail: String, error: String });
</script>

<template>
    <div v-if="caption || detail || error" class="au appYa-recognition-progress">
        <div v-if="caption || detail || error">
            <span v-if="error" role="alert">{{ error }}</span>
            <template v-else>
                <span v-if="caption">{{ caption }}<b v-if="percent != null">{{ percent }}%</b></span>
                <span v-if="detail">{{ detail }}</span>
            </template>
        </div>
        <AppProgress v-if="percent != null" :value="percent" :label="caption" />
    </div>
</template>
