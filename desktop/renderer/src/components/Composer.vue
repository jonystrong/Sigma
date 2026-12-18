<script setup lang="ts">
import type { HistoryBrowse } from '../input-history'
import type { PermissionMode } from '../sigma'
import type { ModelOption } from '../store'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  browseNext,
  browsePrev,
  caretOnFirstLine,
  caretOnLastLine,
  IDLE_BROWSE,
  INPUT_HISTORY_KEY,
  parseInputHistory,
  pushInputHistory,
  serializeInputHistory,
} from '../input-history'
import {
  abort,
  addAttachments,
  addPastedFiles,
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
import ChoiceDialog from './ChoiceDialog.vue'
import GrantDialog from './GrantDialog.vue'
import MessageQueue from './MessageQueue.vue'
import PermissionDialog from './PermissionDialog.vue'
import StepTimeline from './StepTimeline.vue'

/** 输入框最大高度:约 10 行,超出滚动 */
const MAX_INPUT_HEIGHT = 240

/** 工具栏四个弹出菜单的标识;同一时刻只开一个 */
type MenuId = 'add' | 'command' | 'model' | 'mode'

const inputEl = ref<HTMLTextAreaElement | null>(null)
const panelEl = ref<HTMLElement | null>(null)
const focused = ref(false)
const openMenu = ref<MenuId | null>(null)
/** 发送过的输入,↑/↓ 回溯用;localStorage 持久化,重启后仍可翻上一次的记录 */
const inputHistory = ref<string[]>([])
/** 历史浏览游标;index 为 null 表示未在浏览 */
const browse = ref<HistoryBrowse>({ ...IDLE_BROWSE })

/** 斜杠命令清单(与 src/commands 注册表同名;桌面端可用的子集,渲染层不 import 引擎侧代码) */
const SLASH_COMMANDS = [
  { name: 'help', description: '显示命令与操作帮助' },
  { name: 'cost', description: '显示会话累计用量' },
  { name: 'compact', description: '压缩上下文:归档原文进记忆库,替换为带指针的摘要' },
  { name: 'skill', description: '列出已安装 skill 与添加方法' },
  { name: 'model', description: '切换模型(上下键选择)' },
  { name: 'permissions', description: '查看/切换权限模式' },
  { name: 'clear', description: '清空当前会话,开始新会话' },
] as const

/** 工具栏 ⌘ 菜单与输入 / 弹出共用这份清单 */
const COMMAND_ITEMS = SLASH_COMMANDS.map(c => ({ label: `/${c.name}`, description: c.description, raw: `/${c.name}` }))

/** 斜杠弹出状态:输入以 / 开头自动出现;↑/↓ 选择,Enter/Tab 确认 */
const slashOpen = ref(false)
const slashIndex = ref(0)
/** /model 前缀切到模型选择模式:列表换成模型,Enter 直接切换 */
const slashMode = computed<'command' | 'model'>(() => {
  return /^\/model(?:\s|$)/.test(composerInput.value)
    ? 'model'
    : 'command'
})
const slashFilter = computed(() => {
  const text = composerInput.value
  if (slashMode.value === 'model')
    return text.replace(/^\/model\s*/, '').trim()
  return text.replace(/^\//, '')
})

/** 命令模式:按前缀过滤 */
const slashCommands = computed(() =>
  SLASH_COMMANDS.filter(c => slashFilter.value === '' || c.name.startsWith(slashFilter.value)),
)

/** 模型模式:按 id/显示名/入口名模糊过滤 */
const slashModels = computed(() => {
  const query = slashFilter.value.toLowerCase()
  if (!query)
    return modelOptions.value
  return modelOptions.value.filter(m =>
    m.label.toLowerCase().includes(query)
    || m.id.toLowerCase().includes(query)
    || m.providerName.toLowerCase().includes(query))
})

function slashCount(): number {
  return slashMode.value === 'model'
    ? slashModels.value.length
    : slashCommands.value.length
}

watch(composerInput, (text) => {
  slashOpen.value = /^\/\S*$/.test(text) || /^\/model(?:\s.*)?$/.test(text)
  if (!slashOpen.value)
    slashIndex.value = 0
})

// 过滤条件或模式变化时,高亮回到第一项
watch([slashMode, slashFilter], () => {
  slashIndex.value = 0
})

/** 确认高亮项:命令直接执行(/model 先切到模型列表),模型立即切换 */
function pickSlash(): void {
  if (slashMode.value === 'model') {
    const option = slashModels.value[slashIndex.value]
    if (option) {
      composerInput.value = ''
      void switchModel(option)
    }
    return
  }
  const item = slashCommands.value[slashIndex.value]
  if (!item)
    return
  if (item.name === 'model') {
    composerInput.value = '/model '
    return
  }
  composerInput.value = ''
  void runCommand(`/${item.name}`)
}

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

/** 手动编辑(输入/删除)即退出浏览态,当前内容重新成为草稿 */
function onInput(): void {
  browse.value = { ...IDLE_BROWSE }
  autoGrow()
}

/** 启动时恢复持久化的发送历史 */
function loadInputHistory(): void {
  inputHistory.value = parseInputHistory(localStorage.getItem(INPUT_HISTORY_KEY))
}

function toggleMenu(id: MenuId): void {
  openMenu.value = openMenu.value === id
    ? null
    : id
}

function execCommand(raw: string): void {
  openMenu.value = null
  void runCommand(raw)
}

function pickModel(option: ModelOption): void {
  openMenu.value = null
  void switchModel(option)
}

function pickMode(mode: PermissionMode): void {
  openMenu.value = null
  void setPermissionMode(mode)
}

function uploadFiles(): void {
  openMenu.value = null
  void addAttachments()
}

/**
 * 直接粘贴剪贴板里的图片/文件(截图、资源管理器复制的文件等),
 * 交给 store 保存到当前会话附件目录并挂成待发送附件。
 */
function onPaste(e: ClipboardEvent): void {
  const data = e.clipboardData
  if (!data)
    return
  const found = new Map<string, File>()
  const keyOf = (f: File): string => `${f.name}:${f.size}:${f.lastModified}`
  for (const file of data.files ?? []) {
    if (file)
      found.set(keyOf(file), file)
  }
  if (found.size === 0) {
    for (const item of data.items ?? []) {
      if (item.kind !== 'file')
        continue
      const file = item.getAsFile()
      if (file)
        found.set(keyOf(file), file)
    }
  }
  if (found.size === 0)
    return
  e.preventDefault()
  void addPastedFiles([
    ...found.values(),
  ])
}

function addWorkingDir(): void {
  openMenu.value = null
  void addWorkingDirectory()
}

function doSend(): void {
  if (!canSend.value)
    return
  // busy 时 sendMessage 内部自动入队:当前任务完成后按发送顺序自动执行
  recordSentInput(state.input)
  void sendMessage(state.input)
}

/** 把发送的输入记入历史并持久化;空白与紧邻重复由 pushInputHistory 过滤 */
function recordSentInput(text: string): void {
  browse.value = { ...IDLE_BROWSE }
  const next = pushInputHistory(inputHistory.value, text)
  if (next === inputHistory.value)
    return
  inputHistory.value = next
  try {
    localStorage.setItem(INPUT_HISTORY_KEY, serializeInputHistory(next))
  }
  catch {
    // 隐私模式等写不进去时不影响本次会话功能
  }
}

/** 把历史条目回填进输入框,光标移到末尾 */
function recallEntry(text: string): void {
  composerInput.value = text
  nextTick(() => {
    const el = inputEl.value
    el?.setSelectionRange(text.length, text.length)
  })
}

function onInputKeydown(e: KeyboardEvent): void {
  const el = inputEl.value
  // 斜杠弹出优先接管:↑/↓ 选择、Enter/Tab 确认、Esc 关闭;列表为空时不接管
  if (slashOpen.value && !e.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey) {
    const count = slashCount()
    if (count > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        slashIndex.value = (slashIndex.value + 1) % count
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        slashIndex.value = (slashIndex.value - 1 + count) % count
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        pickSlash()
        return
      }
      if (e.key === 'Escape') {
        slashOpen.value = false
        return
      }
    }
  }
  // Enter 发送,Shift+Enter 换行;输入法组词中的 Enter 不触发
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    doSend()
    return
  }
  if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || !el)
    return
  // ↑/↓ 回溯发送历史:浏览中始终接管;否则仅在光标位于首行(↑)/末行(↓)时接管,
  // 多行文本里的光标移动不受影响
  const browsing = browse.value.index != null
  if (e.key === 'ArrowUp' && (browsing || caretOnFirstLine(el.value, el.selectionStart ?? 0))) {
    const { browse: next, text } = browsePrev(browse.value, inputHistory.value, state.input)
    if (text == null)
      return
    e.preventDefault()
    browse.value = next
    recallEntry(text)
  }
  else if (e.key === 'ArrowDown' && (browsing || caretOnLastLine(el.value, el.selectionEnd ?? 0))) {
    const { browse: next, text } = browseNext(browse.value, inputHistory.value)
    if (text == null)
      return
    e.preventDefault()
    browse.value = next
    recallEntry(text)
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
  loadInputHistory()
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
    <!-- 待执行消息队列:busy 时入队,按序自动发送,可编辑/拖拽/删除/立即注入 -->
    <MessageQueue />
    <!-- 权限确认紧贴输入框上方,与输入区保持衔接 -->
    <StepTimeline />
    <GrantDialog />
    <PermissionDialog />
    <ChoiceDialog />
    <div
      ref="panelEl"
      class="composer"
      :class="{ focused }"
      @focusin="onFocusIn"
      @focusout="onFocusOut"
    >
      <!-- 斜杠弹出:输入 / 自动出现;命令按前缀过滤,/model 进入模型选择(↑/↓ + Enter) -->
      <div v-if="slashOpen && slashCount() > 0" class="slash-menu">
        <template v-if="slashMode === 'command'">
          <button
            v-for="(item, i) in slashCommands"
            :key="item.name"
            class="slash-item"
            :class="{ active: i === slashIndex }"
            @click="slashIndex = i; pickSlash()"
            @mousemove="slashIndex = i"
          >
            <span class="slash-cmd">/{{ item.name }}</span>
            <span class="slash-desc">{{ item.description }}</span>
          </button>
        </template>
        <template v-else>
          <button
            v-for="(m, i) in slashModels"
            :key="m.key"
            class="slash-item"
            :class="{ active: i === slashIndex }"
            :title="m.providerName ? `${m.id} · 入口:${m.providerName}` : m.id"
            @click="slashIndex = i; pickSlash()"
            @mousemove="slashIndex = i"
          >
            <span class="check" :class="{ hidden: !m.active }">✓</span>
            <span class="slash-cmd">{{ m.label }}</span>
            <span class="slash-desc">{{ m.providerName || m.id }}</span>
          </button>
        </template>
      </div>
      <textarea
        ref="inputEl"
        v-model="composerInput"
        class="input"
        rows="1"
        placeholder="输入内容,Enter 发送,Shift+Enter 换行,↑/↓ 翻历史,可直接粘贴图片/文件"
        @keydown="onInputKeydown"
        @input="onInput"
        @paste="onPaste"
      />
      <div v-if="state.attachments.length > 0" class="chips">
        <span v-for="a in state.attachments" :key="a.path" class="chip" :title="a.path">
          <img v-if="a.preview" class="chip-thumb" :src="a.preview" :alt="a.name">
          <template v-else>{{ a.isImage ? '🖼️' : '📄' }}</template>
          {{ a.name }}{{ a.truncated ? ' · 已截断' : '' }}
          <button class="chip-x" title="移除附件" @click="removeAttachment(a.path)">✕</button>
        </span>
      </div>
      <div class="toolbar">
        <span v-if="state.snapshot && state.snapshot.branch !== '-'" class="branch">
          <svg class="branch-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
            <path
              fill="currentColor"
              d="M9.5 3.25a2.25 2.25 0 1 1 3 2.122V6A2.5 2.5 0 0 1 10 8.5H6a1 1 0 0 0-1 1v1.128a2.251 2.251 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.5 0v1.836A2.493 2.493 0 0 1 6 7h4a1 1 0 0 0 1-1v-.628A2.25 2.25 0 0 1 9.5 3.25Zm-6 0a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Zm8.25-.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM4.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"
            />
          </svg>
          {{ state.snapshot.branch }}
        </span>
        <span class="tb-item">
          <button class="tb-btn icon" title="添加" @click.stop="toggleMenu('add')">＋</button>
          <div v-if="openMenu === 'add'" class="menu">
            <button class="menu-item" @click="uploadFiles">上传文件</button>
            <button class="menu-item" @click="addWorkingDir">添加工作目录</button>
          </div>
        </span>
        <span class="tb-item">
          <button class="tb-btn" title="斜杠命令" @click.stop="toggleMenu('command')">⌘</button>
          <div v-if="openMenu === 'command'" class="menu">
            <button
              v-for="c in COMMAND_ITEMS"
              :key="c.raw"
              class="menu-item"
              :title="c.description"
              @click="execCommand(c.raw)"
            >
              {{ c.label }}
            </button>
          </div>
        </span>
        <span class="tb-item">
          <button class="tb-btn" title="切换模型" @click.stop="toggleMenu('model')">
            {{ modelLabel }}
          </button>
          <div v-if="openMenu === 'model'" class="menu">
            <button
              v-for="m in modelOptions"
              :key="m.key"
              class="menu-item"
              :title="m.providerName ? `${m.id} · 入口:${m.providerName}` : m.id"
              @click="pickModel(m)"
            >
              <span class="check" :class="{ hidden: !m.active }">✓</span>
              <span class="menu-label">{{ m.label }}</span>
              <span v-if="m.providerName" class="menu-provider">{{ m.providerName }}</span>
            </button>
          </div>
        </span>
        <span class="tb-item">
          <button class="tb-btn" title="权限模式" @click.stop="toggleMenu('mode')">
            {{ modeLabel }}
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
          ⏹
        </button>
        <button
          v-if="state.busy"
          class="send"
          :disabled="!canSend"
          title="加入队列(当前任务完成后自动发送)"
          @click="doSend"
        >
          ＋
        </button>
        <button v-else class="send" title="发送" :disabled="!canSend" @click="doSend">
          ➤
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

/* 斜杠弹出:悬浮在输入框上方,列表限高滚动 */
.slash-menu {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: calc(100% + 6px);
  z-index: 40;
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  box-shadow: 0 8px 24px var(--shadow-color);
}

.slash-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  text-align: left;
}

.slash-item.active {
  background: var(--accent-soft);
}

.slash-cmd {
  flex-shrink: 0;
  color: var(--accent);
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
}

.slash-desc {
  flex: 1;
  overflow: hidden;
  color: var(--dim);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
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

.chip-thumb {
  width: 20px;
  height: 20px;
  object-fit: cover;
  border-radius: 4px;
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

.branch {
  flex-shrink: 0;
  max-width: 160px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 6px 8px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--dim);
}

.branch-icon {
  flex-shrink: 0;
  opacity: 0.85;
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

.menu-provider {
  margin-left: auto;
  padding-left: 8px;
  font-size: 11px;
  color: var(--dim);
  flex-shrink: 0;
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

/* 停止/加入队列相邻时只保留第一个 auto margin,整组贴最右,避免空间被平分 */
.send + .send {
  margin-left: 0;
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
