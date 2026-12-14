<script setup lang="ts">
import type { FileChangeRecord } from '../sigma'
import { computed } from 'vue'
import { Diff } from 'vue-diff-next'
import { state } from '../store'
import { diffStats, languageFromPath, unifiedPatch } from '../toolbar-utils'
import 'vue-diff-next/style.css'

const props = defineProps<{ changeId: string }>()

const change = computed<FileChangeRecord | undefined>(() =>
  state.fileChanges.find(item => item.id === props.changeId),
)
const stats = computed(() => change.value
  ? diffStats(change.value)
  : { added: 0, removed: 0 })
const language = computed(() => change.value
  ? languageFromPath(change.value.path)
  : 'plaintext')
const theme = computed(() => state.theme === 'light'
  ? 'light'
  : 'dark')

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function downloadPatch(): void {
  if (!change.value)
    return
  const blob = new Blob([
    unifiedPatch(change.value),
  ], { type: 'text/x-patch;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${basename(change.value.path)}.patch`
  anchor.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <div class="change-diff">
    <template v-if="change">
      <div class="diff-head">
        <div class="title" :title="change.path">
          {{ basename(change.path) }}
        </div>
        <button title="下载 unified diff 补丁" @click="downloadPatch">
          下载 diff
        </button>
      </div>
      <div class="diff-path" :title="change.path">
        {{ change.path }}
      </div>
      <div class="diff-meta">
        <span class="status">{{ change.status === 'created' ? '新建文件' : '已修改' }}</span>
        <span class="added">+{{ stats.added }}</span>
        <span class="removed">-{{ stats.removed }}</span>
      </div>
      <div class="diff-box">
        <Diff
          mode="unified"
          :theme="theme"
          :language="language"
          :prev="change.before"
          :current="change.after"
          :show-line-numbers="true"
          :folding="true"
          :wrap="false"
        />
      </div>
    </template>
    <div v-else class="missing">
      找不到这条变更,可能已被清空。
    </div>
  </div>
</template>

<style scoped>
.change-diff {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  padding: 12px;
}

.diff-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.title {
  flex: 1;
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diff-head button {
  padding: 2px 8px;
  font-size: 11px;
}

.diff-path {
  margin-bottom: 6px;
  overflow: hidden;
  color: var(--dim);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diff-meta {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 11px;
}

.status {
  color: var(--accent);
}

.added {
  color: #3fb950;
}

.removed {
  color: #f85149;
}

.diff-box {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
}

.missing {
  padding: 16px 8px;
  color: var(--dim);
  font-size: 12px;
}

.diff-box :deep(.vue-diff) {
  font-size: 11px;
}
</style>
