<script setup lang="ts">
import type { ChatEntry, EngineTurn } from '../sigma'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { splitStableMarkdown } from '../markdown'
import { credBanner, forkFromTurn, openToolbarChange, rewindTurn, searchMatches, state } from '../store'
import { diffStats } from '../toolbar-utils'
import MarkdownBlock from './MarkdownBlock.vue'

/** 流式安全边界:完整段落走 markdown,尾部半截保持纯文本 */
const liveSplit = computed(() => splitStableMarkdown(state.streaming.text))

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

const logWrapEl = ref<HTMLElement | null>(null)
const logEl = ref<HTMLElement | null>(null)
const frame = ref(0)
let timer: ReturnType<typeof setInterval> | null = null
let flashTimer: ReturnType<typeof setTimeout> | null = null
let hoverTimer: ReturnType<typeof setTimeout> | null = null

/** 是否跟随底部:贴底时新内容自动滚到底,用户主动上滚看历史时暂停跟随。
 *  以 24px 为容差,避免行高取整/子像素导致的误判。 */
const BOTTOM_EPS = 24
const followBottom = ref(true)

/** 滚动时根据是否贴近底部更新跟随状态 */
function onLogScroll(): void {
  const el = logEl.value
  if (el)
    followBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_EPS
  updateActiveTurn()
}

/** 立即跳到底部并恢复跟随(用户发送/切换会话时调用) */
function scrollToBottom(): void {
  const el = logEl.value
  if (el)
    el.scrollTop = el.scrollHeight
  followBottom.value = true
}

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

onMounted(() => {
  logEl.value?.addEventListener('scroll', onLogScroll, { passive: true })
  updateActiveTurn()
})

onUnmounted(() => {
  if (timer != null)
    clearInterval(timer)
  if (hoverTimer != null)
    clearTimeout(hoverTimer)
  if (flashTimer != null)
    clearTimeout(flashTimer)
  logEl.value?.removeEventListener('scroll', onLogScroll)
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

/** 按轮次把条目聚成组:无轮次归属的条目(通知/汇总/错误)跟随前一组保持时序 */
interface TurnGroup {
  turn: number | null
  entries: ChatEntry[]
}

const entryGroups = computed<TurnGroup[]>(() => {
  const groups: TurnGroup[] = []
  for (const e of visibleEntries.value) {
    const turn = ('turn' in e
      ? e.turn
      : undefined) ?? null
    const last = groups.at(-1)
    if (last && (last.turn === turn || turn === null)) {
      last.entries.push(e)
    }
    else {
      groups.push({
        turn,
        entries: [e],
      })
    }
  }
  return groups
})

/* ── 锚点栏:对话列最右侧居中的短横杠列,悬浮显示详情,点击直达该轮 ─ */

const previewEl = ref<HTMLElement | null>(null)

/** 当前可见轮次(滚动时更新,锚点高亮用) */
const activeTurn = ref<number | null>(null)

/** 悬浮预览中的轮次 */
const hoverTurn = ref<number | null>(null)
/** 预览浮层相对 log-wrap 的坐标(px):锚点 absolute 贴对话列右缘,浮层据此定位 */
const hoverTop = ref(0)
const hoverLeft = ref(0)
/** 跳转高亮中的轮次(短暂) */
const flashTurn = ref<number | null>(null)

const previewTurn = computed<EngineTurn | null>(() =>
  state.turns.find(t => t.index === hoverTurn.value) ?? null,
)

/** 某轮的第一段 assistant 回复(预览用,截断到上限) */
function turnAssistantText(index: number): string {
  const entry = state.entries.find(e => e.kind === 'assistant' && e.turn === index)
  return entry && entry.kind === 'assistant'
    ? excerpt(entry.text, 800)
    : ''
}

const previewAssistant = computed(() => previewTurn.value
  ? turnAssistantText(previewTurn.value.index)
  : '')

function excerpt(text: string, max: number): string {
  return text.length > max
    ? `${text.slice(0, max)}…`
    : text
}

function shortText(text: string, max: number): string {
  const first = text.split('\n')[0] ?? text
  return first.length > max
    ? `${first.slice(0, max)}…`
    : first
}

/** 滚动时更新当前可见轮次:取顶部锚线之下最近的一轮,锚点据此高亮 */
function updateActiveTurn(): void {
  const log = logEl.value
  if (!log || state.turns.length === 0)
    return
  const groups = log.querySelectorAll<HTMLElement>('[data-turn]')
  let current: number | null = null
  const anchorY = log.getBoundingClientRect().top + 40
  for (const group of groups) {
    const raw = group.dataset.turn
    if (!raw)
      continue
    if (group.getBoundingClientRect().top <= anchorY)
      current = Number(raw)
  }
  // 顶部还没任何轮越过锚线时取第一轮
  const fallback = Number(groups[0]?.dataset.turn ?? 0)
  activeTurn.value = current ?? (fallback || null)
}

/** 滚动到某轮并短暂高亮 */
function jumpToTurn(turn: number): void {
  const el = logEl.value?.querySelector<HTMLElement>(`[data-turn="${turn}"]`)
  if (!el)
    return
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  activeTurn.value = turn
  flashTurn.value = turn
  if (flashTimer != null)
    clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    flashTurn.value = null
    flashTimer = null
  }, 1400)
}

