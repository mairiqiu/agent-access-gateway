import { createApp } from "vue";
import App from "./App.vue";
import { createWireSource } from "./wire-source";
import "../style.css";
const base =
  document.querySelector<HTMLMetaElement>('meta[name="aag-admin-path"]')
    ?.content || "";
createApp(App, {
  source: createWireSource(base),
  logoUrl: base + "/logo.svg",
}).mount("#app");
