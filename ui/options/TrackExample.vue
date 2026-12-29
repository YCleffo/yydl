<script setup>
import { computed } from "vue";
import AppIcon from "../components/AppIcon.vue";
import { example } from "./paths.js";

const props = defineProps({ settings: { type: Object, required: true } });
const track = computed(() => example(props.settings));
</script>

<template>
    <aside class="sample-card setting-block" aria-labelledby="sampleTitle">
        <h2 id="sampleTitle">Пример загрузки</h2>
        <div class="sleeve" aria-hidden="true">
            <div class="record"></div>
            <svg class="artwork" viewBox="0 0 200 200" fill="none">
                <defs>
                    <linearGradient id="sky" x2=".35" y2="1">
                        <stop stop-color="#ffe4a8" />
                        <stop offset=".54" stop-color="#ff7841" />
                        <stop offset="1" stop-color="#78303f" />
                    </linearGradient>
                    <linearGradient id="hills" x2="0" y2="1">
                        <stop stop-color="#713341" />
                        <stop offset="1" stop-color="#251726" />
                    </linearGradient>
                    <pattern id="water" width="8" height="3" patternUnits="userSpaceOnUse">
                        <path d="M0 1h8" stroke="#fddc97" stroke-width=".8" />
                    </pattern>
                </defs>
                <rect width="200" height="200" fill="url(#sky)" />
                <circle cx="130" cy="90" r="44" fill="#ffe59a" />
                <path d="M0 75 28 91 40 90 83 105 102 105 131 117 151 105 160 105 200 76V200H0Z" fill="#d64f3c" />
                <path d="M0 92 19 96 37 108 62 110 94 124 148 120 200 98V200H0Z" fill="#9d4040" />
                <path d="M0 109 26 110 42 122 73 123 90 130 170 130 200 119V200H0Z" fill="url(#hills)" />
                <path d="M25 131H200V176H0Z" fill="url(#water)" />
                <path d="M0 120 30 134 72 140 86 149 128 165 176 146 200 143V200H0Z" fill="#3c2232" />
                <path d="M0 139 40 145 77 165 120 176 180 153 200 149V200H0Z" fill="#201929" />
                <g stroke="#3b2230" stroke-linecap="round" stroke-width="1.6">
                    <path d="M46 66q5-2 8 2 3-6 8-6M68 55q4-2 6 1 1-4 5-5M55 46q3-1 5 1 1-3 3-3" />
                </g>
                <text x="12" y="24" font-size="12" font-weight="700" letter-spacing="3.2" fill="#351b27">СЕВЕР</text>
                <text x="12" y="188" font-size="8" letter-spacing="3" fill="#ffdec0">ГОРИЗОНТ</text>
            </svg>
        </div>
        <div class="example-track">
            <div>
                <strong>{{ track.title }}</strong>
                <p class="au-hint">{{ track.artist }}</p>
            </div>
            <span class="example-codec">{{ track.codec }}</span>
        </div>
        <p class="example-cover"><AppIcon name="image" :size="16" /> Обложка {{ settings.coverQuality }} × {{ settings.coverQuality }}</p>
        <div class="example-path">
            <AppIcon name="folder" />
            <div>
                <p>{{ track.folder }}/</p>
                <strong id="trackExample">{{ track.file }}</strong>
            </div>
        </div>
    </aside>
</template>
