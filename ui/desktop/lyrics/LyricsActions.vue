<script setup>
defineProps({
    catalog: { type: Object, required: true },
    unverified: Boolean,
});
</script>

<template>
    <div v-if="unverified" class="appYa-text-actions">
        <button type="button" class="appYa-show-text" @click="catalog.showCandidate()">Показать без проверки</button>
    </div>
</template>
