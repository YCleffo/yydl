import { mountView } from "../renderer.js";
import { openPage } from "../yandex/pages.js";
import yandex from "../yandex/views.js";
import SettingsPage from "./settings/SettingsPage.vue";
import LyricsPanel from "./lyrics/LyricsPanel.vue";
import PlaylistSearch from "./playlist/PlaylistSearch.vue";
import { findPlaylist, nativeCatalog } from "./playlist/catalog.mjs";
import { learnLyrics } from "./playlist/language.mjs";
import "./desktop.css";

function mountLyrics(doc, host) {
    const { view, remove } = mountView(LyricsPanel, { host }, { doc });
    return {
        draw: view.draw,
        isOpen: view.isOpen,
        close(track) {
            view.finish(track);
            remove();
        },
    };
}

function openSettings(host) {
    return openPage("settings", SettingsPage, { host }, host.sync);
}

function mountPlaylistSearch(root) {
    const input = root.matches("input") ? root : root.querySelector("input");
    if (!input) return;
    const catalog = nativeCatalog(findPlaylist(input));
    if (!catalog) return;
    const host = document.createElement("div");
    host.className = "appya-pl-host";
    root.before(host);
    const native = {
        root, input,
        reset() {
            // Cancel a queued native query through the same React change handler.
            if (input.value) {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "");
                input.dispatchEvent(new Event("input", { bubbles: true }));
            }
            root.querySelector('[data-test-id="SEARCH_PLAYLIST_INPUT_RESET_BUTTON"]')?.click();
        },
    };
    try {
        const app = mountView(PlaylistSearch, { catalog, native, host }, { target: host });
        root.setAttribute("data-appya-search-hidden", "");
        return { root, host, catalog, ...app };
    } catch (error) {
        host.remove();
        throw error;
    }
}

export default { ...yandex, mountLyrics, openSettings, mountPlaylistSearch, learnLyrics };
