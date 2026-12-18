<script setup lang="ts">
import type { SigmaBridge } from '../sigma'
import { onMounted, onUnmounted, ref } from 'vue'
import { sigma } from '../sigma'
import { openCredentialsFolder, refreshUserThemes, sessionTitle, setThemeStyle, state, toggleSidebar, toggleTheme } from '../store'
import { THEME_PRESETS } from '../themes'

type WindowAction = 'minimize' | 'toggle-maximize' | 'close'
type EditAction = Parameters<SigmaBridge['editAction']>[0]

/** 最大化状态仅用于图标切换(无边框窗口无需精确同步) */
const maximized = ref(false)

function windowControl(action: WindowAction): void {
  if (action === 'toggle-maximize')
    maximized.value = !maximized.value
  sigma().windowControl(action)
}

/** 编辑菜单动作表:shortcut 仅作快捷键提示展示,实际执行走 webContents editAction */
const EDIT_ITEMS: Array<{ label: string, shortcut: string, action: EditAction }> = [
  { label: '撤销', shortcut: 'Ctrl+Z', action: 'undo' },
  { label: '重做', shortcut: 'Ctrl+Y', action: 'redo' },
  { label: '剪贴', shortcut: 'Ctrl+X', action: 'cut' },
  { label: '复制', shortcut: 'Ctrl+C', action: 'copy' },
  { label: '粘贴', shortcut: 'Ctrl+V', action: 'paste' },
]

/** 编辑菜单开合;组件内仅此一个弹出菜单 */
const editMenuOpen = ref(false)

function toggleEditMenu(): void {
  editMenuOpen.value = !editMenuOpen.value
}

function runEdit(action: EditAction): void {
  editMenuOpen.value = false
  sigma().editAction(action)
}

/** 样式主题菜单开合;展开时刷新 ~/.sigma/themes 自定义列表(AI 新写入的文件即时可见) */
const styleMenuOpen = ref(false)

function toggleStyleMenu(): void {
  styleMenuOpen.value = !styleMenuOpen.value
  if (styleMenuOpen.value)
    void refreshUserThemes()
}

/** 选择样式主题:空值回原版;setThemeStyle 负责持久化、清洗与注入 */
function pickStyle(id: string): void {
  styleMenuOpen.value = false
  void setThemeStyle(id || null)
}

function onGlobalKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    editMenuOpen.value = false
    styleMenuOpen.value = false
  }
}

function onDocClick(): void {
  editMenuOpen.value = false
  styleMenuOpen.value = false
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
  <header class="titlebar">
    <div class="bar-row">
      <div class="left">
        <img src="/sigma.png" class="app-icon" alt="Sigma">
        <span class="app-title">Sigma</span>
        <span class="session-title" :title="`会话 ${state.snapshot?.sessionId ?? ''}`">
          {{ sessionTitle }}
        </span>
        <span class="tb-item">
          <button class="bar-btn text" title="编辑" @click.stop="toggleEditMenu">
            编辑
          </button>
          <div v-if="editMenuOpen" class="menu">
            <button
              v-for="item in EDIT_ITEMS"
              :key="item.action"
              class="menu-item"
              @click="runEdit(item.action)"
            >
              <span class="menu-label">{{ item.label }}</span>
              <span class="shortcut">{{ item.shortcut }}</span>
            </button>
          </div>
        </span>
        <button
          class="bar-btn"
          :title="state.sidebarVisible ? '收起侧边栏' : '展开侧边栏'"
          @click="toggleSidebar"
        >
          <svg class="ico" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
            <rect v-if="state.sidebarVisible" class="fill" x="2.5" y="3.5" width="3.4" height="9" rx="1" />
            <path d="M6.25 2.75v10.5" />
          </svg>
        </button>
      </div>
      <div class="right">
        <button
          class="chip"
          :class="state.snapshot?.authConfigured ? 'chip-ok' : 'chip-bad'"
          :title="`${state.snapshot?.credentialsPath ?? ''} · 点击在资源管理器中打开`"
          @click="openCredentialsFolder"
        >
          {{ state.snapshot?.authConfigured ? 'credentials.json' : '未配置' }}
        </button>
        <!-- 样式主题:调色板图标弹出菜单,色板预览 + 当前项打勾 -->
        <div class="tb-item style-item">
          <button
            class="bar-btn"
            :class="{ active: styleMenuOpen }"
            title="样式主题(主对话区样式保持原版)"
            @click.stop="toggleStyleMenu"
          >
            <svg class="ico" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 1.9a6.1 6.1 0 1 0 0 12.2c.9 0 1.4-.6 1.2-1.3-.3-.9.3-1.5 1.2-1.5h1.3A3.4 3.4 0 0 0 14.1 8 6.1 6.1 0 0 0 8 1.9Z" />
              <circle class="fill" cx="5.2" cy="7.2" r="1" />
              <circle class="fill" cx="8" cy="4.5" r="1" />
              <circle class="fill" cx="10.9" cy="6.2" r="1" />
            </svg>
          </button>
          <div v-if="styleMenuOpen" class="menu style-menu">
            <button
              class="menu-item"
              :class="{ current: !state.themeStyle }"
              @click="pickStyle('')"
            >
              <span class="swatch none" />
              <span class="menu-label">原版样式</span>
              <span v-if="!state.themeStyle" class="check">✓</span>
            </button>
            <div class="menu-group">
              预设主题
            </div>
            <button
              v-for="preset in THEME_PRESETS"
              :key="preset.id"
              class="menu-item"
              :class="{ current: state.themeStyle === preset.id }"
              @click="pickStyle(preset.id)"
            >
              <span class="swatch" :style="{ background: preset.swatch }" />
              <span class="menu-label">{{ preset.label }}</span>
              <span v-if="state.themeStyle === preset.id" class="check">✓</span>
            </button>
            <template v-if="state.userThemes.length">
              <div class="menu-group">
                自定义(~/.sigma/themes)
              </div>
              <button
                v-for="theme in state.userThemes"
                :key="theme.id"
                class="menu-item"
                :class="{ current: state.themeStyle === theme.id }"
                @click="pickStyle(theme.id)"
              >
                <span class="swatch custom" />
                <span class="menu-label">{{ theme.name }}</span>
                <span v-if="state.themeStyle === theme.id" class="check">✓</span>
              </button>
            </template>
          </div>
        </div>

        <button
          class="bar-btn"
          title="设置(模型与凭证)"
          @click="state.modelPanelVisible = !state.modelPanelVisible"
        >
          <svg class="ico" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 5.25h4.1M10.2 5.25h3.3M2.5 10.75h3.3M9.4 10.75h4.1" />
            <circle cx="8.4" cy="5.25" r="1.6" />
            <circle cx="7.6" cy="10.75" r="1.6" />
          </svg>
        </button>
        <div class="controls">
          <button
            class="win-btn"
            :title="state.theme === 'dark' ? '切换为亮色' : '切换为暗色'"
            @click="toggleTheme"
          >
            <svg class="ico win-ico" viewBox="0 0 16 16" aria-hidden="true">
              <template v-if="state.theme === 'dark'">
                <circle cx="8" cy="8" r="3.2" />
                <path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1" />
              </template>
              <path v-else d="M13 9.6A5.2 5.2 0 0 1 6.4 3a5.4 5.4 0 1 0 6.6 6.6z" />
            </svg>
          </button>
          <button class="win-btn" title="最小化" @click="windowControl('minimize')">
            <svg class="ico win-ico" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8h9" />
            </svg>
          </button>
          <button class="win-btn" :title="maximized ? '还原' : '最大化'" @click="windowControl('toggle-maximize')">
            <svg class="ico win-ico" viewBox="0 0 16 16" aria-hidden="true">
              <template v-if="maximized">
                <rect x="3.2" y="5.6" width="7.2" height="7.2" rx="1" />
                <path d="M5.6 5.6V4.2c0-.6.4-1 1-1h5.2c.6 0 1 .4 1 1v5.2c0 .6-.4 1-1 1h-1.4" />
              </template>
              <rect v-else x="3.6" y="3.6" width="8.8" height="8.8" rx="1.2" />
            </svg>
          </button>
          <button class="win-btn close" title="关闭" @click="windowControl('close')">
            <svg class="ico win-ico" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped>
.titlebar {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
  user-select: none;
}

.bar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 40px;
  padding: 0 0 0 10px;
}

