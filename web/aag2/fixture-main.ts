// Separate preview-only entry. Never imported by main.ts or production.
import { createApp } from "vue";
import App from "./App.vue";
import { createFixtureSource } from "./fixture/source";
import "../style.css";
const base =
  document.querySelector<HTMLMetaElement>('meta[name="aag-admin-path"]')
    ?.content || "";
if (!["127.0.0.1", "localhost", "[::1]"].includes(location.hostname))
  throw Error("Fixture is local-only");
createApp(App, {
  source: createFixtureSource(),
  logoUrl: base + "/logo.svg",
}).mount("#app");
