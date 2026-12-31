import { computed, onBeforeUnmount, ref, shallowRef } from "vue";

const rootSelector = '[class*="FullscreenPlayerDesktopContent_root__"]';
const controlsSelector = '[class*="FullscreenPlayerDesktopControls_root__"]';
const openSelector = 'button[class*="FullscreenPlayerDesktopButton_button__"], button[aria-label="Плеер на весь экран"]';
const queueSelector = '[class*="FullscreenPlayerDesktopControls_playQueueButton__"]';

// Attach to the client's existing cover, controls and slider. Never write to the native track or lyrics model.
export function useFullscreen(doc, host, onOpen, fallback) {
    const content = shallowRef(null);
    const controls = shallowRef(null);
    const requested = ref(false);
    const folding = shallowRef(null);
    const visible = computed(() => requested.value && !!content.value && !folding.value);
    const model = () => host.fullscreen?.();
    let deadline = 0;
    let pending;
    let nativeVisible = false;

    function sync(auto = false) {
        const fullscreen = model();
        const open = fullscreen?.isOpened !== false;
        const root = open ? (content.value?.isConnected ? content.value : doc.querySelector(rootSelector)) : null;
        const mounted = root !== content.value;
        if (mounted) {
            detach();
            content.value = root;
            root?.addEventListener("click", onNativeClick, true);
        }
        // Entering from the native poster and advancing from a native lyric
        // both bypass our expand button. Preserve an explicit close otherwise.
        if (root && auto && (mounted || nativeVisible) && !fullscreen?.isPlayQueueMode && !fullscreen?.isSyncLyricsMode)
            requested.value = true;
        nativeVisible = Boolean(root && fullscreen?.isSyncLyricsMode);
        controls.value = root?.querySelector(controlsSelector) || null;
        if (!requested.value) return;
        if (!root) {
            if (performance.now() >= deadline) {
                const failed = deadline > 0;
                hide();
                if (failed) fallback();
            }
            return;
        }
        if (fullscreen?.isPlayQueueMode || fullscreen?.isSyncLyricsMode) return hide();
        deadline = 0;
        if (!root.hasAttribute("data-appya-split")) {
            root.setAttribute("data-appya-split", "");
            onOpen();
        }
    }

    function onNativeClick(event) {
        if (event.target.closest?.(queueSelector)) hide();
    }

    function detach() {
        const root = content.value;
        folding.value = null;
        root?.removeEventListener("click", onNativeClick, true);
        if (root?.hasAttribute("data-appya-split")) root.removeAttribute("data-appya-split");
    }

    function hide() {
        folding.value = null;
        requested.value = false;
        deadline = 0;
        clearTimeout(pending);
        if (content.value?.hasAttribute("data-appya-split")) content.value.removeAttribute("data-appya-split");
    }

    function toggle() {
        if (folding.value) {
            for (const animation of folding.value) animation.reverse();
            folding.value = null;
            return;
        }
        if (requested.value) {
            // Keep the same strip, manual scroll position and current line
            // until the return trip finishes. No timer or cloned DOM.
            const trip = [];
            for (const child of content.value?.children || []) {
                for (const animation of child.getAnimations?.() || []) {
                    if (animation.animationName === "appYaLyricsEnter" || animation.animationName === "appYaPosterEnter")
                        trip.push(animation);
                }
            }
            if (!trip.length) return hide();
            folding.value = trip;
            for (const animation of trip) animation.reverse();
            Promise.allSettled(trip.map(animation => animation.finished)).then(() => {
                if (folding.value === trip) hide();
            });
            return;
        }
        const fullscreen = model();
        if (fullscreen?.isPlayQueueMode) fullscreen.hidePlayQueue?.();
        if (fullscreen?.isSyncLyricsMode) fullscreen.hideSyncLyrics?.();
        if (!content.value?.isConnected) {
            try {
                if (fullscreen?.showFullscreenPlayerModal) {
                    Promise.resolve(fullscreen.showFullscreenPlayerModal()).catch(() => {
                        if (requested.value && !content.value) { hide(); fallback(); }
                    });
                } else {
                    const trigger = doc.querySelector(openSelector);
                    if (!trigger) return fallback();
                    trigger.click();
                }
            } catch { return fallback(); }
        }
        requested.value = true;
        deadline = performance.now() + 1000;
        function waitForPlayer() {
            sync();
            if (requested.value && !content.value) pending = setTimeout(waitForPlayer, 50);
        }
        waitForPlayer();
    }

    function finish(track) {
        const fullscreen = model();
        const native = fullscreen?.syncLyrics;
        const handoff = visible.value && track && fullscreen?.isOpened && !fullscreen.isPlayQueueMode &&
            native?.isResolved && native.lines?.length && String(native.currentTrackId) === track.id;
        if (handoff && !fullscreen.isSyncLyricsMode) {
            try { fullscreen.showSyncLyrics?.(); } catch { return; }
            // Some client versions accept the call but cannot enter sync
            // mode for tracks without a native lyrics availability flag.
            if (!fullscreen.isSyncLyricsMode) return;
        }
        hide();
    }

    onBeforeUnmount(() => { hide(); detach(); });
    return { content, controls, visible, requested, folding, sync, toggle, finish };
}
