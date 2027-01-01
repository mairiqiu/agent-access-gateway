<script setup lang="ts">
import {
  NAlert,
  NButton,
  NCard,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NSpace,
  NTag,
} from "naive-ui";
import { onMounted, ref } from "vue";
import type { GatewaySource } from "../models";
const props = defineProps<{ source: GatewaySource; busy: boolean }>();
const error = ref(""),
  notice = ref(""),
  configured = ref<boolean | null>(null),
  saving = ref(false),
  show = ref(false),
  mode = ref<"set" | "generate">("generate"),
  draft = ref(""),
  newCode = ref("");
async function load() {
  try {
    configured.value = (await props.source.pairing()).configured;
  } catch (e) {
    configured.value = null;
    error.value = (e as Error).message;
  }
}
onMounted(load);
function open(select: "set" | "generate") {
  draft.value = "";
  newCode.value = "";
  error.value = "";
  notice.value = "";
  mode.value = select;
  show.value = true;
}
function close() {
  show.value = false;
  draft.value = "";
  newCode.value = "";
}
async function confirm() {
  if (saving.value || props.busy) return;
  if (mode.value === "set" && draft.value.length < 16) {
    error.value = "匹配码至少 16 个字符";
    return;
  }
  saving.value = true;
  error.value = "";
  try {
    const res = await props.source.changePairing(
      mode.value === "generate"
        ? { generate: true }
        : { matchingCode: draft.value },
    );
    configured.value = res.configured;
    draft.value = "";
    newCode.value = res.matchingCode || "";
    notice.value = "已更新匹配码，设备仍须提交并人工批准。";
    if (!newCode.value) close();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <NCard title="设备匹配码" :bordered="false" size="small" class="card-wrapper">
    <template #header-extra
      ><NTag
        :bordered="false"
        size="small"
        :type="
          configured === true
            ? 'success'
            : configured === false
              ? 'default'
              : 'warning'
        "
        >{{
          configured === null ? "状态未知" : configured ? "已配置" : "未配置"
        }}</NTag
      ></template
    >
    <p>
      设备通过 CLI
      请求登记。匹配码只允许提交申请，不代表信任或授权；更新匹配码不改变已批准设备身份。
    </p>
    <NSpace
      ><NButton
        type="primary"
        ghost
        :disabled="busy || saving || configured === null"
        data-testid="pair-generate-open"
        @click="open('generate')"
        >自动生成</NButton
      ><NButton
        :disabled="busy || saving || configured === null"
        data-testid="pair-set-open"
        @click="open('set')"
        >手动设置</NButton
      ></NSpace
    >
    <NAlert v-if="error && !show" type="error" class="mt-12px">{{
      error
    }}</NAlert>
    <NAlert v-if="notice && !show" type="success" class="mt-12px">{{
      notice
    }}</NAlert>
  </NCard>
  <NModal
    :show="show"
    preset="card"
    title="更新设备匹配码"
    :style="{ width: 'min(480px,calc(100vw - 28px))' }"
    :mask-closable="false"
    @update:show="(v) => !v && close()"
  >
    <NAlert v-if="error" type="error">{{ error }}</NAlert>
    <template v-if="newCode">
      <p>{{ notice }} 请安全保存新匹配码；关闭后不再显示原值。</p>
      <NInput
        :value="newCode"
        readonly
        type="password"
        show-password-on="click"
        data-testid="matching-code-output"
      />
      <NButton block type="primary" @click="close">完成</NButton>
    </template>
    <template v-else>
      <p>更换后，旧匹配码不能提交新的设备申请。已确认的设备不会被重新登记。</p>
      <NForm v-if="mode === 'set'"
        ><NFormItem label="新匹配码"
          ><NInput
            v-model:value="draft"
            type="password"
            show-password-on="click"
            placeholder="至少 16 字符"
            autocomplete="new-password" /></NFormItem
      ></NForm>
      <NSpace justify="end"
        ><NButton :disabled="saving" @click="close">取消</NButton
        ><NButton
          :loading="saving"
          :disabled="busy"
          type="primary"
          data-testid="pair-confirm"
          @click="confirm"
          >确认{{ mode === "generate" ? "生成" : "更换" }}</NButton
        ></NSpace
      >
    </template>
  </NModal>
</template>
