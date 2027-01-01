<!-- Soybean Admin v2.3.1: src/views/_builtin/login/index.vue (MIT). -->
<script setup>
import { computed } from "vue";
import { NAlert, NButton, NCard, NSpace, NSpin } from "naive-ui";
import { getPaletteColorByNumber, mixColor } from "../soybean-theme/color";
import ThemeSchemaSwitch from "../soybean-theme/ThemeSchemaSwitch.vue";
import PwdLogin from "./PwdLogin.vue";
import WaveBg from "./WaveBg.vue";
import "./utilities.generated.css";
import "./login.css";

const props = defineProps({
  authState: { type: String, required: true },
  authBusy: Boolean,
  loginError: { type: String, default: "" },
  themeColor: { type: String, required: true },
  themeSchema: { type: String, required: true },
  darkMode: Boolean,
});
const password = defineModel("password", { type: String, required: true });
const emit = defineEmits(["submit", "retry", "switch-theme"]);
const bgThemeColor = computed(() =>
  props.darkMode ? getPaletteColorByNumber(props.themeColor, 600) : props.themeColor,
);
const bgColor = computed(() =>
  mixColor("#ffffff", props.themeColor, props.darkMode ? 0.5 : 0.2),
);
const title = computed(() => ({
  checking: "正在检查登录状态",
  unconfigured: "管理员密码未配置",
  error: "暂时无法连接",
})[props.authState] || "管理员登录");
</script>

<template>
  <div class="aag-soy-login">
    <div class="relative size-full flex-center overflow-hidden login-viewport" :style="{ backgroundColor: bgColor }">
      <WaveBg :theme-color="bgThemeColor" aria-hidden="true" />
      <NCard :bordered="false" class="relative z-4 w-auto rd-12px login-card">
        <div class="w-400px lt-sm:w-300px login-inner">
          <header class="flex-y-center justify-between">
            <div class="size-64px lt-sm:size-48px login-logo" aria-hidden="true">
              <slot name="logo" />
            </div>
            <h1 class="text-28px text-primary font-500 lt-sm:text-22px">Agent Access Gateway</h1>
            <div class="i-flex-col">
              <ThemeSchemaSwitch :theme-schema="themeSchema" :show-tooltip="false" class="text-20px lt-sm:text-18px" @switch="emit('switch-theme')" />
            </div>
          </header>
          <main class="pt-24px">
            <h2 class="text-18px text-primary font-medium">{{ title }}</h2>
            <div class="pt-24px">
              <NSpin v-if="authState === 'checking'" size="small" aria-label="正在检查登录状态" />
              <NSpace v-else-if="authState === 'error' || authState === 'unconfigured'" vertical :size="24">
                <NAlert v-if="authState === 'unconfigured'" type="warning" title="服务已锁定" data-testid="auth-unconfigured">
                  请管理员完成配置后重试。
                </NAlert>
                <NAlert v-else type="error" role="alert" data-testid="login-note">{{ loginError }}</NAlert>
                <NButton type="primary" round size="large" block :loading="authBusy" data-testid="auth-retry" @click="emit('retry')">重新检查</NButton>
              </NSpace>
              <PwdLogin v-else v-model:password="password" :busy="authBusy" :error="loginError" @submit="emit('submit')" />
            </div>
          </main>
        </div>
      </NCard>
    </div>
  </div>
</template>
