<script setup>
import { ref, computed } from "vue";
import AppIcon from "../components/AppIcon.vue";

const props = defineProps({ entity: { type: Object, required: true }, source: String, surface: String });
const failed = ref("");
const src = computed(() => props.entity.bestThumbnail?.url || props.entity.thumbnail);
</script>

<template>
    <div class="preview">
        <div class="preview-cover" :class="{ wide: entity.type === 'video' }">
            <img v-if="src && src !== failed" :key="src" :src="src" alt="Обложка" referrerpolicy="no-referrer"
                 @error="failed = src">
            <AppIcon v-else :name="entity.type === 'video' ? 'video' : 'note'" :size="30" />
            <span v-if="surface" class="surface">{{ surface }}</span>
        </div>
        <div class="preview-text">
            <h2 class="preview-title" :title="entity.title">{{ entity.title || "Без названия" }}</h2>
            <p class="preview-author">{{ entity.author || source }}</p>
        </div>
    </div>
</template>
