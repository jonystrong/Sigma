<script setup lang="ts">
import type { SessionGroup } from '../store'
import { nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue'
import { abortSession, armRemoveSession, disarmRemoveSession, isGroupCollapsed, newGroup, newSession, openGroupFolder, persistSidebarWidth, refreshSessions, removeGroup, removeSession, renameGroup, resumeSession, sessionGroups, setSidebarWidth, state, toggleGroupCollapsed, toggleGroupPinned } from '../store'

let timer: ReturnType<typeof setTimeout> | null = null

/** 右边缘拖拽调宽:按下记录起点,移动中实时夹取,松开才写 localStorage */
const resizing = ref(false)
let startX = 0
let startWidth = 0

function onResizeMove(e: PointerEvent): void {
  setSidebarWidth(startWidth + e.clientX - startX)
}

function onResizeEnd(): void {
  resizing.value = false
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  persistSidebarWidth()
}

function onResizeStart(e: PointerEvent): void {
  if (e.button !== 0)
    return
  resizing.value = true
  startX = e.clientX
  startWidth = state.sidebarWidth
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeEnd)
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
}

/** 双击恢复默认宽度 */
function resetWidth(): void {
  setSidebarWidth(240)
  persistSidebarWidth()
}

/** 新建下拉:新建会话(常规·不分组)/ 新建组(选工作目录) */
const newMenuOpen = ref(false)

function toggleNewMenu(): void {
  newMenuOpen.value = !newMenuOpen.value
}

function createSession(): void {
  newMenuOpen.value = false
  void newSession(null)
}

function createGroup(): void {
  newMenuOpen.value = false
  void newGroup()
}

/** 组内新建会话:有目录的组在该目录下建;常规会话组(无目录)建不分组会话 */
async function newSessionInGroup(group: SessionGroup): Promise<void> {
  closeMenu()
  await newSession(group.cwd || null)
}

function onDocClick(): void {
  newMenuOpen.value = false
  closeMenu()
}

function onGlobalKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    newMenuOpen.value = false
    closeMenu()
  }
}

onMounted(() => {
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onGlobalKeydown)
})

function clearTimer(): void {
  if (timer != null) {
    clearTimeout(timer)
    timer = null
  }
}

/** 第一次点击进入待确认状态,3 秒后自动撤销 */
function arm(id: string): void {
  armRemoveSession(id)
  clearTimer()
  timer = setTimeout(() => {
    timer = null
    disarmRemoveSession()
  }, 3000)
}

function cancel(): void {
  clearTimer()
  disarmRemoveSession()
}

async function confirmRemove(id: string): Promise<void> {
  clearTimer()
  await removeSession(id)
}

// armed 状态被外部复位(如删除当前会话触发 session-changed)时清掉定时器
watch(() => state.armedRemoveSessionId, (id) => {
  if (id == null)
    clearTimer()
})

onUnmounted(cancel)

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onGlobalKeydown)
})

function open(id: string): void {
  if (id === state.snapshot?.sessionId)
    return
  void resumeSession(id)
}

/** 组里含当前会话时,组标题高亮,方便定位正在用的目录 */
function isCurrentGroup(group: SessionGroup): boolean {
  return group.sessions.some(s => s.id === state.snapshot?.sessionId)
}

/** 组右键菜单:定位在鼠标处,超出视口时向内收 */
const menu = ref<{ group: SessionGroup, x: number, y: number } | null>(null)

function closeMenu(): void {
  menu.value = null
}

function openGroupMenu(e: MouseEvent, group: SessionGroup): void {
  e.preventDefault()
  const width = 168
  const height = 198
  menu.value = {
    group,
    x: Math.min(e.clientX, window.innerWidth - width - 8),
    y: Math.min(e.clientY, window.innerHeight - height - 8),
  }
}

function isPinned(group: SessionGroup): boolean {
  return state.groupMeta[group.cwd]?.pinnedAt != null
}

/** 组内联改名 */
const editingCwd = ref<string | null>(null)
const editValue = ref('')

async function startRename(group: SessionGroup): Promise<void> {
  closeMenu()
  editingCwd.value = group.cwd
  editValue.value = state.groupMeta[group.cwd]?.name ?? ''
  await nextTick()
  const input = document.querySelector<HTMLInputElement>('.group-edit')
  input?.focus()
  input?.select()
}

