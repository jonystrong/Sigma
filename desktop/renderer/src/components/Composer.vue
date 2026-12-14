<script setup lang="ts">
import type { PermissionMode } from '../sigma'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  abort,
  addAttachments,
  addWorkingDirectory,
  composerInput,
  modelOptions,
  PERMISSION_MODE_LABELS,
  permissionModeOptions,
  removeAttachment,
  runCommand,
  sendMessage,
  setPermissionMode,
  state,
  statusLine,
  switchModel,
} from '../store'

/** 输入框最大高度:约 10 行,超出滚动 */
const MAX_INPUT_HEIGHT = 240

/** 工具栏四个弹出菜单的标识;同一时刻只开一个 */
type MenuId = 'add' | 'command' | 'model' | 'mode'

const inputEl = ref<HTMLTextAreaElement | null>(null)
const panelEl = ref<HTMLElement | null>(null)
const focused = ref(false)
const openMenu = ref<MenuId | null>(null)

/** 斜杠命令菜单:会话/模型/权限有原生 UI,这里只留三条通用命令 */
const COMMAND_ITEMS = [
  { label: '帮助 (/help)', raw: '/help' },
  { label: '用量统计 (/cost)', raw: '/cost' },
  { label: '清空会话 (/clear)', raw: '/clear' },
] as const

const canSend = computed(() => state.input.trim().length > 0 || state.attachments.length > 0)

const currentModel = computed(() => state.snapshot?.model ?? state.models?.current ?? '')

const modelLabel = computed(() => truncate(currentModel.value, 18))

const modeLabel = computed(() => PERMISSION_MODE_LABELS[state.permissionMode])

function truncate(text: string, max: number): string {
  return text.length > max
    ? `${text.slice(0, max)}…`
    : text
}

/** 自增高:先归零再按 scrollHeight 撑开,上限交给 CSS max-height */
function autoGrow(): void {
  const el = inputEl.value
  if (!el)
    return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
  el.style.overflowY = el.scrollHeight > MAX_INPUT_HEIGHT
    ? 'auto'
    : 'hidden'
}

watch(composerInput, () => nextTick(autoGrow))

function toggleMenu(id: MenuId): void {
  openMenu.value = openMenu.value === id
    ? null
    : id
}

function execCommand(raw: string): void {
  openMenu.value = null
  void runCommand(raw)
}

function pickModel(id: string): void {
  openMenu.value = null
  void switchModel(id)
}

function pickMode(mode: PermissionMode): void {
  openMenu.value = null
  void setPermissionMode(mode)
}

function uploadFiles(): void {
  openMenu.value = null
  void addAttachments()
}

function addWorkingDir(): void {
  openMenu.value = null
  void addWorkingDirectory()
}

function doSend(): void {
  void sendMessage(state.input)
}

function onInputKeydown(e: KeyboardEvent): void {
  // Enter 发送,Shift+Enter 换行;输入法组词中的 Enter 不触发
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    doSend()
  }
}

function onGlobalKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape')
    openMenu.value = null
}

function onDocClick(): void {
  openMenu.value = null
}

function onFocusIn(): void {
  focused.value = true
}

function onFocusOut(e: FocusEvent): void {
  const next = e.relatedTarget as Node | null
  if (!next || !panelEl.value?.contains(next))
    focused.value = false
}

onMounted(() => {
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onGlobalKeydown)
})

onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onGlobalKeydown)
})
</script>

