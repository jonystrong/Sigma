<script setup lang="ts">
import type { WorkspaceEntry, WorkspaceTree } from '../sigma'
import { computed, onMounted, ref, watch } from 'vue'
import { Tree } from 'vue3-file-tree'
import { fileIconUrl } from '../file-icons'
import { sigma } from '../sigma'
import { state } from '../store'
import { formatBytes } from '../toolbar-utils'

interface TreeNode {
  id: number
  name: string
  path: string
  isFolder: boolean
  size?: number
  children?: TreeNode[]
}

const emit = defineEmits<{
  (e: 'openFile', path: string): void
}>()

const loading = ref(true)
const error = ref('')
const query = ref('')
const tree = ref<WorkspaceTree | null>(null)
const root = ref('')
const ignored = ref<string[]>([])
const truncated = ref(false)
let nextId = 1
/** 装载序号:快速切换会话/组时只认最后一次请求,避免旧目录结果覆盖新目录 */
let loadSeq = 0

function toNodes(entries: WorkspaceEntry[]): TreeNode[] {
  return entries.map((entry) => {
    const isFolder = entry.kind === 'directory'
    const node: TreeNode = {
      id: nextId++,
      name: entry.name,
      path: entry.path,
      isFolder,
      ...(entry.size != null
        ? { size: entry.size }
        : {}),
    }
    // 关键:vue3-file-tree 的 H() 对所有 folder 无条件递归 children,
    // children 非数组会在库内 `for...of n` 抛 "n is not iterable"。
    // 空目录也要给空数组,绝不能留 undefined。
    if (isFolder) {
      node.children = entry.children?.length
        ? toNodes(entry.children)
        : []
    }
    return node
  })
}

const nodes = ref<TreeNode[]>([])

function filterNodes(items: TreeNode[], text: string): TreeNode[] {
  const result: TreeNode[] = []
  for (const item of items) {
    if (item.isFolder) {
      const children = filterNodes(item.children ?? [], text)
      if (children.length > 0) {
        result.push({ ...item, children })
        continue
      }
    }
    if (item.name.toLowerCase().includes(text))
      result.push(item)
  }
  return result
}

const visibleNodes = computed(() => {
  const text = query.value.trim().toLowerCase()
  return text
    ? filterNodes(nodes.value, text)
    : nodes.value
})

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  error.value = ''
  try {
    // 传当前会话 id:右侧文件树跟随该会话所属目录,多组并发时不串台
    const data = await sigma().listWorkspaceFiles(state.snapshot?.sessionId)
    if (seq !== loadSeq)
      return
    tree.value = data
    root.value = data.root
    ignored.value = data.ignored
    truncated.value = data.truncated
    nextId = 1
    nodes.value = toNodes(data.entries)
  }
  catch (err) {
    if (seq !== loadSeq)
      return
    error.value = err instanceof Error
      ? err.message
      : String(err)
  }
  finally {
    if (seq === loadSeq)
      loading.value = false
  }
}

function onChange(value: unknown): void {
  const file = value as Partial<TreeNode> | null
  if (file && typeof file.path === 'string' && file.isFolder !== true)
    emit('openFile', file.path)
}

onMounted(() => {
  void load()
})

// 切换组/会话后重扫:监听会话 id 与目录两者,因为不同会话可能同目录、同目录也需刷新
watch(() => [state.snapshot?.sessionId, state.snapshot?.cwd] as const, ([id, cwd], [prevId, prevCwd]) => {
  if ((!cwd && !id) || (id === prevId && cwd === prevCwd))
    return
  query.value = ''
  void load()
})

defineExpose({ reload: load })
</script>

<template>
  <div class="workspace-files">
    <div class="workspace-head">
      <div class="root" :title="root">
        {{ root || '当前工作目录' }}
      </div>
      <button class="refresh" title="重新扫描目录" @click="load">
        刷新
      </button>
    </div>
    <input v-model="query" class="filter" placeholder="筛选文件或文件夹">
    <div v-if="loading" class="hint">
      正在读取目录…
    </div>
    <div v-else-if="error" class="hint error">
      {{ error }}
    </div>
    <div v-else-if="visibleNodes.length === 0" class="hint">
      没有匹配的文件
    </div>
    <div v-else class="tree-wrap">
      <Tree :tree-data="visibleNodes" :customize="true" :space="14" @change="onChange">
        <template #folder="{ folder }">
          <span class="node-label" :title="folder.path">
            <span class="caret" :class="{ open: folder.isOpen }">▸</span>
            <svg class="node-icon" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M2.75 5.5A1.75 1.75 0 0 1 4.5 3.75h3.1l1.5 1.75h6.4a1.75 1.75 0 0 1 1.75 1.75v7.5a1.75 1.75 0 0 1-1.75 1.75h-11a1.75 1.75 0 0 1-1.75-1.75v-9.25Z" />
            </svg>
            <span class="name">{{ folder.name }}</span>
          </span>
        </template>
        <template #file="{ file }">
          <span class="node-label" :title="file.path">
            <span class="caret placeholder" />
            <img
              v-if="fileIconUrl(file.name)"
              class="node-icon-img"
              :src="fileIconUrl(file.name)"
              alt=""
              aria-hidden="true"
            >
            <svg v-else class="node-icon file" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M5 2.75h6l4 4v10.5H5V2.75Z" />
              <path d="M11 2.75v4h4" />
            </svg>
            <span class="name">{{ file.name }}</span>
            <span class="size">{{ formatBytes(file.size) }}</span>
          </span>
        </template>
      </Tree>
    </div>
    <div v-if="truncated" class="note">
      文件过多,仅显示前 800 项
    </div>
    <div v-if="ignored.length" class="note">
      已忽略:{{ ignored.join('、') }}
    </div>
  </div>
</template>

<style scoped>
.workspace-files {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  padding: 12px;
}

.workspace-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.root {
  flex: 1;
  overflow: hidden;
  color: var(--dim);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.refresh {
  padding: 2px 8px;
  font-size: 11px;
}

.filter {
  width: 100%;
  margin-bottom: 10px;
  font-size: 12px;
}

.hint,
.note {
  color: var(--dim);
  font-size: 11px;
  line-height: 1.6;
}

.hint.error {
  color: var(--danger);
}

.note {
  margin-top: 6px;
  opacity: 0.75;
}

.tree-wrap {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.tree-wrap :deep(.yt-file-tree) {
  width: calc(100% - 8px);
  height: 28px;
  margin: 1px 4px;
  border-radius: 4px;
  color: var(--text);
}

.tree-wrap :deep(.yt-file-tree:hover) {
  background: var(--accent-soft);
}

.tree-wrap :deep(.yt-file-tree.active) {
  color: var(--accent);
  background: var(--accent-strong);
}

.node-label {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  min-width: 0;
  font-size: 12px;
}

.caret {
  width: 10px;
  flex-shrink: 0;
  color: var(--dim);
  font-size: 10px;
  transition: transform 0.12s ease;
}

.caret.open {
  transform: rotate(90deg);
}

.caret.placeholder {
  visibility: hidden;
}

.node-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.2;
  stroke-linejoin: round;
}

.node-icon-img {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  object-fit: contain;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.size {
  margin-left: auto;
  color: var(--dim);
  font-size: 10px;
}
</style>
