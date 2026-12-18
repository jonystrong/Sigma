<script setup lang="ts">
export type ToolAction = 'browser' | 'files' | 'artifacts' | 'changes' | 'terminal'

defineEmits<{
  (e: 'action', action: ToolAction): void
}>()
</script>

<template>
  <div class="tool-home">
    <button class="action" @click="$emit('action', 'browser')">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="7.25" />
        <path d="M2.8 10h14.4M10 2.75c2 2 3 4.5 3 7.25s-1 5.25-3 7.25c-2-2-3-4.5-3-7.25s1-5.25 3-7.25Z" />
      </svg>
      <span>打开浏览器</span>
    </button>
    <button class="action" @click="$emit('action', 'files')">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M2.75 5.5A1.75 1.75 0 0 1 4.5 3.75h3.1l1.5 1.75h6.4a1.75 1.75 0 0 1 1.75 1.75v7.5a1.75 1.75 0 0 1-1.75 1.75h-11a1.75 1.75 0 0 1-1.75-1.75v-9.25Z" />
      </svg>
      <span>查看文件夹</span>
    </button>
    <button class="action" @click="$emit('action', 'artifacts')">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3 6.5 10 3l7 3.5v7L10 17l-7-3.5Z" />
        <path d="m3 6.5 7 3.5 7-3.5M10 10v7" />
      </svg>
      <span>查看产物</span>
    </button>

    <button class="action" @click="$emit('action', 'changes')">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="3" y="3" width="14" height="14" rx="3" />
        <path d="M7 10h6M10 7v6" />
      </svg>
      <span>查看变更</span>
    </button>
    <button class="action" @click="$emit('action', 'terminal')">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="2.75" y="4" width="14.5" height="12" rx="2.5" />
        <path d="m6 8 2.5 2L6 12M10.5 12.5h3.5" />
      </svg>
      <span>打开终端</span>
    </button>
  </div>
</template>

<style scoped>
.tool-home {
  display: flex;
  flex-direction: column;
  padding: 28px 16px;
}

.action {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 16px 6px;
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  background: transparent;
  color: var(--text);
  font-size: 14px;
  text-align: left;
}

.action:last-child {
  border-bottom: 0;
}

.action:hover {
  color: var(--accent);
  background: transparent;
  border-bottom-color: var(--border);
}

.action svg {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.25;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
