<script setup lang="ts">
import { computed } from 'vue'
import { resolvePermission, state } from '../store'

const pending = computed(() => state.permission)
</script>

<template>
  <div v-if="pending" class="overlay">
    <div class="box">
      <div class="title">
        [权限] {{ pending.request.tool }} 需要 {{ pending.request.required }}(当前模式 {{ pending.request.active }})
      </div>
      <div class="input-line">
        输入: {{ pending.request.inputSummary }}
      </div>
      <div class="actions">
        <button class="allow" @click="resolvePermission(pending.requestId, true)">
          允许
        </button>
        <button class="deny" @click="resolvePermission(pending.requestId, false)">
          拒绝
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--overlay);
  display: flex;
  align-items: center;
  justify-content: center;
}

.box {
  width: 520px;
  max-width: calc(100vw - 48px);
  background: var(--panel);
  border: 1px solid var(--warn);
  border-radius: 6px;
  padding: 16px;
  box-shadow: 0 10px 32px var(--shadow-color);
}

.title {
  color: var(--warn);
  margin-bottom: 8px;
}

.input-line {
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-all;
  margin-bottom: 14px;
}

.actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
}

.allow {
  color: var(--accent);
  border-color: var(--accent);
}

.deny {
  color: var(--danger);
  border-color: var(--danger);
}
</style>
