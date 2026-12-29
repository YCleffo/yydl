<script setup>
import AppIcon from "../../components/AppIcon.vue";
import LyricStrip from "./LyricStrip.vue";
import VocalLanguage from "./VocalLanguage.vue";

defineProps({
    lyrics: Object,
    trackId: { type: String, required: true },
    active: { type: Number, required: true },
    jump: Boolean,
    status: String,
    seek: Function,
    language: String,
    reading: Boolean,
    embedded: Boolean,
});
const emit = defineEmits(["close", "toggleReading", "language"]);
</script>

<template>
    <section class="appYa-full-lyrics" aria-label="Текст песни" @click.stop>
        <LyricStrip :lyrics="lyrics" :track-id="trackId" :active="active" :jump="jump" :reading="reading"
                    :seek="seek" :status="status" v-slot="{ manual, error, resume }">
            <footer v-if="!embedded || manual || error">
                <span v-if="!embedded || error">{{ error || (lyrics && (status || lyrics.provider || "Яндекс Музыка")) }}</span>
                <VocalLanguage v-if="!embedded && language && !manual" :selected="language" @change="emit('language', $event)" />
                <slot v-if="!embedded && !manual" />
                <button v-if="!embedded && lyrics?.hasReadings && !manual" type="button" class="appYa-toggle-reading"
                        :aria-pressed="reading" @click="emit('toggleReading')">Произношение</button>
                <button v-if="manual" type="button" @click="resume">К текущей строке</button>
                <button v-if="!embedded" type="button" aria-label="Скрыть текст" title="Скрыть текст" @click="emit('close')">
                    <AppIcon name="close" :size="19" />
                </button>
            </footer>
        </LyricStrip>
    </section>
</template>
