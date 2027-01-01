# Soybean Admin: upstream layout

Upstream: [soybeanjs/soybean-admin, v2.3.1](https://github.com/soybeanjs/soybean-admin/tree/v2.3.1).
Pinned upstream commit: `af8c2d7a8474920a502bfd9a4aa481fb98790b61`.
License: MIT — see the original [LICENSE](./LICENSE) (Copyright (c) 2021 Soybean).

**This is the actual upstream layout implementation.** The unchanged Vue component
`upstream/materials/src/libs/admin-layout/index.vue`, its CSS module, shared CSS
variable generator, and types are compiled in the gateway's normal Vue 3 build.
They implement the header/side/main slots, collapsed widths, placement, and layout
scrolling. See the original source paths below. The base layout and menu toggler
references are retained verbatim, for reviewability, under `upstream/components/`;
they are not imported as independent runtime components because they use the
upstream application's own stores, locales and global assets.

| Vendored file | Upstream path (v2.3.1) |
| --- | --- |
| `upstream/materials/src/libs/admin-layout/*` | `packages/materials/src/libs/admin-layout/*` |
| `upstream/materials/src/types/index.ts` | `packages/materials/src/types/index.ts` |
| `upstream/components/base-layout.vue` | `src/layouts/base-layout/index.vue` |
| `upstream/components/menu-toggler.vue` | `src/components/common/menu-toggler.vue` |
| `upstream/uno-preset/index.ts` | `packages/uno-preset/src/index.ts` |

Local adaptations (the `upstream/` sources are unchanged):

- `GatewayShell.vue` follows the official BaseLayout slot structure with
  `AdminLayout` in vertical/content-scroll mode, no router, tab, footer, theme
  store, or unrelated upstream application pages. Existing gateway data and menu
  entries are supplied through slots. A mobile media query (≤ 700px) disables
  the upstream simple mask/side panel and instead uses Naive UI's **actual
  left modal Drawer**, controlled by the calling page. The top-left hamburger,
  explicit close control, backdrop, Esc, focus trap/restoration and automatic
  navigation close do not depend on a mocked layout. Desktop invokes the
  core AdminLayout's `siderCollapse` model and width transitions.
- `MenuToggler.vue` adapts the source toggler's collapsed-state icon and
  bottom-start tooltip using the project's existing Naive UI buttons, local labels,
  and small bundled SVG strokes. It does not fetch icon assets.
- `shell.css` adds only the application's header/slot framing, safe area,
  focus indicator and drawer content styling.
- `utilities.generated.css` is the precise small **generated UnoCSS subset**
  for the official component, using its upstream locked UnoCSS 66.13.0,
  `presetWind3({ dark: "class" })`, and the unmodified Soybean custom preset.
  Utilities are scoped under `.aag-soy-shell`; there is no global preflight,
  CDN runtime, or UnoCSS dependency in the gateway's normal build.

Regenerate only when updating the vendored upstream version (Node 24+); normal
application builds consume the checked-in generated stylesheet:

~~~sh
tools_dir=$(mktemp -d)
npm install --prefix "$tools_dir" --ignore-scripts --no-audit --no-fund --package-lock=false --no-save @unocss/core@66.13.0 @unocss/preset-wind3@66.13.0
node web/vendor/soybean-layout/generate-utilities.mjs "$tools_dir/node_modules"
~~~
