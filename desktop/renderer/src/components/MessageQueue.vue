<script setup lang="ts">
import type { QueuedMessage } from '../store'
import { computed, ref } from 'vue'
import { injectQueued, removeQueued, reorderQueued, state, updateQueuedText } from '../store'

/** 拖拽中的队列项下标;-1 表示没有拖拽进行 */
const dragIndex = ref(-1)
/** 编辑中的队列项 id;null 表示无编辑 */
const editingId = ref<string | null>(null)
const editText = ref('')

const queue = computed(() => state.messageQueue)

/** 进入行内编辑;双击文本或点 ✎ 也可进入 */
function startEdit(item: QueuedMessage): void {
  editingId.value = item.id
  editText.value = item.text
}

/** 失焦/Ctrl+Enter 保存;清成空白视为删除该项 */
function saveEdit(): void {
  if (editingId.value != null)
    updateQueuedText(editingId.value, editText.value)
  editingId.value = null
}

function onEditKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault()
    saveEdit()
    return
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    editingId.value = null
  }
}

function onDragStart(index: number, e: DragEvent): void {
  dragIndex.value = index
  e.dataTransfer?.setData('text/plain', String(index))
  if (e.dataTransfer)
    e.dataTransfer.effectAllowed = 'move'
}

function onDrop(index: number, e: DragEvent): void {
  e.preventDefault()
  if (dragIndex.value >= 0 && dragIndex.value !== index)
    reorderQueued(dragIndex.value, index)
  dragIndex.value = -1
}

function onDragEnd(): void {
  dragIndex.value = -1
}

/** 预览文本:折叠空白,超长截断 */
function preview(text: string, max = 160): string {
  const s = text.replace(/\s+/g, ' ').trim()
  return s.length > max
    ? `${s.slice(0, max)}…`
    : s
}
</script>

<template>
  <div v-if="queue.length > 0" class="queue">
    <div class="queue-head">
      <span class="title">待执行队列({{ queue.length }})</span>
      <span class="hint">双击编辑 · 拖拽调序 · 上一个任务完成后按序自动发送</span>
    </div>
    <div
      v-for="(item, index) in queue"
      :key="item.id"
      class="q-item"
      :class="{ dragging: dragIndex === index }"
      draggable="true"
      @dragstart="onDragStart(index, $event)"
      @dragover.prevent
      @drop="onDrop(index, $event)"
      @dragend="onDragEnd"
    >
      <span class="q-handle" title="拖拽调整优先级">⋮⋮</span>
      <span class="q-index">{{ index + 1 }}</span>
      <textarea
        v-if="editingId === item.id"
        v-model="editText"
        class="q-edit"
        rows="3"
        title="Ctrl+Enter 保存,Esc 取消"
        @keydown="onEditKeydown"
        @blur="saveEdit"
      />
      <template v-else>
        <span class="q-text" :title="item.text" @dblclick="startEdit(item)">{{ preview(item.text) }}</span>
        <span class="q-actions">
          <button class="q-btn" title="编辑" @click="startEdit(item)">✎</button>
          <button
            class="q-btn run"
            :title="state.busy ? '立即注入正在执行的任务(不中断)' : '立即发送'"
            @click="injectQueued(item.id)"
          >
            ⚡
          </button>
          <button class="q-btn danger" title="删除(内容放回输入框)" @click="removeQueued(item.id)">✕</button>
        </span>
      </template>
    </div>
  </div>
</template>

<style scoped>
.queue {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}

.queue-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 0 4px;
  font-size: 12px;
}

.queue-head .title {
  color: var(--accent);
  font-weight: 600;
}

.queue-head .hint {
  color: var(--dim);
  font-size: 11px;
}

.q-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12px;
}

.q-item.dragging {
  opacity: 0.5;
  border-style: dashed;
}

.q-handle {
  flex-shrink: 0;
  color: var(--dim);
  cursor: grab;
  letter-spacing: -2px;
  user-select: none;
}

.q-index {
  flex-shrink: 0;
  min-width: 18px;
  text-align: center;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.q-text {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
  cursor: text;
}

.q-edit {
  flex: 1;
  resize: vertical;
  min-height: 44px;
  padding: 4px 6px;
  line-height: 1.5;
  background: transparent;
  border: 1px solid var(--accent);
  border-radius: 6px;
  color: var(--text);
  font-size: 12px;
}

.q-actions {
  flex-shrink: 0;
  display: inline-flex;
  gap: 2px;
}

.q-btn {
  padding: 2px 6px;
  border: none;
  background: transparent;
  border-radius: 4px;
  font-size: 12px;
  color: var(--dim);
}

.q-btn:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

.q-btn.run:hover {
  color: var(--ok);
}

.q-btn.danger:hover {
  background: var(--danger-soft, var(--accent-soft));
  color: var(--danger);
}
</style>
