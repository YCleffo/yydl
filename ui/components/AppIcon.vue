<script>
const paths = {
    logo: "M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4",
    note: "M9 18V5l12-2v13M9 9l12-2M9 18a3 3 0 1 1-3-3h3m12 1a3 3 0 1 1-3-3h3",
    video: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm5 5 5 3-5 3Z",
    image: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm-2 14 5-5 4 4 4-5 5 6M16 7h.01",
    folder: "M3 7V5a1 1 0 0 1 1-1h5l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
    download: "M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4",
    sliders: "M4 6h6m4 0h6M4 12h11m4 0h1M4 18h2m4 0h10M10 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0Zm5 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM6 18a2 2 0 1 1 4 0 2 2 0 1 1-4 0Z",
    screen: "M5 4h14a2 2 0 0 1 2 2v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a2 2 0 0 1 2-2Zm7 13v3m-4 0h8",
    lines: "M4 6h16M4 12h12M4 18h8",
    search: "M17 17l4 4M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15Z",
    lyrics: "M4 4h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-7l-4 3v-3H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM7 9h10M7 13h6",
    recognition: "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-6l-4 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2.5 6v2m3-4.5v7m3-5.8v4.6m3-3.3v2",
    previous: "M5 5v14m14-13L9 12l10 6Z",
    play: "M7 4.5v15l12-7.5Z",
    pause: "M8 5v14m8-14v14",
    next: "M19 5v14M5 6l10 6-10 6Z",
    like: "M12 20.5 3.9 13A5.65 5.65 0 1 1 12 5.2 5.65 5.65 0 1 1 20.1 13Z",
    shuffle: "M3 6h2c6 0 7 12 13 12h3m-3-3 3 3-3 3M3 18h2c2 0 3.6-1.4 5-3.4m4-5.2C15.4 7.4 17 6 19 6h2m-3-3 3 3-3 3",
    repeat: "M3 11V9a4 4 0 0 1 4-4h12m-3-3 3 3-3 3m5 5v2a4 4 0 0 1-4 4H5m3-3-3 3 3 3",
    more: "M4 11a1 1 0 1 0 0 2 1 1 0 1 0 0-2m8 0a1 1 0 1 0 0 2 1 1 0 1 0 0-2m8 0a1 1 0 1 0 0 2 1 1 0 1 0 0-2",
    playlist: "M9 5h12M9 12h12M9 19h12M3 5h.5M3 12h.5M3 19h.5",
    expand: "M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5",
    queue: "M4 5h16M4 11h10M4 17h7m7-5v8m-3-3 3 3 3-3",
    user: "M8 8a4 4 0 1 1 8 0 4 4 0 1 1-8 0ZM4 21a8 7 0 0 1 16 0",
    reset: "M4 4v6h6m-6 0a8.5 8.5 0 1 1 2 8",
    check: "m5 12 4 4L19 6",
    close: "M6 6l12 12M6 18 18 6",
    plus: "M5 12h14M12 5v14",
    minus: "M5 12h14",
    down: "m6 9 6 6 6-6",
    back: "m15 6-6 6 6 6",
    forward: "m9 6 6 6-6 6",
    external: "M14 4h6v6m0-6-9 9m-2-8H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3",
    alert: "M12 8v5m0 3v.1M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0Z",
};
</script>

<script setup>
defineProps({ name: { type: String, required: true }, size: { type: Number, default: 18 } });
</script>

<template>
    <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor"
         :stroke-width="name === 'logo' ? 2.8 : 1.8" stroke-linecap="round" stroke-linejoin="round"
         aria-hidden="true" focusable="false" class="au-icon">
        <path :d="paths[name]" />
    </svg>
</template>
