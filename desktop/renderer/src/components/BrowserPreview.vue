<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { sigma } from '../sigma'
import { state } from '../store'

interface PreviewWebview extends HTMLElement {
  src: string
  canGoBack: () => boolean
  canGoForward: () => boolean
  goBack: () => void
  goForward: () => void
  reload: () => void
}

const props = defineProps<{
  /** 产物入口:挂载时直接打开指定页面(工作区内路径或 file:// / http(s) 地址) */
  initialTarget?: string
}>()

const input = ref('')
const src = ref('')
const message = ref('')
const loading = ref(false)
const canBack = ref(false)
const canForward = ref(false)
const webviewEl = ref<PreviewWebview | null>(null)

function syncNav(): void {
  const webview = webviewEl.value
  canBack.value = webview?.canGoBack() ?? false
  canForward.value = webview?.canGoForward() ?? false
}

function onFinish(): void {
  loading.value = false
  syncNav()
}

function onFail(event: Event): void {
  const detail = event as Event & { errorDescription?: string }
  loading.value = false
  message.value = `加载失败${detail.errorDescription
    ? `: ${detail.errorDescription}`
    : ''}`
}

async function load(): Promise<void> {
  message.value = ''
  try {
    const result = await sigma().resolveBrowserPreview(input.value.trim() || undefined, state.snapshot?.sessionId)
    if (result.kind === 'folder') {
      src.value = ''
      message.value = `未找到可预览页面,工作目录: ${result.target}。可在上方输入 http(s) 地址。`
      return
    }
    input.value = result.target
    const sameTarget = src.value === result.target
    src.value = result.target
    loading.value = true
    if (sameTarget) {
      await nextTick()
      webviewEl.value?.reload()
    }
  }
  catch (err) {
    loading.value = false
    message.value = err instanceof Error
      ? err.message
      : String(err)
  }
}

function goBack(): void {
  webviewEl.value?.goBack()
}

function goForward(): void {
  webviewEl.value?.goForward()
}

function reload(): void {
  void load()
}

async function openExternally(): Promise<void> {
  message.value = ''
  try {
    const result = await sigma().openBrowserPreview(input.value.trim() || src.value || undefined, state.snapshot?.sessionId)
    message.value = result.kind === 'folder'
      ? `未找到可预览页面,已打开目录: ${result.target}`
      : `已在系统浏览器打开: ${result.target}`
  }
  catch (err) {
    message.value = err instanceof Error
      ? err.message
      : String(err)
  }
}

watch(src, () => {
  loading.value = true
  canBack.value = false
  canForward.value = false
})

onMounted(() => {
  const webview = webviewEl.value
  webview?.addEventListener('did-finish-load', onFinish)
  webview?.addEventListener('did-fail-load', onFail)
  webview?.addEventListener('did-navigate', syncNav)
  // 产物入口:指定页面直接打开;未指定则保持原行为(工作区 index.html / 手输地址)
  if (props.initialTarget)
    input.value = props.initialTarget
  void load()
})

onBeforeUnmount(() => {
  const webview = webviewEl.value
  webview?.removeEventListener('did-finish-load', onFinish)
  webview?.removeEventListener('did-fail-load', onFail)
  webview?.removeEventListener('did-navigate', syncNav)
})
</script>

<template>
  <div class="browser-preview">
    <div class="title">
      网页预览
    </div>
    <div class="toolbar">
      <button title="后退" :disabled="!canBack" @click="goBack">
        ←
      </button>
      <button title="前进" :disabled="!canForward" @click="goForward">
        →
      </button>
      <button title="刷新" @click="reload">
        ↻
      </button>
      <input v-model="input" placeholder="http://localhost:5173" @keyup.enter="load">
      <button class="primary" @click="load">
        打开
      </button>
    </div>
    <div class="secondary">
      <button class="link" title="在系统浏览器中打开" @click="openExternally">
        系统浏览器
      </button>
      <span v-if="message" class="message">{{ message }}</span>
    </div>
    <div class="preview-shell">
      <div v-if="loading" class="overlay">
        正在加载…
      </div>
      <div v-if="!src" class="empty">
        未找到可预览页面。启动本地开发服务器后输入地址,或在工作目录放置 index.html。
      </div>
      <webview
        ref="webviewEl"
        class="preview"
        :src="src"
        partition="sigma-preview"
        allowpopups
      />
    </div>
  </div>
</template>

<style scoped>
.browser-preview {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  padding: 12px;
}

.title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
}

.toolbar {
  display: flex;
  gap: 4px;
  margin-bottom: 6px;
}

.toolbar button {
  flex-shrink: 0;
  min-width: 28px;
  padding: 2px 6px;
  font-size: 12px;
}

.toolbar input {
  flex: 1;
  min-width: 0;
  font-size: 11px;
}

.toolbar .primary {
  color: var(--on-accent);
  background: var(--accent);
  border-color: var(--accent);
}

.secondary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 18px;
  margin-bottom: 8px;
}

.link {
  flex-shrink: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 11px;
}

.link:hover {
  background: transparent;
}

.message {
  overflow: hidden;
  color: var(--dim);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-shell {
  position: relative;
  flex: 1;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  overflow: hidden;
}

.preview {
  width: 100%;
  height: 100%;
  border: 0;
}

.overlay,
.empty {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: var(--bg);
  color: var(--dim);
  font-size: 11px;
  line-height: 1.7;
  text-align: center;
}

.empty {
  z-index: 0;
}
</style>