async function commitRename(): Promise<void> {
  const cwd = editingCwd.value
  if (cwd == null)
    return
  const value = editValue.value
  editingCwd.value = null
  await renameGroup(cwd, value)
}

function cancelRename(): void {
  editingCwd.value = null
}

async function pinFromMenu(group: SessionGroup): Promise<void> {
  closeMenu()
  await toggleGroupPinned(group.cwd)
}

async function openFolderFromMenu(group: SessionGroup): Promise<void> {
  closeMenu()
  await openGroupFolder(group.cwd)
}

/** 删除组二次确认 */
const pendingRemove = ref<SessionGroup | null>(null)

function askRemoveGroup(group: SessionGroup): void {
  closeMenu()
  pendingRemove.value = group
}

function cancelRemoveGroup(): void {
  pendingRemove.value = null
}

async function confirmRemoveGroup(): Promise<void> {
  const group = pendingRemove.value
  pendingRemove.value = null
  if (group)
    await removeGroup(group.cwd)
}
</script>

<template>
  <aside
    class="sidebar"
    :class="{ resizing }"
    :style="{ width: `${state.sidebarWidth}px` }"
  >
    <div class="head">
      <span class="label">会话</span>
      <span class="spacer" />
      <button class="head-btn" title="刷新会话列表" @click="refreshSessions">
        <svg class="ico" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M13.4 8a5.4 5.4 0 1 1-1.7-3.95" />
          <path d="M13.4 2.9v3.2h-3.2" />
        </svg>
      </button>
      <span class="new-item">
        <button class="head-btn" title="新建:会话 / 组" @click.stop="toggleNewMenu">
          <svg class="ico" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 3.4v9.2M3.4 8h9.2" />
          </svg>
          <svg class="ico caret" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.6 6.4L8 9.8l3.4-3.4" />
          </svg>
        </button>
        <div v-if="newMenuOpen" class="menu">
          <button class="menu-item" @click="createSession">
            <span>新建会话</span>
            <span class="menu-hint">常规会话·不分组</span>
          </button>
          <button class="menu-item" @click="createGroup">
            <span>新建组</span>
            <span class="menu-hint">选择工作目录</span>
          </button>
        </div>
      </span>
    </div>
    <div class="groups">
      <section
        v-for="g in sessionGroups"
        :key="g.cwd || '__legacy__'"
        class="group"
      >
        <div
          class="group-head"
          :class="{ current: isCurrentGroup(g), collapsed: isGroupCollapsed(g.cwd) }"
          :title="g.cwd || '不绑定工作目录的常规会话'"
          @click="toggleGroupCollapsed(g.cwd)"
          @contextmenu="openGroupMenu($event, g)"
        >
          <svg class="ico caret" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6.4 4.8L9.8 8l-3.4 3.2" />
          </svg>
          <svg class="ico folder" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 4.4c0-.7.55-1.2 1.2-1.2h2.8l1.4 1.6h4.4c.65 0 1.2.55 1.2 1.2v5.4c0 .65-.55 1.2-1.2 1.2H3.2c-.65 0-1.2-.55-1.2-1.2z" />
          </svg>
          <input
            v-if="editingCwd === g.cwd"
            v-model="editValue"
            class="group-edit"
            placeholder="组名(留空用目录名)"
            @click.stop
            @keydown.enter.prevent="commitRename"
            @keydown.esc.prevent="cancelRename"
            @blur="commitRename"
          >
          <template v-else>
            <span class="group-name">{{ g.label }}</span>
            <svg v-if="isPinned(g)" class="ico pin" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M9.6 2.2l4.2 4.2-2 .6-2.6 2.6.2 2.4-1.2 1.2-4.8-4.8L4.6 7.2l2.4.2L9.6 4.8z" />
            </svg>
            <span class="group-count">{{ g.sessions.length }}</span>
          </template>
        </div>
        <ul v-show="!isGroupCollapsed(g.cwd)" class="list">
          <li
            v-for="s in g.sessions"
            :key="s.id"
            class="item"
            :class="{ active: s.id === state.snapshot?.sessionId }"
            @click="open(s.id)"
          >
            <div class="row1">
              <span v-if="state.runningSessionIds.includes(s.id)" class="running-dot" title="正在回复中" />
              <span class="title" :title="s.title ? `会话 ${s.id}` : s.id">{{ s.title || (s.messageCount === 0 ? '新会话' : s.id.slice(0, 8)) }}</span>
              <button
                v-if="state.runningSessionIds.includes(s.id)"
                class="mini running-stop"
                title="中断该会话的回复"
                @click.stop="abortSession(s.id)"
              >
                中断
              </button>
              <span v-if="state.armedRemoveSessionId !== s.id && !state.runningSessionIds.includes(s.id)" class="count">{{ s.messageCount }} 条</span>
              <template v-if="state.armedRemoveSessionId === s.id">
                <button class="mini danger" title="删除该会话" @click.stop="confirmRemove(s.id)">
                  确认删除
                </button>
                <button class="mini" @click.stop="cancel">
                  取消
                </button>
              </template>
              <button v-else class="mini del" title="删除会话" @click.stop="arm(s.id)">
                ✕
              </button>
            </div>
            <div class="preview">
              {{ !s.title && s.messageCount === 0 ? '尚未开始对话' : s.preview }}
            </div>
          </li>
        </ul>
      </section>
      <div v-if="sessionGroups.length === 0" class="empty">
        暂无历史会话
      </div>
    </div>
    <div
      class="resizer"
      title="拖拽调整宽度,双击恢复默认"
      @pointerdown.prevent="onResizeStart"
      @dblclick="resetWidth"
    />
  </aside>

  <Teleport to="body">
    <div
      v-if="menu"
      class="ctx"
      :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
      @click.stop
    >
      <button class="ctx-item" @click="newSessionInGroup(menu.group)">
        新建会话
      </button>
      <button class="ctx-item" @click="startRename(menu.group)">
        编辑组名
      </button>
      <button class="ctx-item" @click="pinFromMenu(menu.group)">
        {{ isPinned(menu.group) ? '取消置顶' : '置顶' }}
      </button>
      <button
        class="ctx-item"
        :disabled="!menu.group.cwd"
        :title="menu.group.cwd || '该组没有记录目录'"
        @click="openFolderFromMenu(menu.group)"
      >
        打开目录
      </button>
      <div class="ctx-sep" />
      <button class="ctx-item danger" @click="askRemoveGroup(menu.group)">
        删除组
      </button>
    </div>
  </Teleport>

  <Teleport to="body">
    <div v-if="pendingRemove" class="overlay" @click.self="cancelRemoveGroup">
      <div class="dialog">
        <div class="dialog-title">
          删除组「{{ pendingRemove.label }}」?
        </div>
        <div class="dialog-body">
          将删除该组下的 {{ pendingRemove.sessions.length }} 个会话,删除后不可恢复。
          <span v-if="isCurrentGroup(pendingRemove)">其中包含当前会话,删除后会重置为新会话。</span>
        </div>
        <div class="dialog-actions">
          <button class="danger-btn" @click="confirmRemoveGroup">
            删除
          </button>
          <button @click="cancelRemoveGroup">
            取消
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sidebar {
  position: relative;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
}

