// Adapted from Soybean Admin v2.3.1 src/store/modules/theme/{index,shared}.ts
// and src/theme/settings.ts (MIT). See PROVENANCE.md.
import { computed, onScopeDispose, ref, watch, watchEffect } from "vue";
import { darkTheme } from "naive-ui";
import { addColorAlpha, getPaletteColorByNumber, getRgb } from "./color";
import "./theme.css";

const STORAGE_KEY = "aag-soybean-theme-v1";
const MODE = ["light", "dark", "auto"];
const HEX = /^#[a-f0-9]{6}$/i;
// Semantic colors are not preferences. Keep high-contrast light-mode states;
// the actual Naive dark theme supplies its corresponding fixed state colors.
const FIXED_LIGHT_STATES = {
  info: "#1859bc",
  success: "#157756",
  warning: "#9a5a00",
  error: "#bd3737",
};
const DEFAULT_SETTINGS = {
  themeScheme: "light",
  recommendColor: false,
  themeColor: "#646cff",
  themeRadius: 6,
};
const validColor = (value) => typeof value === "string" && HEX.test(value);
function colorOr(value, fallback) {
  return validColor(value) ? value.toLowerCase() : fallback;
}
function sanitize(input) {
  const value = input && typeof input === "object" ? input : {};
  const bool = (key) =>
    typeof value[key] === "boolean" ? value[key] : DEFAULT_SETTINGS[key];
  return {
    themeScheme: MODE.includes(value.themeScheme)
      ? value.themeScheme
      : DEFAULT_SETTINGS.themeScheme,
    recommendColor: bool("recommendColor"),
    themeColor: colorOr(value.themeColor, DEFAULT_SETTINGS.themeColor),
    themeRadius:
      Number.isInteger(value.themeRadius) &&
      value.themeRadius >= 0 &&
      value.themeRadius <= 16
        ? value.themeRadius
        : DEFAULT_SETTINGS.themeRadius,
  };
}
function initThemeSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return sanitize(raw && raw.length <= 4096 ? JSON.parse(raw) : undefined);
  } catch {
    return sanitize();
  }
}

/** Original Soybean scene palette (src/store/modules/theme/shared.ts). */
function paletteColor(color, number, recommendColor) {
  // Recommended colors come from the retained upstream palette package.
  // Extreme custom colors must not crash the application or produce bad CSS.
  try {
    const recommended = getPaletteColorByNumber(color, number, recommendColor);
    if (validColor(recommended)) return recommended;
  } catch {
    /* use the upstream ordinary palette */
  }
  return colorOr(getPaletteColorByNumber(color, number, false), color);
}
function getNaiveThemeColors(colors, recommendColor = false) {
  const colorActions = [
    { scene: "", handler: (color) => color },
    { scene: "Suppl", handler: (color) => color },
    {
      scene: "Hover",
      handler: (color) => paletteColor(color, 500, recommendColor),
    },
    {
      scene: "Pressed",
      handler: (color) => paletteColor(color, 700, recommendColor),
    },
    { scene: "Active", handler: (color) => addColorAlpha(color, 0.1) },
  ];
  const result = {};
  Object.entries(colors).forEach(([type, value]) => {
    colorActions.forEach((action) => {
      result[type + "Color" + action.scene] = action.handler(value);
    });
  });
  return result;
}
function getNaiveTheme(colors, settings, darkMode) {
  return {
    common: {
      ...(darkMode ? {} : getNaiveThemeColors(FIXED_LIGHT_STATES, false)),
      ...getNaiveThemeColors(colors, settings.recommendColor),
      borderRadius: settings.themeRadius + "px",
    },
    LoadingBar: { colorLoading: colors.primary },
    Tag: { borderRadius: settings.themeRadius + "px" },
  };
}