/** 悬浮锚点:记录相对 log-wrap 的位置并弹出该轮详情预览 */
function onRailEnter(turn: EngineTurn, ev: MouseEvent): void {
  if (hoverTimer != null) {
    clearTimeout(hoverTimer)
    hoverTimer = null
  }
  const wrap = logWrapEl.value
  if (!wrap)
    return
  const br = (ev.currentTarget as HTMLElement).getBoundingClientRect()
  const wr = wrap.getBoundingClientRect()
  hoverTop.value = br.top - wr.top + br.height / 2
  hoverLeft.value = br.left - wr.left
  hoverTurn.value = turn.index
  void nextTick(clampPreview)
}

/** 离开锚点/浮层:稍候片刻再收起,给鼠标移入浮层留出间隙 */
function onRailLeave(): void {
  if (hoverTimer != null)
    clearTimeout(hoverTimer)
  hoverTimer = setTimeout(() => {
    hoverTimer = null
    hoverTurn.value = null
  }, 160)
}

/** 鼠标移入预览浮层时取消收起 */
function onPreviewEnter(): void {
  if (hoverTimer != null) {
    clearTimeout(hoverTimer)
    hoverTimer = null
  }
}

/** 预览浮层垂直居中于锚点,贴锚点左侧;越界时收进对话区内 */
function clampPreview(): void {
  const pop = previewEl.value
  const wrap = logWrapEl.value
  if (!pop || !wrap)
    return
  const half = pop.offsetHeight / 2
  const h = wrap.clientHeight
  hoverTop.value = Math.min(
    Math.max(hoverTop.value, half + 8),
    Math.max(half + 8, h - half - 8),
  )
  // 浮层宽度取自身实际宽度,放到锚点左缘再留 10px 间隙;左侧空间不足则贴对话区左缘
  const gap = 10
  const left = hoverLeft.value - pop.offsetWidth - gap
  hoverLeft.value = Math.max(8, left)
}

/* ── 每轮操作:撤回(二次确认)/ 分支 ───────────────────── */

/** 处于二次确认待执行状态的轮次序号 */
const armedRewind = ref<number | null>(null)

async function doRewind(turn: number): Promise<void> {
  armedRewind.value = null
  await rewindTurn(turn)
}

async function doFork(turn: number): Promise<void> {
  await forkFromTurn(turn)
}

// 会话切换(含分支/撤回)后,待确认与悬浮预览状态一并作废,并恢复跟随到底部
watch(() => state.snapshot?.sessionId, () => {
  armedRewind.value = null
  hoverTurn.value = null
  activeTurn.value = null
  followBottom.value = true
  void nextTick(scrollToBottom)
})

// 轮次变化(新会话/新轮)后重算当前高亮轮
watch(() => state.turns.length, () => {
  void nextTick(updateActiveTurn)
})

// 内容、流式片段变化时,仅在跟随底部状态才滚到底部;
// 用户主动上滚查看历史期间暂停跟随,避免每个 token 都把视图拽回底部
watch(
  () => [
    state.entries.length,
    state.streaming.thinking,
    state.streaming.text,
  ] as const,
  () => {
    void nextTick(() => {
      if (followBottom.value)
        scrollToBottom()
    })
  },
)

// 用户发送新消息时恢复跟随:确保能看到自己刚发的消息和随后开始的回复
watch(() => state.busy, (busy, wasBusy) => {
  if (busy && !wasBusy)
    followBottom.value = true
})

