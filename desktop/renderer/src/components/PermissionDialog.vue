<script setup lang="ts">
import { computed } from 'vue'
import { resolvePermission, state } from '../store'

const pending = computed(() => state.permission)
</script>

<template>
  <!-- 内联卡片:紧贴输入框上方,与输入区宽度对齐,不再用全屏遮罩居中 -->
  <Transition name="perm">
    <div v-if="pending" class="perm-card">
      <div class="perm-main">
        <div class="perm-title">
          <span class="perm-dot" />
          [权限] {{ pending.request.tool }} 需要 {{ pending.request.required }}
          <span class="perm-mode">{{ pending.request.active }}</span>
        </div>
        <div class="perm-input">
          输入: {{ pending.request.inputSummary }}
        </div>
      </div>
      <div class="perm-actions">
        <button class="deny" @click="resolvePermission(pending.requestId, false)">
          拒绝
        </button>
        <button class="allow" @click="resolvePermission(pending.requestId, true)">
          允许
        </button>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
/* 卡片本身参与文档流,贴在输入框上方;宽度继承外层,与输入框对齐 */
.perm-card {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 8px;
  padding: 10px 12px;
  background: var(--panel);
  border: 1px solid var(--warn);
  border-radius: 10px;
  box-shadow: 0 4px 16px var(--shadow-color);
}

.perm-main {
  flex: 1;
  min-width: 0;
}

.perm-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--warn);
  font-size: 13px;
  margin-bottom: 5px;
}

.perm-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--warn);
}

.perm-mode {
  margin-left: 4px;
  padding: 0 6px;
  font-size: 11px;
  line-height: 17px;
  color: var(--dim);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 999px;
}

.perm-input {
  color: var(--text);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 96px;
  overflow-y: auto;
}

.perm-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.perm-actions button {
  min-width: 56px;
}

.allow {
  color: var(--on-accent);
  background: var(--accent);
  border-color: var(--accent);
}

.allow:hover {
  color: var(--on-accent);
  background: var(--accent);
  filter: brightness(1.08);
}

.deny {
  color: var(--danger);
  border-color: var(--danger);
}

/* 出现时从上方轻轻滑入,收起时淡出 */
.perm-enter-active,
.perm-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.perm-enter-from,
.perm-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}
</style>
