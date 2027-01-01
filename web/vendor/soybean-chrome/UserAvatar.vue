<script setup>
/* Soybean Admin v2.3.1 global-header/components/user-avatar.vue.
   Single-user gateway: authenticated-only branch, no profile or register route. */
import { computed, h } from "vue";
import { NDropdown } from "naive-ui";
import ButtonIcon from "./ButtonIcon.vue";
defineProps({ busy: Boolean });
const emit = defineEmits(["logout"]);
const options = computed(() => [
  {
    key: "logout",
    label: () => h("span", { "data-testid": "logout" }, "退出登录"),
  },
]);
function handleDropdown(key) {
  if (key === "logout") emit("logout");
}
</script>

<template>
  <NDropdown
    placement="bottom-end"
    trigger="click"
    :options="options"
    @select="handleDropdown"
  >
    <div>
      <ButtonIcon
        aria-label="管理员菜单"
        aria-haspopup="menu"
        data-testid="user-menu"
        :disabled="busy"
      >
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="9.5" r="3" />
          <path d="M5.8 18.2a7.2 7.2 0 0 1 12.4 0" />
        </svg>
        <span class="soy-user-label">管理员</span>
      </ButtonIcon>
    </div>
  </NDropdown>
</template>

<style scoped>
.soy-user-label {
  font-size: 16px;
  font-weight: 500;
}
@media (max-width: 700px) {
  .soy-user-label {
    display: none;
  }
}
</style>
