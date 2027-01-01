<script setup>
/* Soybean Admin shared table actions; the injected slot is the page's policy-appropriate action. */
import { NButton, NIcon, NSpace } from "naive-ui";
import TableColumnSetting from "./TableColumnSetting.vue";
defineProps({ columns: { type: Array, required: true }, loading: Boolean });
const emit = defineEmits(["refresh", "toggle"]);
</script>
<template>
  <NSpace align="center" wrap justify="end" class="table-header-operation">
    <slot />
    <NButton size="small" :loading="loading" @click="emit('refresh')">
      <template #icon
        ><NIcon aria-hidden="true"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1L21 9m0-6v6h-6"
            /></svg></NIcon
      ></template>
      刷新
    </NButton>
    <TableColumnSetting
      :columns="columns"
      @toggle="(key, checked) => emit('toggle', key, checked)"
    />
  </NSpace>
</template>