// 搜索命中变化时直接定位到底部结果,不受手动上滚状态影响
watch(() => state.searchQuery, () => {
  void nextTick(scrollToBottom)
})

function isTool(e: ChatEntry): e is Extract<ChatEntry, { kind: 'tool' }> {
  return e.kind === 'tool'
}

/** 工具结果关联的文件变更;对话内直接显示增删行数并跳转到工具栏 diff */
function changeOf(changeId?: string) {
  return changeId
    ? state.fileChanges.find(item => item.id === changeId)
    : undefined
}

function showChange(changeId: string): void {
  openToolbarChange(changeId)
}

function basenameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}
</script>

<template>
  <div ref="logWrapEl" class="log-wrap">
    <div ref="logEl" class="log">
      <!-- 内容限宽居中:滚动容器撑满对话列,滚动条贴对话列右缘 -->
      <div class="log-inner">
        <div v-if="credBanner" class="cred-banner">
          {{ credBanner }}
        </div>
        <template v-for="(g, gi) in entryGroups" :key="gi">
          <div
            class="turn-group"
            :class="{ flash: g.turn != null && flashTurn === g.turn }"
            :data-turn="g.turn ?? undefined"
          >
            <div v-if="g.turn != null" class="turn-head">
              <button class="turn-mark" :title="`定位第 ${g.turn} 轮`" @click="jumpToTurn(g.turn!)">
                #{{ g.turn }}
              </button>
              <span v-if="!state.busy" class="turn-actions">
                <button
                  class="ta-btn"
                  :class="{ confirm: armedRewind === g.turn }"
                  title="撤回本轮及之后的对话(会话回滚,需二次确认)"
                  @click="armedRewind === g.turn ? doRewind(g.turn!) : (armedRewind = g.turn!)"
                >
                  {{ armedRewind === g.turn ? '确认撤回?' : '↺ 撤回' }}
                </button>
                <button class="ta-btn" title="以本轮为起点新建分支会话(保留内容与记忆)" @click="doFork(g.turn!)">
                  ⑂ 分支
                </button>
              </span>
            </div>
            <template v-for="(e, ei) in g.entries" :key="ei">
              <div v-if="e.kind === 'user'" class="entry user">
                <span class="prefix">❯ </span><span class="pre">{{ e.text }}</span>
              </div>
              <div v-else-if="e.kind === 'assistant'" class="entry assistant">
                <MarkdownBlock :text="e.text" />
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
                <button
                  v-if="changeOf(e.changeId)"
                  class="change-badge"
                  :title="`查看 ${changeOf(e.changeId)!.path} 的逐行 diff`"
                  @click="showChange(e.changeId!)"
                >
                  {{ changeOf(e.changeId)!.status === 'created' ? '新建' : '已修改' }}
                  {{ basenameOf(changeOf(e.changeId)!.path) }}
                  <span class="change-add">+{{ diffStats(changeOf(e.changeId)!).added }}</span>
                  <span class="change-del">-{{ diffStats(changeOf(e.changeId)!).removed }}</span>
                </button>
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
          </div>
        </template>
        <div v-if="liveVisible" class="live">
          <div v-if="state.streaming.thinking" class="live-thinking pre">
            {{ state.streaming.thinking }}
          </div>
          <template v-if="state.streaming.text">
            <MarkdownBlock v-if="liveSplit.stable" class="live-text" :text="liveSplit.stable" />
            <div class="live-text pre">
              {{ liveSplit.tail }}
            </div>
          </template>
          <div v-if="state.busy" class="spinner">
            {{ spinnerText }}
          </div>
        </div>
      </div>
    </div>

    <!-- 对话列最右侧居中的锚点栏:短横杠指示各轮,当前轮高亮,悬浮预览,点击直达 -->
    <aside v-if="state.turns.length > 0" class="turn-rail">
      <button
        v-for="t in state.turns"
        :key="t.index"
        class="rail-item"
        :class="{ active: activeTurn === t.index }"
        :aria-label="`第 ${t.index} 轮:${shortText(t.userText, 20)}`"
        @click="jumpToTurn(t.index)"
        @mouseenter="onRailEnter(t, $event)"
        @mouseleave="onRailLeave"
      >
        <span class="rail-bar" />
      </button>
    </aside>

    <!-- 悬浮详情浮层:贴锚点左侧垂直居中,移开即收起 -->
    <div
      v-if="previewTurn"
      ref="previewEl"
      class="rail-preview"
      :style="{ top: `${hoverTop}px`, left: `${hoverLeft}px` }"
      @mouseenter="onPreviewEnter"
      @mouseleave="onRailLeave"
    >
      <div class="rp-head">
        第 {{ previewTurn.index }} 轮
      </div>
      <div class="rp-user pre">
        {{ excerpt(previewTurn.userText, 600) }}
      </div>
      <div v-if="previewAssistant" class="rp-assistant">
        <MarkdownBlock :text="previewAssistant" />
      </div>
      <div v-else class="rp-empty">
        (本轮还没有回复)
      </div>
    </div>
  </div>
