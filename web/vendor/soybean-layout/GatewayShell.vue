<script setup lang="ts">
// A thin BaseLayout adapter: the rendering/spacing of the desktop shell is
// the unchanged official AdminLayout. Mobile uses Naive UI's modal drawer
// instead of the upstream lightweight CSS mask, with a controlled input
// for the parent application to close when a navigation entry is chosen.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { NButton, NDrawer } from "naive-ui";
import AdminLayout from "./upstream/materials/src/libs/admin-layout/index.vue";
import MenuToggler from "./MenuToggler.vue";
import DarkModeContainer from "../soybean-chrome/DarkModeContainer.vue";
import "./utilities.generated.css";
import "./shell.css";

defineOptions({ name: "GatewayShell" });
const props = withDefaults(defineProps<{ drawerOpen?: boolean }>(), {
  drawerOpen: false,
});
const emit = defineEmits<{ (e: "update:drawerOpen", open: boolean): void }>();
const media =
  typeof window === "undefined"
    ? null
    : window.matchMedia("(max-width: 700px)");
const mobile = ref(Boolean(media?.matches));
const collapsed = ref(false);
const drawerVisible = computed(() => mobile.value && props.drawerOpen);

function setDrawer(open: boolean) {
  // Do not carry an open drawer into desktop mode or reopen on resizing.
  emit("update:drawerOpen", Boolean(open && mobile.value));
}
function onResize(e: MediaQueryListEvent | MediaQueryList) {
  mobile.value = e.matches;
  if (!mobile.value) setDrawer(false);
}
async function restoreToggle() {
  await nextTick();
  if (mobile.value && !drawerVisible.value) {
    const el = document.querySelector<HTMLElement>(
      '[data-testid="mobile-menu-toggle"]',
    );
    if (el?.isConnected) el.focus({ preventScroll: true });
  }
}
onMounted(() => {
  if (media) {
    onResize(media);
    media.addEventListener("change", onResize);
  }
});
onBeforeUnmount(() => {
  media?.removeEventListener("change", onResize);
});
</script>

<template>
  <div class="aag-soy-shell" :class="{ 'aag-soy-shell-mobile': mobile }">
    <AdminLayout
      v-model:sider-collapse="collapsed"
      mode="vertical"
      scroll-mode="content"
      scroll-el-id="aag-shell-scroll"
      :is-mobile="mobile"
      :fixed-top="true"
      :header-height="56"
      :sider-visible="!mobile"
      :sider-width="220"
      :sider-collapsed-width="64"
      :tab-visible="false"
      :footer-visible="false"
      sider-class="aag-soy-layout-sider"
      content-class="aag-soy-layout-content"
    >
      <template #header>
        <DarkModeContainer class="aag-soy-header">
          <NButton
            v-if="mobile"
            quaternary
            class="aag-soy-toggle"
            data-testid="mobile-menu-toggle"
            :aria-expanded="drawerVisible"
            aria-label="打开导航菜单"
            aria-controls="aag-mobile-sider"
            @click="setDrawer(true)"
          >
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </NButton>
          <MenuToggler
            v-else
            :collapsed="collapsed"
            @toggle="collapsed = !collapsed"
          />
          <div class="aag-soy-header-content">
            <slot name="header" :mobile="mobile" :collapsed="collapsed" />
          </div>
        </DarkModeContainer>
      </template>
      <template #sider>
        <div
          v-if="!mobile"
          id="aag-desktop-sider"
          class="aag-soy-sider-slot"
          data-testid="sidebar-container"
          :data-collapsed="collapsed"
        >
          <slot name="sider" :collapsed="collapsed" :mobile="false" />
        </div>
      </template>
      <slot :mobile="mobile" :collapsed="collapsed" />
    </AdminLayout>
    <NDrawer
      :show="drawerVisible"
      placement="left"
      width="min(280px, calc(100vw - 32px))"
      :trap-focus="true"
      :auto-focus="true"
      :close-on-esc="true"
      :mask-closable="true"
      :show-mask="true"
      :block-scroll="true"
      class="aag-soy-drawer"
      aria-label="导航菜单"
      @update:show="setDrawer"
      @after-leave="restoreToggle"
    >
      <div v-if="mobile" class="aag-soy-drawer-panel">
        <div class="aag-soy-drawer-heading">
          <span>导航菜单</span>
          <NButton
            quaternary
            class="aag-soy-toggle"
            aria-label="关闭导航菜单"
            data-testid="mobile-menu-close"
            @click="setDrawer(false)"
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </NButton>
        </div>
        <div
          id="aag-mobile-sider"
          class="aag-soy-sider-slot"
          data-testid="sidebar-container"
          data-collapsed="false"
        >
          <slot name="sider" :collapsed="false" :mobile="true" />
        </div>
      </div>
    </NDrawer>
  </div>
</template>
