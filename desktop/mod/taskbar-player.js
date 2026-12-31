"use strict";

(() => {
    const { controls, enabled, findControls, findTrackRow, playerSelector } = typeof module !== "undefined" && module.exports
        ? require("../../js/sites/yandex/player-dom.js") : globalThis.appYaYandexDom;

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

        // Virtualized rows share the player's PLAY_BUTTON and PAUSE_BUTTON.
        // Outside the player only a mounted or removed bar can change the taskbar.
        function affectsPlayer({ target, type, addedNodes, removedNodes }) {
            if (type === "attributes") {
                return target.matches(controls) && target.closest(playerSelector) && !findTrackRow(target);
            }
            if (findTrackRow(target)) return false;
            const selector = target.closest(playerSelector) ? controls : playerSelector;
            for (const nodes of [addedNodes, removedNodes]) {
                for (const node of nodes) {
                    if (node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))) return true;
                }
            }
            return false;
        }

        const observer = new MutationObserver((changes) => {
            if (changes.some(affectsPlayer)) update();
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
