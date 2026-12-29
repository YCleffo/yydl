import { mountView, openDialog } from "../renderer.js";
import EqualizerStudio from "./EqualizerStudio.vue";
import "./equalizer.css";
import StationsDialog from "./StationsDialog.vue";

export default {
    mountStudio(engine, target, header) {
        return mountView(EqualizerStudio, { engine, header }, { target });
    },
    openEqualizer(engine, origin, closed) {
        return openDialog(EqualizerStudio, { engine, standalone: true }, opened => {
            if (!opened) closed();
        }, origin);
    },
    openStations(readStations, onChange) {
        return openDialog(StationsDialog, { readStations }, onChange);
    },
};
