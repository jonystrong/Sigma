<script setup lang="ts">
import type { FileChangeRecord } from '../sigma'
import type { ArtifactKind } from '../toolbar-utils'
import { computed, ref } from 'vue'
import { openToolbarArtifact, state } from '../store'
import { artifactKindOf } from '../toolbar-utils'

interface ArtifactRow {
  change: FileChangeRecord
  kind: ArtifactKind
}

const KIND_LABELS: Record<ArtifactKind, string> = {
  page: '页面',
  image: '图片',
  video: '视频',
  code: '代码',
}

type ArtifactFilter = 'all' | ArtifactKind

const FILTERS: Array<{ value: ArtifactFilter, label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'page', label: '页面' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
  { value: 'code', label: '代码' },
]

const filter = ref<ArtifactFilter>('all')

/** 产物 = 本会话经工具写入的文件(变更记录,按 path 聚合);扩展名决定预览方式 */
const artifacts = computed<ArtifactRow[]>(() =>
  state.fileChanges.map(change => ({
    change,
    kind: artifactKindOf(change.path),
  })),
)

const counts = computed<Record<ArtifactKind, number>>(() => {
  const result: Record<ArtifactKind, number> = { page: 0, image: 0, video: 0, code: 0 }
  for (const item of artifacts.value)
    result[item.kind]++
  return result
})

const visible = computed(() =>
  filter.value === 'all'
    ? artifacts.value
    : artifacts.value.filter(item => item.kind === filter.value),
)

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function dirOf(path: string): string {
  const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return index >= 0
    ? path.slice(0, index)
    : ''
}

function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
}

/** 已删除的产物文件已不在盘上,不可预览;其余按类型路由(页面→内置浏览器,其余→文件预览) */
function open(item: ArtifactRow): void {
  if (item.change.status === 'deleted')
    return
  openToolbarArtifact(item.change.path)
}
</script>

<template>
  <div class="artifact-list">
    <div class="artifact-head">
      <span>本会话共 {{ artifacts.length }} 个产物</span>
      <div class="filters">
        <button
          v-for="item in FILTERS"
          :key="item.value"
          :class="{ active: filter === item.value }"
          :title="item.value === 'all' ? item.label : `${item.label} · ${counts[item.value]}`"
          @click="filter = item.value"
        >
          {{ item.label }}
        </button>
      </div>
    </div>
    <div class="artifact-scroll">
      <div v-if="artifacts.length === 0" class="empty">
        本会话暂无产物。对话中生成 html / 图片 / 视频 / 代码文件后,这里会按类型列出,点击即可预览;记录随会话持久保存。
      </div>
      <div v-else-if="visible.length === 0" class="empty">
        该类型暂无产物。
      </div>
      <button
        v-for="item in visible"
        :key="item.change.id"
        class="artifact-item"
        :class="{ deleted: item.change.status === 'deleted' }"
        :title="item.change.status === 'deleted' ? `${item.change.path}(已删除,无法预览)` : item.change.path"
        @click="open(item)"
      >
        <span class="kind" :class="item.kind">{{ KIND_LABELS[item.kind] }}</span>
        <span class="detail">
          <span class="name">{{ basename(item.change.path) }}</span>
          <span class="dir">{{ dirOf(item.change.path) }}</span>
        </span>
        <span class="meta">
          <span class="status" :class="item.change.status">
            {{ item.change.status === 'created' ? '新建' : item.change.status === 'deleted' ? '删除' : '修改' }}
          </span>
          <span class="time">{{ timeOf(item.change.at) }}</span>
        </span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.artifact-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  padding: 12px;
}

.artifact-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
  margin-bottom: 10px;
  color: var(--dim);
  font-size: 11px;
}

.filters {
  display: flex;
  gap: 4px;
}

.filters button {
  padding: 1px 8px;
  border-color: var(--border);
  border-radius: 999px;
  color: var(--dim);
  font-size: 10px;
}

.filters button.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}

/* 列表超出高度时独立滚动,表头保持可见 */
.artifact-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
}

.empty {
  padding: 16px 8px;
  color: var(--dim);
  font-size: 12px;
  line-height: 1.7;
}

.artifact-item {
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

.artifact-item:hover:not(.deleted) {
  border-color: var(--accent);
}

.artifact-item.deleted {
  opacity: 0.45;
}

.kind {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--dim);
  font-size: 10px;
}

.kind.page {
  border-color: var(--accent);
  color: var(--accent);
}

.kind.image {
  border-color: var(--ok-border);
  color: var(--ok);
}

.kind.video {
  border-color: rgb(245 165 36 / 40%);
  color: var(--warn);
}

.detail {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.name {
  overflow: hidden;
  color: var(--text);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dir {
  overflow: hidden;
  color: var(--dim);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}

.status {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 10px;
}

.status.created {
  background: rgb(74 222 128 / 10%);
  color: var(--ok);
}

.status.deleted {
  background: var(--danger-soft);
  color: var(--danger);
}

.time {
  color: var(--dim);
  font-size: 10px;
}
</style>
