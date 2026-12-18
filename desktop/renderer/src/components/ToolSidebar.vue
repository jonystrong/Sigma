<script setup lang="ts">
import type { ToolAction } from './ToolSidebarHome.vue'
import { onBeforeUnmount, ref, watch } from 'vue'
import { sigma } from '../sigma'
import {
  closeToolbarTab,
  newToolbarTab,
  openToolbarFile,
  persistToolbarWidth,
  setToolbarActiveTab,
  setToolbarWidth,
  showInToolbarTab,
  showToolbarDiff,
  state,
  toggleToolbarFullscreen,
  toolbarActiveTab,
} from '../store'
import ArtifactsList from './ArtifactsList.vue'
import BrowserPreview from './BrowserPreview.vue'
import ChangeDiff from './ChangeDiff.vue'
import ChangeList from './ChangeList.vue'
import FilePreview from './FilePreview.vue'
import ToolSidebarHome from './ToolSidebarHome.vue'
import WorkspaceFiles from './WorkspaceFiles.vue'

defineProps<{
  /** 全屏模式:占满标题栏以下主区域,隐藏拖拽手柄 */
  fullscreen?: boolean
}>()

async function onAction(action: ToolAction): Promise<void> {
  if (action === 'browser') {
    showInToolbarTab('browser', '网页预览')
  }
  else if (action === 'files') {
    showInToolbarTab('files', '文件夹')
  }
  else if (action === 'artifacts') {
    showInToolbarTab('artifacts', '产物')
  }
  else if (action === 'changes') {
    showInToolbarTab('changes', '变更')
  }
  else if (action === 'terminal') {
    state.toolbarTerminalMessage = ''
    try {
      await sigma().openWorkspaceTerminal(state.snapshot?.sessionId)
    }
    catch (err) {
      state.toolbarTerminalMessage = err instanceof Error
        ? err.message
        : String(err)
    }
  }
}

// 切换组/会话后清掉旧目录遗留的终端错误提示
watch(() => state.snapshot?.cwd, () => {
  state.toolbarTerminalMessage = ''
})

// 对话区点“查看变更”时,在新标签中打开对应 diff
watch(() => state.toolbarChangeRequest, (id) => {
  if (!id)
    return
  showToolbarDiff(id)
  state.toolbarChangeRequest = null
})

/** 左边缘拖拽调宽:向左拖(e.clientX 变小)时变宽,松开才写 localStorage */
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
  <aside
    class="tool-sidebar"
    :class="{ resizing, fullscreen }"
    :style="fullscreen ? undefined : { width: `${state.toolbarWidth}px` }"
  >
    <!-- 左边缘拖拽手柄 -->
    <div
      v-if="!fullscreen"
      class="resizer"
      title="拖拽调整宽度,双击恢复默认"
      @pointerdown.prevent="onResizeStart"
      @dblclick="resetWidth"
    />

    <div class="tabbar">
      <div class="tabs">
        <button
          v-for="tab in state.toolbarTabs"
          :key="tab.id"
          class="tab"
          :class="{ active: tab.id === state.toolbarActiveTabId }"
          :title="tab.label"
          @click="setToolbarActiveTab(tab.id)"
        >
          <span class="tab-label">{{ tab.label }}</span>
          <span class="tab-close" title="关闭标签" @click.stop="closeToolbarTab(tab.id)">
            <svg viewBox="0 0 10 10" aria-hidden="true">
              <path d="M2.5 2.5l5 5M7.5 2.5l-5 5" />
            </svg>
          </span>
        </button>
      </div>
      <button
        class="fullscreen-btn"
        :title="fullscreen ? '取消全屏' : '全屏'"
        @click="toggleToolbarFullscreen"
      >
        <!-- 展开:四角向外;收起:四角向内 -->
        <svg v-if="!fullscreen" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" />
        </svg>
        <svg v-else viewBox="0 0 20 20" aria-hidden="true">
          <path d="M7 3v4H3M13 3v4h4M17 13h-4v4M3 13h4v4" />
        </svg>
      </button>
      <button class="add-tab" title="新建标签" @click="newToolbarTab">
        +
      </button>
    </div>

    <div v-if="state.toolbarTerminalMessage" class="terminal-message">
      {{ state.toolbarTerminalMessage }}
    </div>

    <div class="tool-content">
      <ToolSidebarHome v-if="toolbarActiveTab?.kind === 'home'" @action="onAction" />
      <ChangeList v-else-if="toolbarActiveTab?.kind === 'changes'" @open-change="showToolbarDiff" />
      <ChangeDiff v-else-if="toolbarActiveTab?.kind === 'diff' && toolbarActiveTab.changeId" :change-id="toolbarActiveTab.changeId" />
      <WorkspaceFiles v-else-if="toolbarActiveTab?.kind === 'files'" @open-file="openToolbarFile" />
      <FilePreview v-else-if="toolbarActiveTab?.kind === 'file' && toolbarActiveTab.path" :path="toolbarActiveTab.path" />
      <ArtifactsList v-else-if="toolbarActiveTab?.kind === 'artifacts'" />
      <!-- :key 让浏览器标签互不串台:产物打开的页面标签与手输地址标签各自独立挂载 -->
      <BrowserPreview
        v-else-if="toolbarActiveTab?.kind === 'browser'"
        :key="toolbarActiveTab.id"
        :initial-target="toolbarActiveTab.path"
      />
    </div>
  </aside>