.label {
  font-weight: 600;
  font-size: 13px;
}

.spacer {
  flex: 1;
}

/* 头部图标按钮:透明底,悬停出浅色块 */
.head-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 1px;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--dim);
}

.head-btn:hover {
  background: var(--accent-soft);
  border-color: transparent;
  color: var(--text);
}

.ico {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.caret {
  width: 11px;
  height: 11px;
}

.new-item {
  position: relative;
  display: inline-flex;
}

.menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  min-width: 200px;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 4px;
  box-shadow: 0 4px 16px var(--shadow-color);
}

.menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  border: none;
  background: transparent;
  padding: 7px 10px;
  font-size: 13px;
  text-align: left;
  color: var(--text);
  border-radius: 4px;
  white-space: nowrap;
}

.menu-item:hover {
  background: var(--accent-soft);
  border-color: transparent;
  color: var(--accent);
}

.menu-hint {
  color: var(--dim);
  font-size: 12px;
}

.groups {
  flex: 1;
  overflow-y: auto;
  padding: 4px 6px 10px;
  min-height: 0;
}

.group + .group {
  margin-top: 4px;
}

/* 组标题吸顶,滚动时始终知道当前在看哪个目录;整行可点,点一下收起/展开 */
.group-head {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  background: var(--panel);
  color: var(--dim);
  font-size: 12px;
  border-radius: 5px;
  cursor: pointer;
  user-select: none;
}