/** Per-document nonced style, limited to validated color/radius values. */
function applyThemeTokens(color, radius) {
  const nonce = document.querySelector('meta[name="aag-style-nonce"]')?.content;
  // The Worker inserts this nonce, never API data or stored preferences.
  // Without a document nonce use the static CSS defaults, not a style tag.
  if (
    !nonce ||
    !/^[A-Za-z0-9+/_-]{16,128}={0,2}$/.test(nonce) ||
    !validColor(color) ||
    !Number.isInteger(radius) ||
    radius < 0 ||
    radius > 16
  )
    return;
  const { r, g, b } = getRgb(color);
  if (
    ![r, g, b].every(
      (value) => Number.isInteger(value) && value >= 0 && value <= 255,
    )
  )
    return;
  const id = "aag-soybean-theme-tokens";
  let node = document.getElementById(id);
  if (!node) {
    node = document.createElement("style");
    node.id = id;
    node.nonce = nonce;
    document.head.appendChild(node);
  }
  if (node.tagName !== "STYLE" || node.nonce !== nonce) return;
  node.textContent =
    ":root{--aag-theme-primary:" +
    color +
    ";--aag-theme-primary-rgb:" +
    r +
    " " +
    g +
    " " +
    b +
    ";--aag-theme-radius:" +
    radius +
    "px}";
}

/**
 * Appearance-only adaptation of upstream useThemeStore, without application
 * auth or unrelated store state. Only the allowlisted values are persistent.
 */
export function useSoybeanTheme() {
  const settings = ref(initThemeSettings());
  const themeSettingsOpen = ref(false);
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const osTheme = ref(media.matches ? "dark" : "light");
  const updateOS = (event) => {
    osTheme.value = event.matches ? "dark" : "light";
  };
  if (media.addEventListener) media.addEventListener("change", updateOS);
  else media.addListener?.(updateOS); // older WebKit
  onScopeDispose(() => {
    if (media.removeEventListener)
      media.removeEventListener("change", updateOS);
    else media.removeListener?.(updateOS);
  });
  const mode = computed(() => settings.value.themeScheme);
  const darkMode = computed(() =>
    mode.value === "auto" ? osTheme.value === "dark" : mode.value === "dark",
  );
  const theme = computed(() => (darkMode.value ? darkTheme : undefined));
  const themeColors = computed(() => ({ primary: settings.value.themeColor }));
  const themeOverrides = computed(() =>
    getNaiveTheme(themeColors.value, settings.value, darkMode.value),
  );
  function setMode(value) {
    if (MODE.includes(value)) settings.value.themeScheme = value;
  }
  function toggleMode() {
    const index = MODE.indexOf(settings.value.themeScheme);
    setMode(MODE[(index + 1) % MODE.length]);
  }
  function setRadius(radius) {
    if (Number.isInteger(radius) && radius >= 0 && radius <= 16)
      settings.value.themeRadius = radius;
  }
  function updateThemeColors(key, color) {
    if (!validColor(color)) return;
    if (key !== "primary") return;
    const input = color.toLowerCase();
    const value = settings.value.recommendColor
      ? paletteColor(input, 500, true)
      : input;
    settings.value.themeColor = value;
  }
  function setFlag(key, value) {
    if (key === "recommendColor" && typeof value === "boolean")
      settings.value.recommendColor = value;
  }
  function reset() {
    settings.value = sanitize();
  }
  watch(
    settings,
    (value) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitize(value)));
      } catch {
        /* Cosmetic settings still work if browser storage is disabled. */
      }
    },
    { deep: true, flush: "sync" },
  );
  watchEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = darkMode.value ? "dark" : "light";
    root.dataset.themeMode = mode.value;
    root.classList.toggle("dark", darkMode.value);
    applyThemeTokens(themeColors.value.primary, settings.value.themeRadius);
  });
  return {
    settings,
    themeSettingsOpen,
    mode,
    darkMode,
    theme,
    themeColors,
    themeOverrides,
    setMode,
    toggleMode,
    setRadius,
    setFlag,
    updateThemeColors,
    reset,
    openThemeDrawer: () => {
      themeSettingsOpen.value = true;
    },
  };
}
