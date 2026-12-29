import { mountView, openDialog } from "../renderer.js";
import yandex from "../yandex/views.js";
import SettingsDialog from "./settings/SettingsDialog.vue";
import LyricsPanel from "./lyrics/LyricsPanel.vue";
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
    return openDialog(SettingsDialog, { host }, host.sync);
}

export default { ...yandex, mountLyrics, openSettings };
