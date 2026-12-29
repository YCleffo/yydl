import { createApp } from "../renderer.js";
import OptionsPage from "./OptionsPage.vue";
import "./options.css";

const app = createApp(OptionsPage);
app.mount(document.getElementById("app"));
window.addEventListener("pagehide", () => app.unmount(), { once: true });
