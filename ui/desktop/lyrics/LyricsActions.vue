<script setup>
defineProps({
    catalog: { type: Object, required: true },
    canStream: Boolean,
    live: Boolean,
    unverified: Boolean,
});
</script>

<template>
    <div class="appYa-text-actions">
        <button v-if="unverified && !live" type="button" class="appYa-show-text" @click="catalog.showCandidate()">Показать без проверки</button>
        <button v-if="canStream" type="button" class="appYa-live" :aria-pressed="live"
                :title="live ? 'Вернуться к поиску текста' : 'Показывать только распознанные строки'"
                @click="catalog.toggleLive()">{{ live ? (unverified ? "К проверке" : "К тексту") : "Вживую" }}</button>
        <button type="button" class="appYa-wrong-text" title="Скрыть этот текст и проверить другие источники"
                @click="catalog.reject()">Не тот текст</button>
    </div>
</template>
