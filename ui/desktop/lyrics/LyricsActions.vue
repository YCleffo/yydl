<script setup>
defineProps({
    catalog: { type: Object, required: true },
    unverified: Boolean,
});
</script>

<template>
    <div class="appYa-text-actions">
        <button v-if="unverified" type="button" class="appYa-show-text" @click="catalog.showCandidate()">Показать без проверки</button>
        <button type="button" class="appYa-wrong-text" title="Скрыть этот текст и проверить другие источники"
                @click="catalog.reject()">Не тот текст</button>
    </div>
</template>