.group-head:hover {
  background: var(--accent-soft);
  color: var(--text);
}

.group-head .caret {
  flex-shrink: 0;
  transition: transform 0.12s ease;
  transform: rotate(90deg);
}

.group-head.collapsed .caret {
  transform: rotate(0deg);
}

.pin {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  fill: currentColor;
  stroke: none;
}

.group-edit {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  padding: 1px 6px;
  height: 22px;
}

.group-head.current {
  color: var(--accent);
}

.folder {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.group-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.group-head.current .group-name {
  color: var(--accent);
}

.group-count {
  color: var(--dim);
  font-size: 11px;
}

/* 组内会话缩进 + 左侧细引导线,层级一眼可见 */
.list {
  list-style: none;
  margin: 0 0 0 13px;
  padding: 0 0 0 5px;
  border-left: 1px solid var(--border);
}

.mini {
  padding: 2px 8px;
  font-size: 12px;
}

.mini.danger {
  color: var(--danger);
  border-color: var(--danger);
}

.item {
  padding: 8px 10px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.12s ease;
}

.item:hover {
  background: var(--accent-soft);
}

.item.active {
  background: var(--accent-strong);
}

.row1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--accent);
}

.count {
  color: var(--dim);
  font-size: 12px;
  flex-shrink: 0;
  text-align: right;
}

/* 正在回复中的会话:accent 脉冲圆点 + 中断按钮 */
.running-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 0 var(--accent-soft);
  animation: running-pulse 1.4s ease-out infinite;
}

@keyframes running-pulse {
  0% { box-shadow: 0 0 0 0 var(--accent-soft); }
  70% { box-shadow: 0 0 0 5px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}

.running-stop {
  flex-shrink: 0;
  color: var(--accent);
}

.del {
  color: var(--dim);
  background: transparent;
  border-color: transparent;
}

.del:hover {
  color: var(--danger);
  border-color: var(--danger);
  background: transparent;
}

.preview {
  color: var(--dim);
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty {
  color: var(--dim);
  font-size: 13px;
  padding: 10px 8px;
}

/* 右边缘拖拽手柄:压在边框上,悬停/拖拽时露出细高亮线 */
.resizer {
  position: absolute;
  top: 0;
  right: -3px;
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
.sidebar.resizing .resizer::after {
  background: var(--accent);
}

/* 拖拽中禁用子元素 hover,避免选中文字/误触条目 */
.sidebar.resizing {
  user-select: none;
}

.sidebar.resizing .item:hover {
  background: transparent;
}

/* 组右键菜单 */
.ctx {
  position: fixed;
  z-index: 80;
  min-width: 168px;
  display: flex;
  flex-direction: column;
  padding: 4px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 8px 24px var(--shadow-color);
}

.ctx-item {
  display: block;
  width: 100%;
  padding: 7px 10px;
  border: none;
  background: transparent;
  text-align: left;
  font-size: 13px;
  color: var(--text);
  border-radius: 4px;
  white-space: nowrap;
}

.ctx-item:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}

.ctx-item:disabled {
  color: var(--dim);
  opacity: 0.55;
  cursor: default;
}

.ctx-item.danger {
  color: var(--danger);
}

.ctx-item.danger:hover {
  background: color-mix(in srgb, var(--danger) 16%, transparent);
  color: var(--danger);
}

.ctx-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
}

/* 删除组二次确认 */
.overlay {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: var(--overlay);
  display: flex;
  align-items: center;
  justify-content: center;
}

.dialog {
  width: 380px;
  max-width: calc(100vw - 48px);
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 16px;
  box-shadow: 0 10px 32px var(--shadow-color);
}

.dialog-title {
  font-weight: 700;
  font-size: 14px;
  margin-bottom: 8px;
}

.dialog-body {
  color: var(--dim);
  font-size: 13px;
  line-height: 1.65;
  margin-bottom: 16px;
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.danger-btn {
  color: var(--danger);
  border-color: var(--danger);
}

.danger-btn:hover {
  background: color-mix(in srgb, var(--danger) 16%, transparent);
  border-color: var(--danger);
  color: var(--danger);
}

.sidebar.resizing .item.active:hover {
  background: var(--accent-strong);
}
</style>
