# Soybean Admin application chrome

MIT, soybeanjs/soybean-admin v2.3.1, commit
[`af8c2d7`](https://github.com/soybeanjs/soybean-admin/tree/af8c2d7a8474920a502bfd9a4aa481fb98790b61).
See LICENSE. The components below run in the actual admin application.

| Used here | Official source | Gateway adaptation |
| --- | --- | --- |
| DarkModeContainer.vue | src/components/common/dark-mode-container.vue | Source copied unchanged. Gateway theme tokens color the host. |
| GlobalSider.vue | src/layouts/modules/global-sider/index.vue, global-logo/index.vue, global-menu/modules/vertical-menu.vue | Upstream container, 32px SystemLogo slot, title and vertical NMenu with indent 18; five real gateway views. Native Naive UI scrolling replaces Simplebar. Logo returns to the authenticated approvals view, never public game or an external route. |
| GlobalHeader.vue, GatewayShell.vue | src/layouts/modules/global-header/index.vue, global-breadcrumb/index.vue | Upstream vertical layout header with breadcrumb and right-hand controls, using only the current gateway view. The toggler stays in the upstream layout adapter so it can control the existing modal mobile drawer. |
| UserAvatar.vue | src/layouts/modules/global-header/components/user-avatar.vue | Native logged-in NDropdown → ButtonIcon. The single administrator has only the existing sign-out action; no profile or register links. |
| ButtonIcon.vue | src/components/custom/button-icon.vue | Same NTooltip-trigger/NButton structure, local icons and translated labels. No remote icons. |
| web/NotificationSettings.vue | src/layouts/modules/theme-drawer/index.vue, components/setting-item.vue, modules/general/modules/global-settings.vue | Upstream NTabs segment/NTab and SettingItem/NSwitch setting pattern with the gateway's existing credential form. The self-hosted Bark and approval-link warnings remain. No new provider or auth flow. |
| Sizing and content | src/theme/settings.ts and src/layouts/modules/global-content/index.vue | Standard 56px header, 220px sider, 64px collapsed sider, 16px content padding and header/sider elevation. Mobile drawer has touch targets and safe-area insets. |
