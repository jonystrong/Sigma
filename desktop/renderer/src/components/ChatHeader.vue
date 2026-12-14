<script setup lang="ts">
import type { SessionSearchHit } from '../sigma'
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  openSearchHit,
  searchAcrossSessions,
  sessionTitle,
  state,
  toggleToolbar,
} from '../store'

/** 会话窗口头部:左侧摘要标题,右侧搜索 + 工具栏开关 */

/** 搜索:当前会话过滤 + 跨会话检索(300ms 防抖) */
const searchOpen = ref(false)
const searchEl = ref<HTMLInputElement | null>(null)
let searchTimer: ReturnType<typeof setTimeout> | null = null

watch(() => state.searchQuery, (query) => {
  if (searchTimer != null)
    clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    void searchAcrossSessions(query)
  }, 300)
})

function toggleSearch(): void {
  searchOpen.value = !searchOpen.value
  if (searchOpen.value)
    void nextTick(() => searchEl.value?.focus())
  else
    closeSearch()
}

function closeSearch(): void {
  searchOpen.value = false
  state.searchQuery = ''
  state.searchResults = []
}

function hitLabel(hit: SessionSearchHit): string {
  const name = hit.title || hit.sessionId.slice(0, 8)
  if (!hit.cwd)
    return name
  const parts = hit.cwd.split(/[\\/]+/).filter(Boolean)
  return `${name} · ${parts.at(-1) ?? hit.cwd}`
}

function onGlobalKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && searchOpen.value)
    closeSearch()
}

onMounted(() => {
  document.addEventListener('keydown', onGlobalKeydown)
})

onUnmounted(() => {
  if (searchTimer != null)
    clearTimeout(searchTimer)
  document.removeEventListener('keydown', onGlobalKeydown)
})

defineExpose({ closeSearch })
</script>

<template>
  <header class="chat-header">
    <div class="ch-left">
      <span class="ch-title" :title="sessionTitle">{{ sessionTitle }}</span>
    </div>

    <div class="ch-right">
      <div class="ch-search" :class="{ expanded: searchOpen }">
        <button
          class="ch-btn"
          :class="{ active: searchOpen }"
          title="搜索聊天记录"
          @click="toggleSearch"
        >
          <svg class="ico" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="6.9" cy="6.9" r="4.15" />
            <path d="M10.1 10.1l3.2 3.2" />
          </svg>
        </button>
        <template v-if="searchOpen">
          <input
            ref="searchEl"
            v-model="state.searchQuery"
            class="ch-search-input"
            placeholder="搜索聊天记录"
            @keydown.esc="closeSearch"
          >
          <button class="ch-btn small" title="关闭搜索" @click="closeSearch">
            ✕
          </button>
          <div v-if="state.searchQuery.trim() && state.searchResults.length > 0" class="hits">
            <button
              v-for="(hit, i) in state.searchResults"
              :key="`${hit.sessionId}-${i}`"
              class="hit"
              :title="hit.snippet"
              @click="openSearchHit(hit)"
            >
              <span class="hit-title">{{ hitLabel(hit) }}</span>
              <span class="hit-snippet">{{ hit.snippet }}</span>
            </button>
          </div>
        </template>
      </div>

      <button
        class="ch-btn"
        :class="{ active: state.toolbarVisible }"
        title="展开/收起右侧工具栏"
        @click="toggleToolbar"
      >
        <svg class="ico" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="2" y="2.5" width="12" height="11" rx="1.6" />
          <path d="M10 2.5v11" />
        </svg>
      </button>
    </div>
  </header>
</template>

<style scoped>
.chat-header {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 48px;
  flex-shrink: 0;
  padding: 0 14px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}

.ch-left {
  display: flex;
  align-items: center;
  min-width: 0;
  flex: 1;
}

.ch-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ch-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.ch-search {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
}

.ch-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--dim);
  border-color: transparent;
  background: transparent;
  border-radius: 6px;
  transition: color 0.12s ease, background 0.12s ease;
}

.ch-btn:hover,
.ch-btn.active {
  color: var(--accent);
  background: var(--accent-soft);
}

.ch-btn.small {
  width: 22px;
  height: 22px;
  font-size: 12px;
}

.ico {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.ch-search-input {
  width: 180px;
  font-size: 13px;
  padding: 3px 8px;
}

/* 跨会话命中:挂在搜索框下方的结果面板 */
.hits {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 60;
  width: 420px;
  max-height: 340px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding: 4px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 4px 16px var(--shadow-color);
}

.hit {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  text-align: left;
  color: var(--text);
}

.hit:hover {
  background: var(--accent-soft);
}

.hit-title {
  font-size: 12px;
  color: var(--accent);
}

.hit-snippet {
  font-size: 12px;
  color: var(--dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
