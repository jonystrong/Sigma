<script setup lang="ts">
import { clearFileChanges, state } from '../store'
import { diffStats } from '../toolbar-utils'

const emit = defineEmits<{
  (e: 'openChange', changeId: string): void
}>()

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
}
</script>

<template>
  <div class="change-list">
    <div class="change-head">
      <span>本会话共 {{ state.fileChanges.length }} 个文件变更</span>
      <button title="清空当前会话的变更记录" :disabled="state.fileChanges.length === 0" @click="clearFileChanges">
        清空
      </button>
    </div>
    <div class="change-scroll">
      <div v-if="state.fileChanges.length === 0" class="empty">
        本会话暂无变更。对话中执行文件写入后,这里会显示修改状态和逐行 diff;记录随会话持久保存。
      </div>
      <button
        v-for="change in state.fileChanges"
        :key="change.id"
        class="change-item"
        :title="change.path"
        @click="emit('openChange', change.id)"
      >
        <span class="status" :class="change.status">
          {{ change.status === 'created' ? '新建' : change.status === 'deleted' ? '删除' : '修改' }}
        </span>
        <span class="detail">
          <span class="path">{{ basename(change.path) }}</span>
          <span class="meta">{{ change.path }}</span>
        </span>
        <span class="stats">
          <span class="add">+{{ diffStats(change).added }}</span>
          <span class="del">-{{ diffStats(change).removed }}</span>
        </span>
        <span class="time">{{ timeOf(change.at) }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.change-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  padding: 12px;
}

.change-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  margin-bottom: 10px;
  color: var(--dim);
  font-size: 11px;
}

/* 记录超出高度时独立滚动,表头保持可见 */
.change-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
}

.change-head button {
  padding: 2px 8px;
  font-size: 11px;
}

.empty {
  padding: 16px 8px;
  color: var(--dim);
  font-size: 12px;
  line-height: 1.7;
}

.change-item {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 4px 8px;
  align-items: center;
  width: 100%;
  margin-bottom: 6px;
  padding: 8px;
  border-color: var(--border);
  border-radius: 6px;
  background: var(--bg);
  text-align: left;
}

.status {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 10px;
}

.status.created {
  background: rgb(63 185 80 / 12%);
  color: var(--ok);
}

.status.deleted {
  background: var(--danger-soft);
  color: var(--danger);
}

.detail {
  min-width: 0;
}

.path {
  display: block;
  overflow: hidden;
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta {
  display: block;
  overflow: hidden;
  color: var(--dim);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stats {
  display: flex;
  gap: 5px;
  font-size: 11px;
}

.add {
  color: #3fb950;
}

.del {
  color: #f85149;
}

.time {
  grid-column: 1 / -1;
  color: var(--dim);
  font-size: 10px;
}
</style>
