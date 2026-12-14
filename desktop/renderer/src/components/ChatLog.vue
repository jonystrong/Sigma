<script setup lang="ts">
import type { ChatEntry } from '../sigma'
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { credBanner, searchMatches, state } from '../store'

const FRAMES = [
  '⠋',
  '⠙',
  '⠹',
  '⠸',
  '⠼',
  '⠴',
  '⠦',
  '⠧',
  '⠇',
  '⠏',
]

const logEl = ref<HTMLElement | null>(null)
const frame = ref(0)
let timer: ReturnType<typeof setInterval> | null = null

watch(() => state.busy, (busy) => {
  if (busy && timer == null) {
    timer = setInterval(() => {
      frame.value = (frame.value + 1) % FRAMES.length
    }, 80)
  }
  else if (!busy && timer != null) {
    clearInterval(timer)
    timer = null
    frame.value = 0
  }
})

onUnmounted(() => {
  if (timer != null)
    clearInterval(timer)
})

const spinnerText = computed(() => {
  const frameChar = FRAMES[frame.value] ?? FRAMES[0]!
  return state.activeTool
    ? `${frameChar} 执行 ${state.activeTool}`
    : `${frameChar} 思考中`
})

const liveVisible = computed(() =>
  state.busy || state.streaming.thinking.length > 0 || state.streaming.text.length > 0,
)

/** 搜索时渲染过滤后的条目,否则渲染全量 */
const visibleEntries = computed(() => searchMatches.value ?? state.entries)

// 内容、流式片段或搜索关键词变化时滚到底部
watch(
  () => [
    state.entries.length,
    state.streaming.thinking,
    state.streaming.text,
    state.busy,
    state.searchQuery,
  ] as const,
  () => {
    void nextTick(() => {
      const el = logEl.value
      if (el)
        el.scrollTop = el.scrollHeight
    })
  },
)

function isTool(e: ChatEntry): e is Extract<ChatEntry, { kind: 'tool' }> {
  return e.kind === 'tool'
}
</script>

<template>
  <div ref="logEl" class="log">
    <div v-if="credBanner" class="cred-banner">
      {{ credBanner }}
    </div>
    <div v-if="searchMatches" class="search-hits">
      找到 {{ searchMatches.length }} 条匹配
    </div>
    <template v-for="(e, i) in visibleEntries" :key="i">
      <div v-if="e.kind === 'user'" class="entry user">
        <span class="prefix">❯ </span><span class="pre">{{ e.text }}</span>
      </div>
      <div v-else-if="e.kind === 'assistant'" class="entry assistant pre">
        {{ e.text }}
      </div>
      <div v-else-if="e.kind === 'thinking'" class="entry thinking pre">
        <span class="prefix">… </span>{{ e.text }}
      </div>
      <div v-else-if="isTool(e)" class="entry tool">
        <span class="tool-name">· {{ e.name }}</span>
        <span v-if="e.inputPreview" class="tool-input"> {{ e.inputPreview }}</span>
      </div>
      <div v-else-if="e.kind === 'toolResult'" class="entry tool-result" :class="e.ok ? 'ok' : 'fail'">
        {{ e.ok ? '  ✓' : '  ✗' }} {{ e.name }} · {{ e.duration }}<span v-if="e.preview"> · {{ e.preview }}</span>
      </div>
      <div v-else-if="e.kind === 'summary'" class="entry summary">
        ── {{ e.text }} ──
      </div>
      <div v-else-if="e.kind === 'error'" class="entry error">
        [错误] {{ e.text }}
      </div>
      <div v-else class="entry info pre">
        {{ e.text }}
      </div>
    </template>
    <div v-if="liveVisible" class="live">
      <div v-if="state.streaming.thinking" class="live-thinking pre">
        {{ state.streaming.thinking }}
      </div>
      <div v-if="state.streaming.text" class="live-text pre">
        {{ state.streaming.text }}
      </div>
      <div v-if="state.busy" class="spinner">
        {{ spinnerText }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.log {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px 12px;
  min-height: 0;
}

.cred-banner {
  color: var(--danger);
  border: 1px solid var(--danger-border);
  background: var(--danger-soft);
  border-radius: 6px;
  padding: 8px 12px;
  margin-bottom: 12px;
  font-size: 13px;
  white-space: pre-wrap;
  word-break: break-all;
}

.search-hits {
  color: var(--dim);
  font-size: 13px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 12px;
}

.entry {
  margin-bottom: 12px;
  max-width: 100%;
  line-height: 1.7;
  overflow-wrap: break-word;
}

.pre {
  white-space: pre-wrap;
}

.user .prefix {
  color: var(--accent);
  font-weight: 700;
}

.assistant {
  color: var(--text);
}

.thinking {
  color: var(--dim);
}

.thinking .prefix {
  color: var(--dim);
}

.tool {
  color: var(--accent);
}

.tool-input {
  color: var(--dim);
}

.tool-result.ok {
  color: var(--dim);
}

.tool-result.fail {
  color: var(--danger);
}

.summary {
  color: var(--dim);
  font-size: 12px;
  margin: 16px 0;
}

.error {
  color: var(--danger);
}

.info {
  color: var(--text);
}

.live {
  margin-top: 4px;
}

.live-thinking {
  color: var(--dim);
}

.live-text {
  color: var(--text);
}

.spinner {
  color: var(--dim);
  margin-top: 4px;
}
</style>
