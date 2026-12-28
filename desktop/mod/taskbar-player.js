"use strict";

(() => {
    const { controls, enabled, findControls } = typeof module !== "undefined" && module.exports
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
