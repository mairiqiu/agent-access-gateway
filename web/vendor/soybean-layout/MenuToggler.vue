<script lang="ts" setup>
// Adapted from Soybean Admin v2.3.1 src/components/common/menu-toggler.vue:
// retain its collapsed-state icon/tooltip behavior without app-specific alias
// components, translations, or iconify's remotely-resolved icon catalogue.
import { computed } from "vue";
import { NButton, NTooltip } from "naive-ui";

defineOptions({ name: "MenuToggler" });
const props = withDefaults(defineProps<{ collapsed?: boolean }>(), {
  collapsed: false,
});
const emit = defineEmits<{ (e: "toggle"): void }>();
const label = computed(() => (props.collapsed ? "展开侧边栏" : "收起侧边栏"));
</script>

<template>
  <NTooltip trigger="hover" placement="bottom-start">
    <template #trigger>
      <NButton
        quaternary
        class="aag-soy-toggle"
        data-testid="desktop-sider-toggle"
        :aria-expanded="!collapsed"
        :aria-label="label"
        aria-controls="aag-desktop-sider"
        @click="emit('toggle')"
      >
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path v-if="collapsed" d="M4 5h16M4 12h9M4 19h16M16 9l3 3-3 3" />
          <path v-else d="M4 5h16M11 12h9M4 19h16M8 9l-3 3 3 3" />
        </svg>
      </NButton>
    </template>
    {{ label }}
  </NTooltip>
</template>