<template>
  <div class="composer-wrap">
    <div v-if="statusLine" class="status">
      {{ statusLine }}
    </div>
    <div
      ref="panelEl"
      class="composer"
      :class="{ focused }"
      @focusin="onFocusIn"
      @focusout="onFocusOut"
    >
      <textarea
        ref="inputEl"
        v-model="composerInput"
        class="input"
        rows="1"
        placeholder="输入内容,Enter 发送,Shift+Enter 换行"
        @keydown="onInputKeydown"
        @input="autoGrow"
      />
      <div v-if="state.attachments.length > 0" class="chips">
        <span v-for="a in state.attachments" :key="a.path" class="chip">
          📄 {{ a.name }}{{ a.truncated ? ' · 已截断' : '' }}
          <button class="chip-x" title="移除附件" @click="removeAttachment(a.path)">✕</button>
        </span>
      </div>
      <div class="toolbar">
        <span class="tb-item">
          <button class="tb-btn icon" title="添加" @click.stop="toggleMenu('add')">＋</button>
          <div v-if="openMenu === 'add'" class="menu">
            <button class="menu-item" @click="uploadFiles">上传文件</button>
            <button class="menu-item" @click="addWorkingDir">添加工作目录</button>
          </div>
        </span>
        <span class="tb-item">
          <button class="tb-btn" title="斜杠命令" @click.stop="toggleMenu('command')">⌘ 命令 ▾</button>
          <div v-if="openMenu === 'command'" class="menu">
            <button
              v-for="c in COMMAND_ITEMS"
              :key="c.raw"
              class="menu-item"
              @click="execCommand(c.raw)"
            >
              {{ c.label }}
            </button>
          </div>
        </span>
        <span class="tb-item">
          <button class="tb-btn" title="切换模型" @click.stop="toggleMenu('model')">
            模型: {{ modelLabel }} ▾
          </button>
          <div v-if="openMenu === 'model'" class="menu">
            <button
              v-for="m in modelOptions"
              :key="m.id"
              class="menu-item"
              @click="pickModel(m.id)"
            >
              <span class="check" :class="{ hidden: m.id !== currentModel }">✓</span>
              <span class="menu-label">{{ m.label }}</span>
            </button>
          </div>
        </span>
        <span class="tb-item">
          <button class="tb-btn" title="权限模式" @click.stop="toggleMenu('mode')">
            模式: {{ modeLabel }} ▾
          </button>
          <div v-if="openMenu === 'mode'" class="menu">
            <button
              v-for="o in permissionModeOptions"
              :key="o.value"
              class="menu-item"
              @click="pickMode(o.value)"
            >
              <span class="check" :class="{ hidden: o.value !== state.permissionMode }">✓</span>
              <span class="menu-label">{{ o.label }}</span>
            </button>
          </div>
        </span>
        <button v-if="state.busy" class="send stop" title="停止" @click="abort">
          停止 ⏹
        </button>
        <button v-else class="send" title="发送" :disabled="!canSend" @click="doSend">
          发送 ➤
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.composer-wrap {
  flex-shrink: 0;
  padding: 10px 20px 14px;
}

.status {
  color: var(--dim);
  font-size: 12px;
  margin-bottom: 8px;
}

.composer {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 8px 12px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.composer.focused {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.input {
  resize: none;
  min-height: 46px;
  max-height: 240px;
  padding: 8px 6px;
  line-height: 1.65;
  background: transparent;
  border: none;
  overflow-y: hidden;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 6px;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 4px 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 12px;
  color: var(--dim);
  max-width: 100%;
}

.chip-x {
  border: none;
  background: transparent;
  padding: 0 4px;
  font-size: 11px;
  color: var(--dim);
}

.chip-x:hover {
  color: var(--danger);
  border-color: transparent;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 6px;
  padding-bottom: 2px;
}

.tb-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  font-size: 13px;
  color: var(--dim);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 6px;
  white-space: nowrap;
}

.tb-btn.icon {
  padding: 4px 9px;
}

.tb-item {
  position: relative;
  display: inline-flex;
}

.menu {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  z-index: 30;
  min-width: 180px;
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
  gap: 6px;
  border: none;
  background: transparent;
  padding: 6px 10px;
  font-size: 13px;
  text-align: left;
  color: var(--text);
  border-radius: 4px;
  white-space: nowrap;
}

.menu-item:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

.menu-label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.check {
  color: var(--ok);
  flex-shrink: 0;
}

.check.hidden {
  visibility: hidden;
}

.send {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 14px;
  border: none;
  border-radius: 6px;
  background: var(--accent);
  color: var(--bg);
  font-weight: 600;
}

.send:hover {
  border-color: transparent;
  background: var(--accent);
  color: var(--bg);
  filter: brightness(1.1);
}

.send.stop {
  background: var(--danger);
  color: var(--on-danger);
}

.send.stop:hover {
  background: var(--danger);
  color: var(--on-danger);
}
</style>
