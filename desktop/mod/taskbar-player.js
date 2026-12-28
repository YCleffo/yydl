"use strict";

(() => {
    const player = [
        'section[aria-label="Плеер"]',
        '[class*="PlayerBarDesktop_root__"]',
        '[class*="PlayerBarDesktopWithBackgroundProgressBar_root__"]',
        '[class*="PlayerBar_root__"]',
        '[class*="BaseSonataControlsDesktop_root__"]',
        '[class*="VibePlayerControls_root__"]',
        '[class*="VibePage_player__"]',
        '[class*="FullscreenPlayer_root__"]',
        '[class*="SonataFullscreenControlsDesktop_root__"]',
    ].join(", ");
    const selectors = {
        previous: 'button[data-test-id="PREVIOUS_TRACK_BUTTON"], button[aria-label="Предыдущая песня"]',
        next: 'button[data-test-id="NEXT_TRACK_BUTTON"], button[aria-label="Следующая песня"]',
        pause: 'button[data-test-id="PAUSE_BUTTON"], button[aria-label="Пауза"]',
        play: 'button[data-test-id="PLAY_BUTTON"], button[aria-label="Воспроизведение"]',
    };
    const controls = Object.values(selectors).join(", ");

    function findControls(doc) {
        // Track rows have their own play buttons. Only use the active player's controls.
        for (const bar of doc.querySelectorAll(player)) {
            const pause = bar.querySelector(selectors.pause);
            const toggle = pause || bar.querySelector(selectors.play);
            if (toggle) {
                return {
                    previous: bar.querySelector(selectors.previous),
                    toggle,
                    next: bar.querySelector(selectors.next),
                    playing: Boolean(pause),
                };
            }
        }
        return null;
    }

    function enabled(button) {
        return Boolean(button && !button.disabled && button.getAttribute("aria-disabled") !== "true");
    }

    function observeTaskbar(bridge, doc) {
        let lastState;
        function update() {
            const buttons = findControls(doc);
            const state = buttons && {
                previous: enabled(buttons.previous),
                toggle: enabled(buttons.toggle),
                next: enabled(buttons.next),
                playing: buttons.playing,
            };
            const key = JSON.stringify(state);
            if (key === lastState) return;
            lastState = key;
            bridge.sendTaskbar(state);
        }

        bridge.onTaskbarCommand((command) => {
            if (!["previous", "toggle", "next"].includes(command)) return;
            const button = findControls(doc)?.[command];
            if (enabled(button)) button.click();
        });

        const observer = new MutationObserver((changes) => {
            for (const change of changes) {
                if (change.target.matches?.(controls) ||
                    [...change.addedNodes, ...change.removedNodes].some((node) =>
                        node.matches?.(controls) || node.querySelector?.(controls))) {
                    update();
                    break;
                }
            }
        });
        observer.observe(doc.documentElement, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ["data-test-id", "aria-label", "disabled", "aria-disabled"],
        });
        update();
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = { observeTaskbar };
    } else if (window.appYaDesktop?.sendTaskbar && !window.__appYaTaskbarInstalled) {
        window.__appYaTaskbarInstalled = true;
        observeTaskbar(window.appYaDesktop, document);
    }
})();
