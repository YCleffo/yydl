import { mountView, openDialog } from "../renderer.js";
import EqualizerStudio from "./EqualizerStudio.vue";
import "./equalizer.css";
import StationsPage from "./StationsPage.vue";
import { openPage, syncPage } from "./pages.js";

export default {
    mountStudio(engine, target, options = {}) {
        return mountView(EqualizerStudio, { engine, ...options }, { target });
    },
    openEqualizer(engine, origin, closed) {
        return openDialog(EqualizerStudio, { engine, standalone: true }, opened => {
            if (!opened) closed();
        }, origin);
    },
    syncPage,
    openStations(readStations, onChange) {
        return openPage("stations", StationsPage, { readStations }, onChange);
    },
};
