"use strict";

(() => {
    // A local decode reads original PCM independently of the transport. Keep
    // the user's player parked instead of changing its rate or muting Windows.
    function fadeIn(media, active) {
        if (media.muted || !(media.volume > 0)) return;
        const output = globalThis.appYaEqualizer?.getPlaybackOutput?.(media);
        const gain = output?.gain;
        if (gain?.linearRampToValueAtTime && output.context?.state !== "closed") {
            const now = output.context.currentTime, level = gain.value;
            if (!(level > 0)) return;
            gain.setValueAtTime(0, now);
            try { gain.linearRampToValueAtTime(level, now + .85); }
            catch { gain.value = level; }
            return;
        }
        const level = media.volume, start = Date.now();
        media.volume = 0;
        let last = media.volume;
        const timer = setInterval(() => {
            // A user's change owns the volume from this point on.
            if (media.volume !== last) return clearInterval(timer);
            const t = active() && !media.ended ? Math.min(1, Math.max(0, (Date.now() - start) / 850)) : 1;
            media.volume = level * (t * t * (3 - 2 * t));
            last = media.volume;
            if (t >= 1) clearInterval(timer);
        }, 25);
        timer.unref?.();
    }

    function createStartGate(isCurrent) {
        let held, opening;
        // Keep the initially selected element quiet while playback settles.
        // A failed lookup or a skipped song must never leave it muted.
        function unmute() {
            const state = opening;
            opening = null;
            if (!state) return;
            clearTimeout(state.timer);
            clearTimeout(state.park);
            if (state.changed && state.media.muted) state.media.muted = false;
        }
        function release(resume) {
            unmute();
            const state = held;
            if (!state) return;
            held = null;
            const { media, target, active, timer } = state;
            state.owner.waitingText = false;
            if (target) target.preparing = false;
            clearTimeout(timer);
            if (!resume || !active() || !media.paused || media.ended || media.seeking ||
                Math.abs(media.currentTime - state.position) > .25) return;
            try {
                // A network-only player can resume the already buffered
                // beginning. Never seek into an absent range to fetch music.
                const buffered = media.buffered;
                if (media.currentTime > 0 && (state.local || !buffered ||
                    (buffered.length && buffered.start(0) <= .01))) media.currentTime = 0;
                try { fadeIn(media, active); } catch { /* keep the player's own output */ }
                Promise.resolve(media.play()).catch(() => {});
            } catch { /* A removed or unloaded element belongs to the player. */ }
        }
        function watch() {
            if (!held) return;
            const { target, started } = held;
            const now = Date.now();
            if ((!held.local && now - started >= 8000) || now - started >= 120000 ||
                now - (target?.offline?.activity ?? started) >= 30000)
                return release(true);
            held.timer = setTimeout(watch, 1000);
            held.timer.unref?.();
        }
        function awaitingText(owner) {
            return !!owner.lookup?.pending || (!owner.lyrics && !owner.lookup?.settled &&
                owner.track?.hasLyrics && owner.requested?.deadline > Date.now());
        }
        function park(owner, media, target, active) {
            if (!active() || media.paused || media.seeking || media.ended || media.currentTime > 2)
                return unmute();
            owner.startHandled = true;
            const local = target?.offline?.started != null;
            held = { owner, media, active, target, local, started: Date.now(), position: media.currentTime };
            owner.waitingText = !local;
            if (target) target.preparing = true;
            try { media.pause(); }
            catch { return release(false); }
            if (!media.paused) return release(false);
            unmute();
            watch();
        }
        function update(owner, media, target, enabled, seek = false) {
            const pending = owner && awaitingText(owner);
            if (opening && (opening.owner !== owner || opening.media !== media ||
                media.currentSrc !== opening.src || !isCurrent(owner, media) || seek || !enabled ||
                (!pending && (!target?.offline || target.complete || target.unavailable || target.scanned)) ||
                media.ended || media.paused || media.currentTime > 2 || !owner.track?.playing)) unmute();
            if (held) {
                if (held.owner !== owner || held.media !== media || !held.active() || seek ||
                    !media.paused || media.ended) return release(false);
                if (!enabled || (!pending && (!target?.offline || target.complete || target.scanned || target.unavailable)))
                    return release(true);
                if (target?.offline?.started != null) held.local = true;
                owner.waitingText = !held.local;
                if (held.target !== target) {
                    if (held.target) held.target.preparing = false;
                    held.target = target;
                    if (target) target.preparing = true;
                }
                return;
            }
            if (!enabled || !owner || owner.startHandled || !media || !owner.track?.playing) return;
            if (seek || media.currentTime > 2 || owner.track.position > 2) {
                owner.startHandled = true;
                return;
            }
            if (media.paused || media.ended || media.seeking || media.readyState < 1 ||
                typeof media.pause !== "function" || typeof media.play !== "function" ||
                !(media.currentTime >= 0) || !(Math.abs(media.duration - owner.track.duration) <= 1.5)) return;
            const src = media.currentSrc;
            const active = () => isCurrent(owner, media) && media.currentSrc === src;
            if (!active()) return;
            if (!pending && (!target?.offline || target.complete || target.unavailable || target.scanned)) {
                // Even when a queue lookup already finished, begin a new
                // streaming song softly. Do not rewind a running recording.
                if ((owner.lookup?.settled || owner.lyrics) && media.currentTime <= .5) {
                    owner.startHandled = true;
                    try { fadeIn(media, active); } catch { /* respect the native output */ }
                }
                return;
            }
            if (target?.offline?.started != null) return park(owner, media, target, active);
            if (!opening && !owner.probed && (pending || target?.offline?.read || (src && src === owner.blob))) {
                owner.probed = true;
                const changed = !media.muted;
                const state = opening = { media, owner, src, changed, timer: setTimeout(unmute, 2000) };
                state.timer.unref?.();
                if (changed) media.muted = true;
                // Pause after the player's own play() promise can settle. No
                // second player or second stream is opened during text search.
                if (pending) state.park = setTimeout(() => {
                    if (opening !== state || !awaitingText(owner)) return;
                    park(owner, media, target, active);
                }, 0);
            }
        }
        function start(owner, media) {
            if (!owner || !media || !isCurrent(owner, media)) return;
            owner.startHandled = true;
            try { fadeIn(media, () => isCurrent(owner, media) && !media.ended); } catch { /* keep the player's own output */ }
        }
        return { update, release, start };
    }

    const api = { createStartGate };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaLyricsStart = api;
})();
