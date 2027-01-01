<script setup>
import { computed, onMounted, ref } from "vue";
import SettingItem from "./vendor/soybean-theme/components/SettingItem.vue";
import { canonicalApprovalOrigin } from "../shared/approval-links.mjs";
import {
  NCard,
  NAlert,
  NButton,
  NForm,
  NFormItem,
  NInput,
  NSwitch,
  NSpace,
  NText,
  NTabs,
  NTab,
  NRadioGroup,
  NRadio,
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
    help: "选定 Bark 服务器后，请填写在该服务器注册的设备 Key。",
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
  barkMode = ref("custom"),
  server = ref(""),
  linkOn = ref(false),
  linkOrigin = ref(""),
  busy = ref(false),
  loading = ref(true),
  msg = ref(""),
  error = ref(""),
  confirmClear = ref(false);
const current = computed(() => rows.value.find((x) => x.provider === p.value));
const frozen = computed(() => !!props.locked || busy.value || loading.value);
const changedMode = computed(
  () =>
    p.value === "bark" &&
    barkMode.value !== (current.value?.barkMode || "custom"),
);
const dirty = computed(
  () =>
    !!key.value ||
    !!chat.value ||
    !!server.value ||
    changedMode.value ||
    (p.value === "bark" &&
      (linkOn.value ? linkOrigin.value : null) !==
        (current.value?.linkOrigin || null)) ||
    enabled.value !== !!current.value?.enabled,
);
const labels = {
  none: "未配置",
  worker: "现有 Worker Secret",
  settings: "已保存凭据",
};
function reset() {
  enabled.value = !!current.value?.enabled;
  key.value = "";
  server.value = "";
  barkMode.value = current.value?.barkMode || "custom";
  linkOn.value = !!current.value?.linkOrigin;
  linkOrigin.value =
    current.value?.linkOrigin ||
    canonicalApprovalOrigin(window.location.origin) ||
    "";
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
    if (provider === "bark") {
      if (linkOn.value && !canonicalApprovalOrigin(linkOrigin.value)) {
        error.value = "请填写完整、公开的 HTTPS 管理站点域名，不带路径或参数。";
        return;
      }
      body.linkOrigin = linkOn.value ? linkOrigin.value : null;
    }
    if (
      provider === "bark" &&
      (key.value || server.value || changedMode.value)
    ) {
      if (!key.value || (barkMode.value === "custom" && !server.value.trim())) {
        error.value =
          barkMode.value === "custom"
            ? "设置或更换自建服务时，请同时填写服务器地址和该服务器的设备 Key。"
            : "切换到官方服务时，请重新填写官方服务的设备 Key。";
        return;
      }
      body.barkMode = barkMode.value;
      body.credentials = {
        key: key.value,
        ...(barkMode.value === "custom" ? { server: server.value.trim() } : {}),
      };
    } else if (key.value || (provider === "telegram" && chat.value)) {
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
      error.value =
        provider === "bark"
          ? "请核对服务器和设备 Key。地址仅支持公网 HTTPS 域名，可含反代路径，不能包含 Key、/push、查询参数或账号密码。"
          : "凭据格式不正确。请按本渠道说明填写，不要粘贴完整链接。";
    else if (e.status === 429) error.value = "测试过于频繁，请等 30 秒再试。";
    else error.value = e.message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <NCard
    title="通知设置"
    :bordered="false"
    size="small"
    class="notify-settings-panel"
  >
    <template #header-extra v-if="current">
      <NTag
        round
        :bordered="false"
        size="small"
        :type="current.enabled ? 'success' : 'default'"
      >
        {{ current.enabled ? "已启用" : "未启用" }}
      </NTag>
    </template>
    <NTabs
      class="soy-notify-tabs"
      :value="p"
      type="segment"
      size="medium"
      aria-label="通知渠道"
      @update:value="choose"
    >
      <NTab
        v-for="(channel, channelId) in spec"
        :key="channelId"
        :name="channelId"
        :disabled="frozen"
      >
        <span :data-testid="'notify-select-' + channelId">{{
          channel.name
        }}</span>
      </NTab>
    </NTabs>
    <NSpin v-if="loading" size="small" />
    <template v-else-if="current">
      <NForm
        class="soy-notify-form"
        label-placement="top"
        @submit.prevent="act('save')"
      >
        <NAlert type="info" :show-icon="true" class="soy-field-note">
          {{ spec[p].help }} 提醒不会自动批准申请。
        </NAlert>
        <NFormItem label="凭据状态">
          <NText depth="3">{{ labels[current.source] }}</NText>
        </NFormItem>
        <template v-if="p === 'bark'">
          <NFormItem label="推送服务">
            <NRadioGroup
              v-model:value="barkMode"
              :disabled="frozen"
              name="bark-service"
              @update:value="
                server = '';
                linkOn = false;
              "
            >
              <NRadio value="custom" data-testid="bark-custom">自建服务</NRadio>
              <NRadio value="official" data-testid="bark-official"
                >官方服务</NRadio
              >
            </NRadioGroup>
          </NFormItem>
          <NFormItem v-if="barkMode === 'custom'" label="自建服务器地址">
            <NInput
              v-model:value="server"
              :disabled="frozen"
              :placeholder="
                current.configured && current.barkMode === 'custom'
                  ? '地址已保存，留空不更改'
                  : 'https://bark.example.com'
              "
              :input-props="{
                autocomplete: 'off',
                spellcheck: false,
                autocapitalize: 'none',
                inputmode: 'url',
                'data-testid': 'bark-server',
              }"
            />
          </NFormItem>
          <p class="soy-field-help">
            {{
              barkMode === "custom"
                ? "只发到自建服务，不会回退到官方。地址不要带设备 Key 或 /push；修改时请同时填写地址和 Key。"
                : "仅在此模式使用 api.day.app；请填写在官方服务注册的设备 Key。"
            }}
          </p>
          <SettingItem class="soy-setting-row" label="点击通知打开对应审批页">
            <NSwitch
              v-model:value="linkOn"
              :disabled="frozen"
              data-testid="bark-approval-link"
              aria-label="点击通知打开对应审批页"
            />
          </SettingItem>
          <NFormItem v-if="linkOn" label="管理站点 HTTPS 地址">
            <NInput
              v-model:value="linkOrigin"
              :disabled="frozen"
              placeholder="https://gateway.example.com"
              :input-props="{
                'data-testid': 'bark-link-origin',
                autocomplete: 'off',
                spellcheck: false,
                autocapitalize: 'none',
                inputmode: 'url',
              }"
            />
          </NFormItem>
          <p v-if="linkOn" class="soy-field-help">
            启用后，当前管理入口路径（包括自定义路径）与申请记录 ID
            将发送给你选定的 Bark
            服务。请仅在信任该服务时开启。链接不含密码或授权凭证，必须登录后才能查看和批准。
          </p>
        </template>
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
        <SettingItem class="soy-setting-row" label="有新申请时通过此渠道提醒我">
          <NSwitch
            v-model:value="enabled"
            :disabled="frozen"
            data-testid="notify-enabled"
            aria-label="有新申请时通过此渠道提醒我"
          />
        </SettingItem>
        <NSpace wrap :size="8" align="center" class="soy-notify-actions">
          <NButton
            type="primary"
            attr-type="submit"
            :disabled="frozen"
            data-testid="notify-save"
            >保存设置</NButton
          >
          <NButton
            :disabled="frozen || !current.configured || dirty"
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
        </NSpace>
      </NForm>
      <p class="soy-field-help">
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

<style scoped>
.notify-settings-panel {
  min-width: 0;
  box-shadow: 0 1px 2px rgb(0 21 41 / 8%);
}
.soy-notify-tabs,
.soy-notify-form {
  max-width: 720px;
}
.soy-notify-form {
  margin-top: 16px;
}
.soy-field-note,
.soy-setting-row,
.soy-field-help {
  margin-block: 0 16px;
}
.soy-notify-actions {
  margin-block: 16px 8px;
}
.soy-field-help {
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
}
@media (max-width: 700px) {
  .soy-setting-row {
    gap: 8px;
  }
  .soy-field-help {
    overflow-wrap: anywhere;
  }
}
</style>
