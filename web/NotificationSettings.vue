<script setup>
import { computed, onMounted, ref } from "vue";
import {
  NCard,
  NAlert,
  NButton,
  NForm,
  NFormItem,
  NInput,
  NCheckbox,
  NTag,
  NSpin,
} from "naive-ui";
const props = defineProps({
  api: { type: Function, required: true },
  locked: Boolean,
});
const spec = {
  bark: {
    name: "Bark",
    label: "设备 Key",
    help: "在 Bark 的推送地址中复制设备 Key，不要粘贴整个 URL。仅支持 api.day.app。",
  },
  telegram: {
    name: "Telegram",
    label: "Bot Token",
    help: "先在 Telegram 中向自己的 Bot 发送 /start，再填 Bot Token 和接收通知的数字 Chat ID。",
  },
  pushplus: {
    name: "PushPlus",
    label: "推送 Token",
    help: "填写 PushPlus 个人中心的推送 Token。",
  },
  serverchan: {
    name: "Server酱",
    label: "Turbo SendKey",
    help: "使用 Server酱 Turbo 版、以 SCT 开头的 SendKey。不支持 Max 和旧版 3 的 Key。",
  },
};
const rows = ref([]),
  p = ref("bark"),
  enabled = ref(false),
  key = ref(""),
  chat = ref(""),
  busy = ref(false),
  loading = ref(true),
  msg = ref(""),
  error = ref(""),
  confirmClear = ref(false);
const current = computed(() => rows.value.find((x) => x.provider === p.value));
const frozen = computed(() => !!props.locked || busy.value || loading.value);
const labels = {
  none: "未配置",
  worker: "现有 Worker Secret",
  settings: "已保存凭据",
};
function reset() {
  enabled.value = !!current.value?.enabled;
  key.value = "";
  chat.value = "";
  confirmClear.value = false;
}
function choose(id) {
  if (frozen.value || id === p.value) return;
  p.value = id;
  msg.value = error.value = "";
  reset();
}
async function load() {
  loading.value = true;
  error.value = "";
  try {
    const res = await props.api("/admin/notifications");
    rows.value = res.channels;
    reset();
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
async function act(op) {
  if (frozen.value || !current.value) return;
  const row = current.value,
    provider = p.value;
  error.value = msg.value = "";
  const body = { provider, op, rev: row.rev };
  if (op === "save") {
    body.enabled = enabled.value;
    if (key.value || (provider === "telegram" && chat.value)) {
      if (!key.value || (provider === "telegram" && !chat.value)) {
        error.value = "更换 Telegram 凭据时，请同时填写 Bot Token 和 Chat ID。";
        return;
      }
      body.credentials = {
        key: key.value,
        ...(provider === "telegram" ? { chat: chat.value } : {}),
      };
    } else if (body.enabled && !row.configured) {
      error.value = "启用前请先填写此渠道的凭据。";
      return;
    }
  }
  if (op === "clear" && !confirmClear.value) {
    confirmClear.value = true;
    return;
  }
  busy.value = true;
  try {
    const r = await props.api("/admin/notifications", body);
    if (op === "test") {
      if (r.status === "accepted")
        msg.value = "服务商已接受测试消息，请在手机上确认是否收到。";
      else
        error.value =
          "测试未被服务商确认。请核对凭据、接收端和网络，稍后再试。";
    } else {
      rows.value = rows.value.map((x) =>
        x.provider === provider ? r.channel : x,
      );
      reset();
      msg.value =
        op === "clear"
          ? "已清除凭据并停用此渠道。"
          : "已保存。保存本身不会发送通知。";
    }
  } catch (e) {
    if (e.status === 409) {
      await load();
      error.value = "配置已改变，已重新载入。请确认后重试。";
    } else if (e.status === 400)
      error.value = "凭据格式不正确。请按本渠道说明填写，不要粘贴完整链接。";
    else if (e.status === 429) error.value = "测试过于频繁，请等 30 秒再试。";
    else error.value = e.message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <NCard :bordered="false" class="section-card">
    <template #header>通知设置</template>
    <p class="security-footnote">
      可同时启用多个渠道。新申请只触发提醒，不会自动批准；请从自己的书签打开管理页。
    </p>
    <div class="notify-choices" aria-label="选择通知渠道">
      <NButton
        v-for="(s, id) in spec"
        :key="id"
        :type="p === id ? 'primary' : 'default'"
        :secondary="p !== id"
        :aria-pressed="p === id"
        :disabled="frozen"
        @click="choose(id)"
        :data-testid="'notify-select-' + id"
      >
        {{ s.name
        }}<span v-if="rows.some((x) => x.provider === id && x.enabled)">
          · 开</span
        >
      </NButton>
    </div>
    <NSpin v-if="loading" size="small" />
    <template v-else-if="current">
      <div class="record-head">
        <strong>{{ spec[p].name }}</strong
        ><NTag size="small" :type="current.enabled ? 'success' : 'default'">{{
          current.enabled ? "已启用" : "未启用"
        }}</NTag
        ><span class="section-meta">{{ labels[current.source] }}</span>
      </div>
      <p class="record-meta">{{ spec[p].help }}</p>
      <NForm @submit.prevent="act('save')">
        <NFormItem :label="spec[p].label"
          ><NInput
            type="password"
            v-model:value="key"
            :disabled="frozen"
            :placeholder="
              current.configured ? '已保存，留空保留原值' : '请输入凭据'
            "
            :input-props="{
              autocomplete: 'new-password',
              'data-testid': 'notify-key',
              spellcheck: false,
              autocapitalize: 'none',
            }"
        /></NFormItem>
        <NFormItem v-if="p === 'telegram'" label="接收通知的 Chat ID"
          ><NInput
            v-model:value="chat"
            type="password"
            :disabled="frozen"
            :placeholder="
              current.configured ? '已保存，留空保留原值' : '数字 ID，如 -100…'
            "
            :input-props="{
              autocomplete: 'off',
              'data-testid': 'notify-chat',
              spellcheck: false,
            }"
        /></NFormItem>
        <NCheckbox
          v-model:checked="enabled"
          :disabled="frozen"
          data-testid="notify-enabled"
          >有新申请时通过此渠道提醒我</NCheckbox
        >
        <div class="notify-actions">
          <NButton
            type="primary"
            attr-type="submit"
            size="large"
            :disabled="frozen"
            data-testid="notify-save"
            >保存设置</NButton
          >
          <NButton
            size="large"
            :disabled="frozen || !current.configured || !!key || !!chat"
            data-testid="notify-test"
            @click="act('test')"
            >发送测试通知</NButton
          >
          <NButton
            quaternary
            type="error"
            :disabled="frozen || !current.configured"
            @click="act('clear')"
            >{{ confirmClear ? "确认清除并停用" : "清除凭据" }}</NButton
          >
          <NButton
            v-if="confirmClear"
            quaternary
            @click="confirmClear = false"
            :disabled="frozen"
            >取消</NButton
          >
        </div>
      </NForm>
      <p class="security-footnote">
        凭据不回显。测试按钮会使用已保存的凭据发送一条消息，即使尚未启用自动提醒。
      </p>
    </template>
    <NAlert
      v-if="msg"
      type="success"
      class="feedback"
      data-testid="notify-feedback"
      >{{ msg }}</NAlert
    >
    <NAlert
      v-if="error"
      type="error"
      class="feedback"
      data-testid="notify-error"
      >{{ error }}</NAlert
    >
    <NButton v-if="!loading && !current" @click="load">重新加载</NButton>
  </NCard>
</template>
