<script setup>
// Adapted from Soybean Admin v2.3.1 theme-drawer/components/setting-item.vue.
defineOptions({ name: "SettingItem" });
defineProps({ label: { type: String, required: true } });
</script>

<template>
  <div class="soybean-setting-item">
    <div class="soybean-setting-label">
      <span>{{ label }}</span>
      <slot name="suffix" />
    </div>
    <slot />
  </div>
</template>
