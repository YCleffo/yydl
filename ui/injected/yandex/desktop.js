"use strict";

// Native sidebar and header integration. The dialog itself mounts on demand.
(() => {
    const ICONS = {
        gear: (anchor) => { anchor.innerHTML = `<svg class="appYa-gear-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`; },
        music: `<svg class="appYa-toast-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
        warning: `<svg class="appYa-toast-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    };

    function showToast(message, error = false) {
        const toast = globalThis.appYaCore.showToast(message, { className: "appYa-toast", duration: 3000, error });
        if (!toast) return;
        toast.classList.toggle("appYa-toast-error", error);
        const icon = document.createElement("span");
        icon.className = "appYa-toast-icon";
        icon.setAttribute("aria-hidden", "true");
        icon.innerHTML = error ? ICONS.warning : ICONS.music;
        const text = document.createElement("span");
        text.className = "appYa-toast-text";
        text.textContent = message;
        toast.textContent = "";
        toast.appendChild(icon);
        toast.appendChild(text);
    }

    const isValidHeaderContainer = (el) => {
        if (!el) return false;
        if (
            el.closest?.(
                '[class*="PlayerBar"], [class*="BarBelow"], [class*="VibePlayer"], [class*="VibePlayerBar"], [class*="Footer"], [class*="Bottom"], [class*="Timeline"], [class*="Progress"]',
            )
        ) {
            return false;
        }
        if (typeof el.getBoundingClientRect === "function") {
            const rect = el.getBoundingClientRect();
            return (
                rect.width > 0 &&
                rect.height > 0 &&
                rect.top >= 0 &&
                rect.top < 150
            );
        }
        return true;
    };

    function syncSettingsButton(createSidebarItem, openSettingsModal) {
        const navGroup =
            document.querySelector(
                '[class*="NavbarDesktop_navigationGroup__"]',
            ) ||
            document.querySelector('aside [class*="navigationGroup"]') ||
            document.querySelector("aside ul");

        if (navGroup) {
            const items = Array.from(navGroup.children);
            let collNavItem =
                items.find((li) => {
                    if (
                        li.classList.contains("yandex-nav-vibe-recs") ||
                        li.classList.contains("appYa-nav-settings")
                    )
                        return false;
                    const text = li.textContent?.trim().toLowerCase() || "";
                    const link = li.querySelector?.("a");
                    const href = (
                        link?.getAttribute?.("href") || ""
                    ).toLowerCase();
                    const hasCollIcon = Boolean(
                        li.querySelector?.(
                            'use[*|href*="collection"], use[*|href*="heart"], use[*|href*="favorite"], svg[class*="collection" i], svg[class*="heart" i]',
                        ),
                    );
                    return (
                        text.includes("коллекц") ||
                        text.includes("колекц") ||
                        text.includes("collection") ||
                        text.includes("моя музыка") ||
                        href.includes("/collection") ||
                        href.includes("/users/") ||
                        hasCollIcon
                    );
                }) ||
                items.find(
                    (li) =>
                        !li.classList.contains("yandex-nav-vibe-recs") &&
                        !li.classList.contains("appYa-nav-settings"),
                ) ||
                null;
            if (collNavItem?.nextElementSibling?.classList.contains("yandex-nav-vibe-recs")) {
                collNavItem = collNavItem.nextElementSibling;
            }

            let settingsNavItem = navGroup.querySelector(".appYa-nav-settings");
            if (!settingsNavItem) {
                settingsNavItem = createSidebarItem(
                    "appYa-nav-settings appYa-settings-trigger", "AppYa", ICONS.gear, openSettingsModal,
                );
                settingsNavItem.setAttribute("data-appya-nav-settings", "true");

                if (collNavItem && collNavItem.parentNode) {
                    collNavItem.parentNode.insertBefore(
                        settingsNavItem,
                        collNavItem.nextSibling,
                    );
                } else {
                    navGroup.appendChild(settingsNavItem);
                }
            } else {
                const isDirectlyAfter =
                    (settingsNavItem.previousElementSibling &&
                        settingsNavItem.previousElementSibling ===
                        collNavItem) ||
                    (collNavItem &&
                        collNavItem.nextSibling === settingsNavItem);
                if (!isDirectlyAfter && collNavItem && collNavItem.parentNode) {
                    collNavItem.parentNode.insertBefore(
                        settingsNavItem,
                        collNavItem.nextSibling,
                    );
                }
            }

            const isOpen = document.documentElement
                ? document.documentElement.getAttribute("data-appya-page") === "settings"
                : Boolean(document.querySelector(".appya-settings-page"));
            if (isOpen) {
                settingsNavItem.classList.add("appYa-nav-settings-active");
                settingsNavItem.setAttribute("aria-current", "page");
            } else {
                settingsNavItem.classList.remove("appYa-nav-settings-active");
                settingsNavItem.setAttribute("aria-current", "false");
            }

            document.querySelector(".appYa-settings-fallback")?.remove();
            return;
        }

        // Without a sidebar, only attach settings to an actual page header.
        let btn = document.querySelector(".appYa-settings-fallback");

        // Never inject stray fixed fallback button if Vibe page / splash is active
        if (
            typeof document !== "undefined" &&
            document.querySelector?.(
                '[class*="VibePage_root"], [class*="VibePage_vibeAnimation"], [class*="VibeWidgetAnimation"]',
            )
        ) {
            if (btn) btn.remove();
            return;
        }

        const candidates = [
            document.querySelector('[class*="HeaderDesktop_userControls__"]'),
            document.querySelector('[class*="HeaderDesktop_controls__"]'),
            document.querySelector('[class*="UserNavigation_root__"]'),
            document.querySelector('[class*="UserNavigation"]'),
            document.querySelector('[class*="HeaderControls"]'),
            document.querySelector('[class*="Header_controls"]'),
            document.querySelector('[class*="TopBar_controls"]'),
            document.querySelector('header[class*="Header"]'),
        ].filter(Boolean);

        const userArea = candidates.find(isValidHeaderContainer);
        if (!userArea) {
            btn?.remove();
            return;
        }

        if (btn) {
            if (btn.parentElement !== userArea) {
                userArea.appendChild(btn);
            }
            return;
        }

        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "appYa-settings-trigger appYa-settings-fallback";
        const label = btn.appendChild(document.createElement("span"));
        label.className = "appYa-settings-fallback-label";
        label.textContent = "AppYa";
        btn.title = "Настройки AppYa Desktop";
        btn.setAttribute("aria-label", "Настройки AppYa Desktop");
        btn.addEventListener("click", () => openSettingsModal());
        userArea.appendChild(btn);
    }

    const api = { syncSettingsButton, showToast };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else globalThis.appYaDesktopControls = api;
})();
