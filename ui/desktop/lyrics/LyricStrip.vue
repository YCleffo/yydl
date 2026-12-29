<script setup>
import { computed, onBeforeUnmount, useTemplateRef, watch } from "vue";
import LyricLine from "./LyricLine.vue";

const props = defineProps({
    lyrics: { type: Object, required: true },
    active: { type: Number, required: true },
    intro: String,
    jump: Boolean,
    full: Boolean,
    reading: Boolean,
});
const strip = useTemplateRef("strip");
// At the live edge there are no future lines yet. Give the available space
// to the previous phrases and move the highlight with the incoming text.
const focus = computed(() => props.lyrics.draft && props.active >= 0
    ? Math.min(props.active, Math.max(1, 5 - (props.lyrics.lines.length - props.active))) : 1);
const rows = computed(() => Array.from({ length: 5 }, (_, slot) => {
    if (props.lyrics.untimed) return props.lyrics.lines[slot - 2] || { text: slot === 1 ? "…" : "" };
    if (slot === 1 && props.active < 0) return { text: props.intro };
    return props.lyrics.lines[props.active + slot - focus.value] || { text: slot === 0 ? "…" : "" };
}));
let slide;
let leaving;

function stop() {
    slide = null;
    leaving?.remove();
    leaving = null;
    for (const effect of strip.value?.getAnimations({ subtree: true }) || []) effect.cancel();
}

// Measure the real wrapped line heights before Vue patches the five visible rows.
watch(() => [props.active, props.jump, props.full, focus.value], ([index], [previous, , , oldFocus]) => {
    stop();
    if (props.jump || !props.full || index !== previous + 1 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const container = strip.value;
    slide = {
        offsets: [...container.children].map(node => node.offsetTop),
        height: container.offsetHeight,
        outgoing: focus.value === oldFocus ? container.firstElementChild.cloneNode(true) : null,
        oldFocus,
    };
});

watch(() => props.active, () => {
    if (!slide) return;
    const { offsets, height, outgoing, oldFocus } = slide;
    slide = null;
    const container = strip.value;
    const options = { duration: 210, easing: "cubic-bezier(.22,.7,.25,1)" };
    const nextHeight = container.offsetHeight;
    const nodes = [...container.children];
    if (!outgoing) {
        nodes[focus.value].animate([{ transform: "translateY(8px)", opacity: 0 }, { transform: "none", opacity: 1 }], options);
        return;
    }
    const incoming = nodes.map((row, slot) => (offsets[slot + 1] ?? height) - row.offsetTop);
    leaving = outgoing;
    outgoing.setAttribute("aria-hidden", "true");
    outgoing.className = "appYa-lyrics-leaving";
    container.appendChild(outgoing);
    outgoing.animate([{}, { transform: "translateY(-100%)", opacity: 0 }], options).onfinish = () => outgoing.remove();
    nodes.forEach((row, slot) => row.animate([{
        transform: "translateY(" + incoming[slot] + "px)",
        opacity: slot === 4 ? 0 : 1,
        color: slot + 1 === oldFocus ? "#fff" : "#ffffff8c",
    }, { transform: "none" }], options));
    if (height !== nextHeight) container.animate([{ height: height + "px" }, { height: nextHeight + "px" }], options);
}, { flush: "post" });
onBeforeUnmount(stop);
</script>

<template>
    <div ref="strip" class="appYa-lyrics-lines">
        <p v-for="(line, i) of rows" :key="i" :aria-current="!lyrics.untimed && i === focus ? 'true' : null"
           :class="{ 'appYa-lyrics-preview': lyrics.untimed && i === 2 }" :hidden="lyrics.draft && !line.text">
            <LyricLine :line="line" :reading="reading" />
        </p>
    </div>
</template>