</template>

<style scoped>
.tool-sidebar {
  position: relative;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  min-width: 0;
  border-left: 1px solid var(--border);
  background: var(--panel);
}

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

.tool-sidebar.resizing {
  user-select: none;
}

/* 全屏:去掉固定宽度,占满标题栏以下的整个主区域 */
.tool-sidebar.fullscreen {
  flex: 1 1 auto;
  min-width: 0;
  width: auto;
}

.tabbar {
  display: flex;
  align-items: flex-start;
  flex-shrink: 0;
  /* 41px 标签 + 6px 横向滚动条 + 1px 底边线 */
  height: 48px;
  border-bottom: 1px solid var(--border);
}

.tabs {
  display: flex;
  flex: 1;
  min-width: 0;
  height: 47px;
  overflow-x: auto;
  overflow-y: hidden;
}

/* 标签条专用细滚动条:6px 高,悬停加深 */
.tabs::-webkit-scrollbar {
  height: 6px;
}

.tabs::-webkit-scrollbar-track {
  background: transparent;
}

.tabs::-webkit-scrollbar-thumb {
  min-width: 48px;
  border-radius: 3px;
  background: var(--border);
}

.tabs::-webkit-scrollbar-thumb:hover {
  background: var(--dim);
}

.tab {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 160px;
  min-width: 160px;
  height: 41px;
  padding: 0 10px;
  border: 0;
  border-right: 1px solid var(--border);
  border-radius: 0;
  background: transparent;
  color: var(--dim);
  font-size: 11px;
}

.tab.active {
  color: var(--text);
  background: var(--bg);
  box-shadow: inset 0 2px 0 var(--accent);
}

.tab:hover {
  color: var(--text);
  background: var(--bg);
}

.tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-close {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  /* 贴标签右缘:padding 10px - 3px 外边距 */
  width: 18px;
  height: 18px;
  margin-left: auto;
  margin-right: -3px;
  border-radius: 4px;
  color: var(--dim);
  transition:
    color 0.12s ease,
    background 0.12s ease;
}

.tab-close svg {
  width: 10px;
  height: 10px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
}

.tab-close:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

.fullscreen-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  /* 与 .add-tab 一致:相对 41px 标签行垂直居中 */
  height: 28px;
  width: 26px;
  margin: 6px 0 0;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--dim);
}

.fullscreen-btn svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.25;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.fullscreen-btn:hover {
  color: var(--accent);
  background: var(--accent-soft);
}

.add-tab {
  flex-shrink: 0;
  /* 相对 41px 标签行垂直居中:(41 - 28) / 2 */
  height: 28px;
  margin: 6px 5px 0;
  padding: 0 7px;
  font-size: 14px;
  line-height: 1;
}

.terminal-message {
  flex-shrink: 0;
  padding: 5px 12px;
  border-bottom: 1px solid var(--border);
  color: var(--dim);
  font-size: 11px;
}

.tool-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
</style>
