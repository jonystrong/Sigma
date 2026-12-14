<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { persistToolbarWidth, setToolbarWidth, state } from '../store'

/** 左边缘拖拽调宽:工具栏在窗口右侧,向左拖(e.clientX 变小)时变宽。
 *  按下记录起点,移动中实时夹取,松开才写 localStorage。 */
const resizing = ref(false)
let startX = 0
let startWidth = 0

function onResizeMove(e: PointerEvent): void {
  setToolbarWidth(startWidth + startX - e.clientX)
}

function onResizeEnd(): void {
  resizing.value = false
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  persistToolbarWidth()
}

function onResizeStart(e: PointerEvent): void {
  if (e.button !== 0)
    return
  resizing.value = true
  startX = e.clientX
  startWidth = state.toolbarWidth
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeEnd)
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
}

/** 双击恢复默认宽度 */
function resetWidth(): void {
  setToolbarWidth(280)
  persistToolbarWidth()
}

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
})
</script>

<template>
  <aside class="tool-sidebar" :class="{ resizing }" :style="{ width: `${state.toolbarWidth}px` }">
    <!-- 左边缘拖拽手柄:压在边框上,悬停/拖拽时露出细高亮线 -->
    <div
      class="resizer"
      title="拖拽调整宽度,双击恢复默认"
      @pointerdown.prevent="onResizeStart"
      @dblclick="resetWidth"
    />
    <!-- 右侧工具栏内容待定,先保留空白侧栏占位 -->
  </aside>
</template>

<style scoped>
.tool-sidebar {
  position: relative;
  flex-shrink: 0;
  border-left: 1px solid var(--border);
  background: var(--panel);
}

/* 左边缘拖拽手柄:工具栏在右侧,手柄贴其左边框,向左拖加宽 */
.resizer {
  position: absolute;
  top: 0;
  left: -3px;
  bottom: 0;
  z-index: 5;
  width: 6px;
  cursor: col-resize;
  background: transparent;
}

.resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2px;
  width: 2px;
  border-radius: 2px;
  background: transparent;
  transition: background 0.12s ease;
}

.resizer:hover::after,
.tool-sidebar.resizing .resizer::after {
  background: var(--accent);
}

/* 拖拽中禁用子元素 hover,避免选中文字/误触 */
.tool-sidebar.resizing {
  user-select: none;
}
</style>
