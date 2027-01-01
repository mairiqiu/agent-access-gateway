<script setup>
// Adapted from Soybean Admin v2.3.1 theme-drawer/modules/appearance/index.vue.
import ThemeColor from "./ThemeColor.vue";
import ThemeRadius from "./ThemeRadius.vue";
import ThemeSchema from "./ThemeSchema.vue";
defineOptions({ name: "AppearanceSettings" });
defineProps({ controller: { type: Object, required: true } });
</script>
<template>
  <div class="soybean-appearance">
    <ThemeSchema :controller="controller" />
    <ThemeColor :controller="controller" />
    <ThemeRadius :controller="controller" />
  </div>
</template>
