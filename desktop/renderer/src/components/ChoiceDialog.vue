<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { resolveChoice, state } from '../store'

const pending = computed(() => state.choice)
const customMode = ref(false)
const customText = ref('')

watch(pending, (value) => {
  if (!value) {
    customMode.value = false
    customText.value = ''
  }
})

function choose(optionId: string): void {
  if (!pending.value)
    return
  resolveChoice(pending.value.requestId, { kind: 'option', optionId })
}

function submitOther(): void {
  if (!pending.value)
    return
  const text = customText.value.trim()
  resolveChoice(pending.value.requestId, text
    ? { kind: 'other', text }
    : { kind: 'cancel' })
}

function cancel(): void {
  if (!pending.value)
    return
  resolveChoice(pending.value.requestId, { kind: 'cancel' })
}
</script>

<template>
  <!-- 多方案选择:紧贴输入框上方;推荐项排第一并高亮,末行始终可自由输入 -->
  <Transition name="choice">
    <div v-if="pending" class="choice-card">
      <div class="choice-title">
        <span class="choice-dot" />
        <span>[请选择] {{ pending.request.question }}</span>
        <button class="cancel" @click="cancel">
          取消
        </button>
      </div>
      <div class="choice-options">
        <button
          v-for="option in pending.request.options"
          :key="option.id"
          class="choice-option"
          :class="{ recommended: option.recommended }"
          @click="choose(option.id)"
        >
          <span class="option-label">{{ option.label }}</span>
          <span v-if="option.recommended" class="option-badge">（推荐）</span>
          <span v-if="option.description" class="option-desc">{{ option.description }}</span>
        </button>
      </div>
      <div class="choice-other">
        <template v-if="customMode">
          <input
            v-model="customText"
            class="other-input"
            placeholder="输入你的方案,回车确认"
            @keydown.enter.prevent="submitOther"
          >
          <button class="other-submit" @click="submitOther">
            确定
          </button>
        </template>
        <button v-else class="other-toggle" @click="customMode = true">
          其他（自定义输入）
        </button>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.choice-card {
  margin-bottom: 8px;
  padding: 10px 12px;
  background: var(--panel);
  border: 1px solid var(--accent);
  border-radius: 10px;
  box-shadow: 0 4px 16px var(--shadow-color);
}

.choice-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--accent);
  font-size: 13px;
  margin-bottom: 8px;
}

.choice-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
}

.cancel {
  margin-left: auto;
  padding: 1px 8px;
  font-size: 11px;
  color: var(--dim);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 6px;
}

.choice-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.choice-option {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 6px 10px;
  text-align: left;
  color: var(--text);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
}

.choice-option:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.choice-option.recommended {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.option-label {
  font-size: 12px;
  font-weight: 600;
}

.option-badge {
  font-size: 11px;
  color: var(--accent);
}

.option-desc {
  font-size: 11px;
  color: var(--dim);
  line-height: 1.4;
}

.choice-other {
  display: flex;
  gap: 6px;
  margin-top: 7px;
}

.other-toggle,
.other-submit {
  padding: 2px 9px;
  font-size: 11px;
  color: var(--dim);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 6px;
}

.other-toggle:hover,
.other-submit:hover {
  color: var(--accent);
  border-color: var(--accent);
}

.other-input {
  flex: 1;
  min-width: 0;
  padding: 3px 8px;
  font-size: 12px;
  color: var(--text);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  outline: none;
}

.other-input:focus {
  border-color: var(--accent);
}

.choice-enter-active,
.choice-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.choice-enter-from,
.choice-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}
</style>