</template>

<style scoped>
.log-wrap {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.log {
  flex: 1;
  overflow-y: auto;
  min-width: 0;
  min-height: 0;
}

/* 内容限宽居中,宽度与输入区一致;左右 padding 保留阅读留白 */
.log-inner {
  max-width: 960px;
  margin: 0 auto;
  padding: 16px 20px 12px;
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

/* 轮次分组:右上是锚点标记与操作按钮 */
.turn-group {
  position: relative;
  border-radius: 8px;
}

.turn-group.flash {
  background: var(--accent-soft);
  outline: 1px solid var(--accent);
  transition: background 0.3s ease;
}

.turn-head {
  position: absolute;
  top: 0;
  right: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 6px;
}

.turn-mark {
  font-size: 11px;
  line-height: 16px;
  padding: 0 8px;
  border-radius: 999px;
  color: var(--dim);
  background: var(--bg);
}

.turn-mark:hover {
  color: var(--accent);
}

.turn-actions {
  display: inline-flex;
  gap: 6px;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.turn-group:hover .turn-actions {
  opacity: 1;
}

.ta-btn {
  font-size: 11px;
  line-height: 16px;
  padding: 0 8px;
  background: var(--bg);
  color: var(--dim);
}

.ta-btn:hover {
  color: var(--accent);
}

.ta-btn.confirm {
  color: var(--danger);
  border-color: var(--danger-border);
  background: var(--danger-soft);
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

/* 用户消息给右上角操作按钮留出行高,避免遮挡 */
.user {
  padding-right: 96px;
}

.assistant {
  color: var(--text);
  padding-right: 8px;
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

.change-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 8px;
  padding: 2px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel);
  color: var(--text);
  font-size: 11px;
  line-height: 1.5;
  cursor: pointer;
  vertical-align: middle;
}

.change-badge:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.change-add {
  color: #3fb950;
}

.change-del {
  color: #f85149;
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

/* ── 锚点栏:贴对话列最右侧、垂直居中的短横杠列 ─────────────── */

.turn-rail {
  position: absolute;
  right: 10px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 15;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  max-height: calc(100% - 32px);
  padding: 6px 4px;
  overflow-y: auto;
}

.rail-item {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 12px;
  padding: 0;
  flex-shrink: 0;
  background: transparent;
  border: none;
  border-radius: 4px;
  transition: background 0.12s ease;
}

.rail-item:hover {
  background: var(--accent-soft);
}

/* 短横杠:浅灰细线,当前轮为深色加粗(对齐截图) */
.rail-bar {
  display: block;
  width: 14px;
  height: 2px;
  border-radius: 2px;
  background: var(--border-strong, var(--dim));
  opacity: 0.55;
  transition: background 0.12s ease, width 0.16s ease, opacity 0.12s ease;
}

.rail-item:hover .rail-bar {
  background: var(--accent);
  opacity: 0.9;
}

.rail-item.active .rail-bar {
  width: 18px;
  height: 3px;
  background: var(--text);
  opacity: 1;
}

/* 悬浮详情浮层:贴锚点左侧垂直居中,相对坐标由 clampPreview 收进对话区内 */
.rail-preview {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 30;
  transform: translateY(-50%);
  width: min(420px, 70%);
  max-height: 70%;
  overflow-y: auto;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  box-shadow: 0 4px 16px var(--shadow-color);
}

.rp-head {
  font-size: 12px;
  color: var(--dim);
  margin-bottom: 8px;
}

.rp-user {
  font-size: 13px;
  border-left: 2px solid var(--accent);
  padding-left: 8px;
  margin-bottom: 8px;
}

.rp-assistant {
  font-size: 13px;
  color: var(--text);
}

.rp-empty {
  font-size: 12px;
  color: var(--dim);
}
</style>
