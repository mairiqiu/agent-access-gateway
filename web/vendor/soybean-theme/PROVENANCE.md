# Soybean Admin appearance subsystem

This directory ports the actual MIT-licensed **Soybean Admin v2.3.1** source from
https://github.com/soybeanjs/soybean-admin/releases/tag/v2.3.1 (pinned upstream commit `af8c2d7a8474920a502bfd9a4aa481fb98790b61`).

Upstream source files retained/adapted:
- `src/layouts/modules/theme-drawer/index.vue` → `ThemeDrawer.vue`
- `src/layouts/modules/theme-drawer/modules/appearance/index.vue` → `components/AppearanceSettings.vue`
- `src/layouts/modules/theme-drawer/modules/appearance/modules/{theme-schema,theme-color,theme-radius}.vue` → `components/ThemeSchema.vue`, `components/ThemeColor.vue`, `components/ThemeRadius.vue`
- `src/layouts/modules/theme-drawer/components/setting-item.vue` → `components/SettingItem.vue`
- `src/components/common/theme-schema-switch.vue` → `ThemeSchemaSwitch.vue`
- `src/store/modules/theme/{index,shared}.ts` and `src/theme/settings.ts` → `useSoybeanTheme.js`
- `packages/color/src/**` → `color/**` (the upstream palette package, including its data and Ant Design/recommended palette calculations).

Adaptations for Agent Access Gateway: explicit Vue/Naive UI imports, standalone
composition API rather than the full application Pinia store, local Chinese
labels and self-contained SVG icons rather than Iconify/locales, ordinary
CSS instead of UnoCSS utilities. Only the appearance drawer was retained;
layout/demo/preset/external-link/watermark settings, grayscale/colour-weakness and customizable semantic status colors, and unrelated auth/router
logic were removed. The color-name lookup has a small exact-match guard and
palette calls fall back to ordinary upstream Ant Design palette if recommended
palette results are invalid. The existing application's CSP is preserved:
a validated palette is inserted only through a style element carrying the
document's official style nonce; static data attributes/classes drive theme
mode. Semantic warning/error/success/info colors are fixed for the security console and unaffected by primary color preferences. Persistence is restricted to an explicit
allowlist of cosmetic settings. The retained source is under the included
MIT license (Copyright (c) 2021 Soybean); upstream `colord` is a separate
dependency, pinned to the upstream version 2.14.1.
