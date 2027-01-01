<!-- Soybean Admin v2.3.1: src/views/_builtin/login/modules/pwd-login.vue, reduced to the gateway's actual password flow (MIT). -->
<script setup>
import { NAlert, NButton, NForm, NFormItem, NInput, NSpace } from "naive-ui";
defineProps({ busy: Boolean, error: { type: String, default: "" } });
const password = defineModel("password", { type: String, required: true });
const emit = defineEmits(["submit"]);
</script>

<template>
  <NForm size="large" @submit.prevent="emit('submit')">
    <NFormItem path="password" label="管理员密码" label-for="aag-login-password">
      <NInput
        v-model:value="password"
        type="password"
        show-password-on="click"
        placeholder="输入管理员密码"
        :input-props="{
          id: 'aag-login-password',
          autocomplete: 'current-password',
          'aria-label': '管理员密码',
          'data-testid': 'login-password',
        }"
        :disabled="busy"
      />
    </NFormItem>
    <NSpace vertical :size="24">
      <NAlert v-if="error" :type="error === '已退出登录。' ? 'info' : 'warning'" data-testid="login-note" role="status">{{ error }}</NAlert>
      <NButton type="primary" size="large" round block attr-type="submit" :loading="busy" :disabled="!password || busy" data-testid="login-submit">登录授权台</NButton>
    </NSpace>
  </NForm>
</template>
