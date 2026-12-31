"use strict";

(() => {
    // A read-only branch. Never replace the player's destination or change
    // the graph used by the wallpaper, the recording worker or the limiter.
    function createVibeSpectrum() {
        let badge, output, analyser, bins, edges, previousTime, previousSize;
        const levels = new Float32Array(5);
        const idle = "3px 4px";
        function rest() {
            if (!badge || previousSize === idle) return;
            badge.style.setProperty("--appya-vu-duration", "280ms");
            badge.style.setProperty("--appya-vu-bars", idle);
            previousSize = idle;
        }

        return (element, node, now = performance.now()) => {
            if (!element || !node?.context?.createAnalyser || node.context.state !== "running") node = null;
            if (output && output !== node) {
                try { output.disconnect(analyser); } catch { /* deck already closed */ }
                output = analyser = bins = null;
            }
            if (badge !== element) {
                rest();
                badge = element;
                previousSize = null;
            }
            if (!node) {
                rest();
                return false;
            }
            if (!output) {
                analyser = node.context.createAnalyser();
                analyser.fftSize = 1024;
                analyser.smoothingTimeConstant = .2;
                analyser.minDecibels = -70;
                analyser.maxDecibels = -4;
                bins = new Uint8Array(analyser.frequencyBinCount);
                const hz = node.context.sampleRate / analyser.fftSize;
                edges = [40, 160, 480, 1500, 4400, 12000].map(n => Math.min(bins.length, Math.ceil(n / hz)));
                node.connect(analyser);
                output = node;
                levels.fill(4);
                previousTime = now;
            }
            // Track attacks immediately. Release by elapsed time, even on
            // frames delayed by page transitions. CSS smooths between samples.
            const decay = Math.exp(-(now - previousTime) / 120);
            previousTime = now;
            analyser.getByteFrequencyData(bins);
            let size = "";
            for (let band = 0; band < 5; band++) {
                let peak = 0;
                for (let i = edges[band]; i < edges[band + 1]; i++) peak = Math.max(peak, bins[i]);
                const height = 4 + 16 * (peak / 255) ** 1.5;
                levels[band] = height + Math.max(0, levels[band] - height) * decay;
                size += (band ? ", " : "") + "3px " + Math.round(levels[band] * 2) / 2 + "px";
            }
            if (previousSize !== size) {
                if (!previousSize || previousSize === idle) badge.style.setProperty("--appya-vu-duration", "105ms");
                badge.style.setProperty("--appya-vu-bars", size);
                previousSize = size;
            }
            return true;
        };
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = { createVibeSpectrum };
        return;
    }
    const { window, document } = globalThis;
    if (!window?.matchMedia || !window.IntersectionObserver || !window.MutationObserver ||
        !document || globalThis.appYaVibeSpectrum) return;
    const spectrum = createVibeSpectrum();
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer, badge, visible = false, nextVisibilityCheck = 0;
    function stop() {
        clearTimeout(timer);
        nextVisibilityCheck = 0;
        spectrum(null, null);
    }
    function update() {
        clearTimeout(timer);
        if (document.hidden || motion.matches || !visible || !badge?.isConnected ||
            document.documentElement.hasAttribute("data-appya-page")) return stop();
        const lyrics = document.getElementById("appYa-lyrics-dialog");
        if (lyrics?.open) {
            lyrics.addEventListener("close", update, { once: true });
            return stop();
        }
        let active = false;
        try {
            // IntersectionObserver doesn't detect a badge hidden via opacity
            // during navigation. Avoid reading computed visibility per sample.
            const now = performance.now();
            const covered = badge.closest('[inert], [hidden], [aria-hidden="true"]') ||
                (now >= nextVisibilityCheck && badge.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false);
            if (!covered && now >= nextVisibilityCheck) nextVisibilityCheck = now + 500;
            active = spectrum(badge, covered ? null : globalThis.appYaEqualizer?.getPlaybackOutput?.(), now);
        } catch {
            // A source may disappear in the middle of a deck change.
            spectrum(null, null);
        }
        timer = setTimeout(update, active ? 50 : 300);
    }
    // Use the existing desktop UI sync to find new badges. No document
    // polling or audio sampling while browsing other pages.
    const visibility = new window.IntersectionObserver(entries => {
        const entry = entries.at(-1);
        if (entry?.target !== badge) return;
        visible = entry.isIntersecting;
        update();
    });
    function sync() {
        if (badge?.isConnected) return;
        const next = document.querySelector('[class*="VibeResetButton_root__"]');
        if (next === badge) return;
        stop();
        visibility.disconnect();
        visible = false;
        badge = next;
        if (badge) visibility.observe(badge);
    }
    globalThis.appYaVibeSpectrum = { sync };
    new window.MutationObserver(update).observe(document.documentElement, { attributeFilter: ["data-appya-page"] });
    document.addEventListener("visibilitychange", update);
    motion.addEventListener("change", update);
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", update);
    sync();
})();
