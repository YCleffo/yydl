import { onBeforeUnmount, onMounted } from "vue";

// Windows can report the same gesture as mouseup, auxclick and app-command.
// Keep the guard across page changes as the destination may already be mounted.
let last;

export function usePageNavigation(page, bridge, escape, step) {
    function navigate(direction, via) {
        if (direction !== -1 && direction !== 1) return;
        if (page.value?.closest?.("[inert]") || document.querySelector(".appya-vibe-settings-overlay, dialog[open]")) return;
        const at = performance.now();
        if (last?.direction === direction && last.via !== via && at - last.at < 220) return;
        last = { direction, via, at };
        step(direction);
    }

    function intercept(event) {
        if (event.defaultPrevented || page.value?.closest?.("[inert]") ||
            document.querySelector(".appya-vibe-settings-overlay, dialog[open]")) return;
        let direction;
        if (event.type === "keydown") {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopImmediatePropagation();
                if (!event.repeat) escape();
                return;
            }
            if (event.key === "BrowserBack" || (event.altKey && event.key === "ArrowLeft")) direction = -1;
            if (event.key === "BrowserForward" || (event.altKey && event.key === "ArrowRight")) direction = 1;
        } else if (event.button === 3 || event.button === 4) {
            direction = event.button === 3 ? -1 : 1;
        }
        if (!direction) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type !== "mousedown" && !event.repeat) navigate(direction, event.type);
    }

    const events = ["keydown", "mousedown", "mouseup", "auxclick"];
    const unsubscribe = bridge?.onSettingsNavigation?.(direction => navigate(direction, "native"));
    onMounted(() => {
        for (const type of events) window.addEventListener(type, intercept, true);
        page.value.focus?.({ preventScroll: true });
    });
    onBeforeUnmount(() => {
        for (const type of events) window.removeEventListener(type, intercept, true);
        unsubscribe?.();
    });
}