.left,
.right,
.controls {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.bar-row .left {
  flex: 1;
  gap: 6px;
}

.bar-row .right {
  flex-shrink: 0;
}

/* 会话标题:占剩余宽度,过长省略,不挤压右侧按钮 */
.session-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--text);
}

/* 应用图标:缩小并裁成圆形,细描边与深色底拉开层次 */
.app-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  border-radius: 50%;
  border: 1px solid var(--border);
}

.app-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--accent);
}

/* 顶栏按钮:透明底、圆角、只在 hover/展开时出现色块 */
.bar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--dim);
  font-size: 13px;
  line-height: 1;
}

.bar-btn:hover {
  background: var(--accent-soft);
  border-color: transparent;
  color: var(--text);
}

.bar-btn.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.ico .fill {
  fill: currentColor;
  stroke: none;
  opacity: 0.35;
}

.bar-btn.text {
  padding: 0 8px;
}

.ico {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
}

.tb-item {
  position: relative;
  display: inline-flex;
  align-items: center;
}

/* 弹出菜单挂在标题栏下,容器本身也声明 no-drag 避免空白区拖走窗口 */
.tb-item .menu {
  -webkit-app-region: no-drag;
}

.menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 50;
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
  gap: 12px;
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
  flex: 1;
}

.shortcut {
  color: var(--dim);
  font-size: 12px;
}

/* 凭证状态胶囊:点击在资源管理器里定位 credentials.json */
.chip {
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: transparent;
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
}

.chip:hover {
  background: var(--accent-soft);
  border-color: currentColor;
}

.chip-ok {
  color: var(--ok);
  border-color: var(--ok-border);
}

.chip-bad {
  color: var(--danger);
  border-color: var(--danger-border);
}

.controls {
  gap: 0;
  height: 100%;
}

.win-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--dim);
  font-size: 13px;
  transition: background 0.12s ease, color 0.12s ease;
}

.win-ico {
  width: 14px;
  height: 14px;
  stroke-width: 1.2;
}

.win-btn:hover {
  background: var(--accent-soft);
  color: var(--text);
}

.win-btn:active {
  background: var(--accent-strong);
}

.win-btn.close:hover {
  background: var(--danger);
  color: var(--on-danger);
}

.win-btn.close:active {
  background: var(--danger);
  color: var(--on-danger);
}

/* 样式主题菜单:靠右弹出,自定义主题多时内部滚动 */
.style-item .menu {
  left: auto;
  right: 0;
  max-height: 62vh;
  overflow-y: auto;
  min-width: 200px;
}

.menu-group {
  padding: 6px 10px 2px;
  color: var(--dim);
  font-size: 11px;
  white-space: nowrap;
}

/* 色板预览:当前主题的配色速览 */
.swatch {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 4px;
}

.swatch.none {
  border-style: dashed;
  background: transparent;
}

.swatch.custom {
  background: linear-gradient(135deg, var(--dim), var(--accent));
}

.menu-item.current {
  color: var(--accent);
}

.menu-item .check {
  color: var(--accent);
  font-size: 12px;
}
</style>
