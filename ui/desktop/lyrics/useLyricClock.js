import { onBeforeUnmount, ref, shallowRef } from "vue";
import { formatTime } from "./formatTime.js";

const highlightLead = .18;

// One playback clock drives both the small overlay and the fullscreen track.
export function useLyricClock(visible) {
    const active = ref(-1);
    const intro = ref("");
    const lyrics = shallowRef(null);
    const jump = ref(true);
    let anchor, start, timer, audio;

    function now() {
        if (!anchor?.playing) return anchor?.position ?? 0;
        if (audio && audio.readyState >= 1 && Number.isFinite(audio.currentTime)) return audio.currentTime;
        return anchor.position + (anchor.playing ? (performance.now() - start) * anchor.speed / 1000 : 0);
    }

    function tick(instant = false) {
        clearTimeout(timer);
        const lines = lyrics.value?.lines;
        // Clear the old track's highlight even while minimized. Nothing on
        // the playback clock can unlock an unconfirmed first phrase.
        if (!lines?.length || lyrics.value.untimed) {
            active.value = -1;
            intro.value = "";
            jump.value = true;
            return;
        }
        if (document.hidden || !visible()) return;
        const time = now();
        // Start the highlight transition just before the onset. Seeks and
        // paused frames stay exact. Never shift the time used for marking.
        const lead = anchor.playing && !lyrics.value.lines.some(line => line.words?.length) && lyrics.value.provider && !lyrics.value.estimated &&
            lines[0].fromSec <= time ? highlightLead : 0;
        const position = time + (instant ? 0 : lead * anchor.speed);
        let lo = 0, hi = lines.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (lines[mid].fromSec <= position) lo = mid + 1;
            else hi = mid;
        }
        let current = lo - 1;
        while (lines[current]?.seekOnly) current--;
        while (lines[lo]?.seekOnly) lo++;
        jump.value = instant;
        active.value = current;
        if (current < 0 && !lines[0].seekOnly) {
            const left = Math.ceil(lines[0].fromSec - position);
            intro.value = formatTime(left);
        } else intro.value = "";
        if (anchor.playing && lo < lines.length) {
            const until = (lines[lo].fromSec - position) / anchor.speed - (instant ? lead : 0);
            timer = setTimeout(tick, Math.max(10, Math.min(current < 0 ? 250 : 60000, Math.ceil(until * 1000))));
        }
    }

    function update(track, value, element) {
        const last = anchor;
        const replaced = track.id !== last?.id || !lyrics.value?.lines || !value?.lines ||
            lyrics.value.provider !== value.provider || lyrics.value.lines[0]?.text !== value.lines[0]?.text;
        const changed = replaced || value !== lyrics.value;
        if (!changed && !track.seek && audio === element && last.position === track.position &&
            last.playing === track.playing && last.speed === track.speed) return;
        const before = last?.playing ? last.position + (performance.now() - start) * last.speed / 1000 : 0;
        // New vocal cues rebuild the timing object while the same song keeps
        // playing. A correction is a normal scroll, not a user seek.
        const instant = replaced || track.seek || !track.playing || !last?.playing || last.speed !== track.speed ||
            track.position < last.position - .15 || Math.abs(before - track.position) > .75;
        anchor = track;
        lyrics.value = value;
        audio = element;
        start = performance.now();
        tick(instant);
    }

    const resume = () => tick(true);
    document.addEventListener("visibilitychange", resume);
    onBeforeUnmount(() => {
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", resume);
    });
    return { active, intro, lyrics, jump, now, tick, update };
}
