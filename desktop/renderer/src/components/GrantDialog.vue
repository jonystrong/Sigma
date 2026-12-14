<script setup lang="ts">
import { computed, ref } from 'vue'
import { PERMISSION_MODE_LABELS, resolveAutoModeGrant, state } from '../store'

const pending = computed(() => state.grant)
/** 有效期选择:默认 30 分钟,长任务可放到 120 分钟 */
const ttl = ref(30)
const ttlChoices = [15, 30, 60, 120]

function confirm(): void {
  if (!pending.value)
    return
  resolveAutoModeGrant(pending.value.requestId, true, ttl.value)
}

function cancel(): void {
  if (!pending.value)
    return
  resolveAutoModeGrant(pending.value.requestId, false)
}
</script>

<template>
  <!-- 全自动授权确认:与权限询问同位置,只有用户点"同意"才会真正放开 -->
  <Transition name="grant">
    <div v-if="pending" class="grant-card">
      <div class="grant-main">
        <div class="grant-title">
          <span class="grant-dot" />
          [授权] 开启全自动
          <span class="grant-mode">{{ PERMISSION_MODE_LABELS.allow }}</span>
        </div>
        <div class="grant-body">
          {{ pending.detail.reason }}。开启后敏感工具不再逐次确认;
          <span class="grant-excluded">{{ pending.detail.excluded }}</span>
        </div>
        <div class="grant-ttl">
          有效期
          <button
            v-for="minutes in ttlChoices"
            :key="minutes"
            class="ttl-chip"
            :class="{ active: ttl === minutes }"
            @click="ttl = minutes"
          >
            {{ minutes }} 分钟
          </button>
        </div>
      </div>
      <div class="grant-actions">
        <button class="deny" @click="cancel">
          拒绝
        </button>
        <button class="allow" @click="confirm">
          同意
        </button>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.grant-card {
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

.grant-main {
  flex: 1;
  min-width: 0;
}

.grant-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--warn);
  font-size: 13px;
  margin-bottom: 5px;
}

.grant-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--warn);
}

.grant-mode {
  margin-left: 4px;
  padding: 0 6px;
  font-size: 11px;
  line-height: 17px;
  color: var(--dim);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 999px;
}

.grant-body {
  color: var(--text);
  font-size: 12px;
  line-height: 1.5;
}

.grant-excluded {
  color: var(--dim);
}

.grant-ttl {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 7px;
  font-size: 11px;
  color: var(--dim);
}

.ttl-chip {
  padding: 1px 8px;
  font-size: 11px;
  line-height: 18px;
  color: var(--dim);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 999px;
}

.ttl-chip.active {
  color: var(--accent);
  border-color: var(--accent);
}

.grant-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.grant-actions button {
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

.grant-enter-active,
.grant-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.grant-enter-from,
.grant-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}
</style>
