<script setup lang="ts">
import { computed, ref } from 'vue'
import { chooseCredentialsPath, openCredentialsFolder, saveCredentials, state } from '../store'

const authToken = ref('')
const baseURL = ref('')
const saving = ref(false)

const credentialsPath = computed(() => state.snapshot?.credentialsPath ?? '')

async function submit(): Promise<void> {
  if (saving.value)
    return
  saving.value = true
  try {
    await saveCredentials(authToken.value.trim(), baseURL.value.trim())
  }
  finally {
    saving.value = false
  }
}

function cancel(): void {
  state.credentialsDialogVisible = false
}
</script>

<template>
  <div class="overlay">
    <div class="box">
      <div class="title">
        凭证设置
      </div>
      <label class="field">
        <span class="label">网关令牌</span>
        <input
          v-model="authToken"
          type="password"
          placeholder="粘贴网关令牌"
          autocomplete="off"
        >
      </label>
      <label class="field">
        <span class="label">Base URL</span>
        <input
          v-model="baseURL"
          placeholder="https://open.bigmodel.cn/api/anthropic"
          autocomplete="off"
        >
      </label>
      <div class="path-row">
        <span class="label">文件位置</span>
        <button class="path" :title="`${credentialsPath}(点击在资源管理器中打开)`" @click="openCredentialsFolder">
          {{ credentialsPath || '未确定' }}
        </button>
        <button title="选择另一个 credentials.json" @click="chooseCredentialsPath">
          更改…
        </button>
      </div>
      <div class="hint">
        保存后写入上面这个文件并立即生效(留空项沿用原值);换位置只改读取与写入的路径,不会搬动原文件
      </div>
      <div class="actions">
        <button class="primary" :disabled="saving" @click="submit">
          保存并生效
        </button>
        <button @click="cancel">
          取消
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: var(--overlay);
  display: flex;
  align-items: center;
  justify-content: center;
}

.box {
  width: 460px;
  max-width: calc(100vw - 48px);
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 16px;
  box-shadow: 0 10px 32px var(--shadow-color);
}

.title {
  font-weight: 700;
  margin-bottom: 12px;
}

.field {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.label {
  width: 70px;
  flex-shrink: 0;
  color: var(--dim);
}

.field input {
  flex: 1;
  min-width: 0;
}

.hint {
  color: var(--dim);
  font-size: 13px;
  margin: 4px 0 14px;
}

.path-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 4px 6px;
  color: var(--fg);
  cursor: pointer;
}

.path:hover {
  background: var(--accent-soft);
  border-color: var(--border);
}

.actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}

.primary {
  color: var(--accent);
  border-color: var(--accent);
}
</style>
