"use strict";

// Load the Vue runtime only when a track actually needs AppYa's lyrics.
globalThis.appYaCreateLyricsPanel = (doc, host = {}) => {
    let panel;
    let wave;
    const selector = '[class*="VibePlayerBar_root__"], section[class*="VibePage_player__"]';
    return (track, lyrics, alignment, refresh, audio, lookup, native, target) => {
        if (lyrics?.draft) lyrics = null;
        if (native?.draft) native = null;
        if (track && (!wave?.isConnected || !wave.matches?.(selector))) wave = doc.querySelector(selector);
        const visible = track && wave?.matches?.(selector) && !wave.closest('[hidden], [aria-hidden=true]');
        if (!track || (!lyrics?.lines?.length && !lookup && !visible && !panel?.isOpen())) {
            panel?.close(track);
            panel = null;
            return;
        }
        const cover = visible ? wave.querySelector('[class*="AlbumCover_coverContainer__"]') : null;
        panel ??= loadAppYaUI().mountLyrics(doc, host);
        // The Wave cover is also an entry point for native timed lyrics.
        // The regular bar keeps its own native lyrics button in that case.
        panel.draw(track, lyrics || (native?.lines?.length ? native : null),
            alignment, refresh, audio, lookup, cover, !!visible, target);
    };
};
