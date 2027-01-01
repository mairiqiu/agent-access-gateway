# Soybean Admin login

This is the gateway adapter for the official [Soybean Admin v2.3.1](https://github.com/soybeanjs/soybean-admin/tree/af8c2d7a8474920a502bfd9a4aa481fb98790b61) login page. The upstream MIT notice is in LICENSE and is retained in the production bundle via the existing UI build.

| Local module | Actual upstream source and integration |
| --- | --- |
| LoginPage.vue | [src/views/_builtin/login/index.vue](https://github.com/soybeanjs/soybean-admin/blob/af8c2d7a8474920a502bfd9a4aa481fb98790b61/src/views/_builtin/login/index.vue). Same WaveBg, centered NCard, header/logo/appearance switch, responsive widths, palette formulas and module title/body layout. The original application stores/router/module switch are replaced by gateway props, authentication states, and the gateway brand. The single Chinese UI has no language menu. |
| WaveBg.vue | [src/components/custom/wave-bg.vue](https://github.com/soybeanjs/soybean-admin/blob/af8c2d7a8474920a502bfd9a4aa481fb98790b61/src/components/custom/wave-bg.vue). Original paths, gradients, positions and computed palettes. Only the local path for the vendored color package and expanded Uno variant groups differ. No external images, scripts or fonts. |
| PwdLogin.vue | [src/views/_builtin/login/modules/pwd-login.vue](https://github.com/soybeanjs/soybean-admin/blob/af8c2d7a8474920a502bfd9a4aa481fb98790b61/src/views/_builtin/login/modules/pwd-login.vue): NForm/NFormItem/NInput, vertical NSpace and round block NButton. Single-password gateway; no demonstration accounts, registration, alternate login or recovery features. Submit, errors, accessible field, autofill and throttling use the existing gateway protocol. |
| ThemeSchemaSwitch | The previously integrated official theme switch under ../soybean-theme/. Its stored selection is shared with the authenticated shell. |

The official login utility classes are compiled by UnoCSS 66.13.0 (presetWind3 and the project's existing vendored upstream Soybean preset). The generated subset is scoped to this login. The only additional CSS is for viewport safe areas, widths below 348px, the gateway's product title/logo and the CSS reset absent from this trimmed app. The build does not depend on UnoCSS, install additional dependencies, or load a CDN.
