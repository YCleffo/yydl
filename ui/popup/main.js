import { createApp } from "../renderer.js";
import { createPopup } from "./createPopup.js";
import PopupPage from "./PopupPage.vue";
import "./popup.css";

export const popup = createPopup(chrome, globalThis.appYaCore);
const app = createApp(PopupPage, { popup });
app.onUnmount(popup.stop);
app.mount(document.getElementById("app"));
popup.start();
window.addEventListener("pagehide", () => app.unmount(), { once: true });
