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
/** 待确认撤回的轮次序号 */
const pendingRewind = ref<number | null>(null)
/** 待确认签出分支的轮次序号 */
const pendingFork = ref<number | null>(null)
/** 弹窗确认操作进行中:防重复点击 */
const dialogBusy = ref(false)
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

function onDialogKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && !dialogBusy.value) {
    pendingRewind.value = null
    pendingFork.value = null
  }
}

onMounted(() => {
  logEl.value?.addEventListener('scroll', onLogScroll, { passive: true })
  window.addEventListener('keydown', onDialogKeydown)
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
  window.removeEventListener('keydown', onDialogKeydown)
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

/** 组内一段连续同类条目:过程段折叠,结论段保持可见 */
interface EntrySegment {
  detail: boolean
  entries: ChatEntry[]
}

/** 按轮次把条目聚成组:无轮次归属的条目(通知/汇总/错误)跟随前一组保持时序 */
interface TurnGroup {
  turn: number | null
  entries: ChatEntry[]
  segments: EntrySegment[]
}

/** 过程类条目(思考/工具调用/工具结果):连续成段后折叠 */
function isDetailEntry(e: ChatEntry): boolean {
  return e.kind === 'thinking' || e.kind === 'tool' || e.kind === 'toolResult'
}

/** 把组内连续同类条目切成段:过程段折叠,结论段保持可见 */
function segmentEntries(entries: ChatEntry[]): EntrySegment[] {
  const segments: EntrySegment[] = []
  for (const e of entries) {
    const detail = isDetailEntry(e)
    const last = segments.at(-1)
    if (last && last.detail === detail) {
      last.entries.push(e)
    }
    else {
      segments.push({
        detail,
        entries: [e],
      })
    }
  }
  return segments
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
        segments: [],
      })
    }
  }
  for (const g of groups)
    g.segments = segmentEntries(g.entries)
  return groups
})

/** 已展开的过程段 key(`组索引:段索引`),缺席即折叠 */
const expandedRuns = ref<Set<string>>(new Set())

function isRunOpen(gi: number, si: number): boolean {
  return expandedRuns.value.has(`${gi}:${si}`)
}

function toggleRun(gi: number, si: number): void {
  const key = `${gi}:${si}`
  const next = new Set(expandedRuns.value)
  if (next.has(key))
    next.delete(key)
  else
    next.add(key)
  expandedRuns.value = next
}

/** 折叠条概要:几段思考、几次工具调用 */
function runSummary(entries: ChatEntry[]): string {
  const thinks = entries.filter(e => e.kind === 'thinking').length
  const tools = entries.filter(e => isTool(e)).length
  const parts: string[] = []
  if (thinks > 0)
    parts.push(`思考 ×${thinks}`)
  if (tools > 0)
    parts.push(`工具 ×${tools}`)
  return parts.length > 0
    ? parts.join(' · ')
    : '过程记录'
}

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

/* ── 每轮操作:撤回 / 分支(图标按钮 + 确认弹窗) ─────────── */

function askRewind(turn: number): void {
  pendingFork.value = null
  pendingRewind.value = turn
}

function askFork(turn: number): void {
  pendingRewind.value = null
  pendingFork.value = turn
}

function closeDialogs(): void {
  if (dialogBusy.value)
    return
  pendingRewind.value = null
  pendingFork.value = null
}

async function confirmRewind(): Promise<void> {
  const turn = pendingRewind.value
  if (turn == null || dialogBusy.value)
    return
  dialogBusy.value = true
  // 弹窗保持打开并展示 loading,直到回滚与删除完成
  try {
    await rewindTurn(turn)
  }
  finally {
    dialogBusy.value = false
    pendingRewind.value = null
  }
}

async function confirmFork(): Promise<void> {
  const turn = pendingFork.value
  if (turn == null || dialogBusy.value)
    return
  dialogBusy.value = true
  // 签出分支要归档并压缩摘要,耗时较长:弹窗保持打开并展示 loading
  try {
    await forkFromTurn(turn)
  }
  finally {
    dialogBusy.value = false
    pendingFork.value = null
  }
}

// 会话切换(含分支/撤回)后,弹窗、悬浮预览与过程段展开状态一并作废,并恢复跟随到底部
watch(() => state.snapshot?.sessionId, () => {
  // 操作进行中不关闭弹窗(由 confirm 的 finally 收尾),避免 loading 中途消失
  if (!dialogBusy.value) {
    pendingRewind.value = null
    pendingFork.value = null
  }
  hoverTurn.value = null
  activeTurn.value = null
  expandedRuns.value = new Set()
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
                  class="ta-icon danger"
                  title="撤销本轮(回滚本轮文件修改并删除本轮消息)"
                  aria-label="撤销本轮"
                  @click="askRewind(g.turn!)"
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3.2 5.2h6.2a3.6 3.6 0 0 1 0 7.2H6.2" />
                    <path d="M5.8 2.6 3.2 5.2l2.6 2.6" />
                  </svg>
                </button>
                <button
                  class="ta-icon"
                  title="从本轮签出新会话分支(保留本轮及之后,压缩之前记忆)"
                  aria-label="签出会话分支"
                  @click="askFork(g.turn!)"
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="3.6" cy="3.6" r="1.6" />
                    <circle cx="3.6" cy="12.4" r="1.6" />
                    <circle cx="11.8" cy="5.4" r="1.6" />
                    <path d="M3.6 5.2v5.6" />
                    <path d="M11.8 7v1a2.8 2.8 0 0 1-2.8 2.8H3.6" />
                  </svg>
                </button>
              </span>
            </div>
            <template v-for="(seg, si) in g.segments" :key="si">
              <!-- 过程详情折叠条:默认折叠,点击展开该段思考/工具记录 -->
              <button
                v-if="seg.detail"
                class="detail-toggle"
                :aria-expanded="isRunOpen(gi, si)"
                @click="toggleRun(gi, si)"
              >
                <svg
                  class="detail-arrow"
                  :class="{ open: isRunOpen(gi, si) }"
                  viewBox="0 0 24 24"
                  width="12"
                  height="12"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="m9 18 6-6-6-6" />
                </svg> 过程详情 · {{ runSummary(seg.entries) }}
              </button>
              <div v-if="!seg.detail || isRunOpen(gi, si)" class="detail-body" :class="{ nested: seg.detail }">
                <template v-for="(e, ei) in seg.entries" :key="ei">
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

    <!-- 滚动到底部按钮:离开底部时浮现,贴底自动隐藏 -->
    <Transition name="fade-up">
      <button
        v-if="!followBottom"
        class="scroll-bottom-btn"
        title="滚动到底部"
        aria-label="滚动到底部"
        @click="scrollToBottom"
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 5v14" />
          <path d="m19 12-7 7-7-7" />
        </svg>
      </button>
    </Transition>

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

    <!-- 轮次撤销确认弹窗:危险操作二次确认 -->
    <Teleport to="body">
      <div v-if="pendingRewind != null" class="modal-overlay" @click.self="closeDialogs">
        <div class="modal-dialog" role="alertdialog" aria-modal="true" aria-labelledby="rewind-dialog-title">
          <div id="rewind-dialog-title" class="modal-title">
            确认撤销第 {{ pendingRewind }} 轮？
          </div>
          <div class="modal-body">
            <p class="modal-warning">
              危险操作，不可恢复。
            </p>
            <p>将回滚本轮对文件所做的修改，并从会话中删除本轮消息；会话与其余轮次保留。之后的轮次改过的文件不会被回滚。</p>
            <div v-if="dialogBusy" class="modal-progress" role="status" aria-live="polite">
              <span class="modal-spinner" aria-hidden="true" />
              <span>正在回滚本轮修改并删除该轮消息，请稍候…</span>
            </div>
          </div>
          <div class="modal-actions">
            <button :disabled="dialogBusy" @click="closeDialogs">
              取消
            </button>
            <button class="modal-danger" :disabled="dialogBusy" @click="confirmRewind">
              {{ dialogBusy ? '撤销中…' : '确认撤销' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 会话分支确认弹窗:说明记忆保留与压缩截断规则 -->
    <Teleport to="body">
      <div v-if="pendingFork != null" class="modal-overlay" @click.self="closeDialogs">
        <div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="fork-dialog-title">
          <div id="fork-dialog-title" class="modal-title">
            确认签出新的会话分支？
          </div>
          <div class="modal-body">
            <p>将从当前会话第 {{ pendingFork }} 轮签出一个新的会话分支：</p>
            <ul class="modal-list">
              <li>只保留第 {{ pendingFork }} 轮及之后对话的记忆</li>
              <li>之前的会话记忆会被压缩为摘要，并截断之前的会话</li>
            </ul>
            <p>原会话保持不变。</p>
            <div v-if="dialogBusy" class="modal-progress" role="status" aria-live="polite">
              <span class="modal-spinner" aria-hidden="true" />
              <span>正在压缩此前的会话记忆并签出分支，请稍候…</span>
            </div>
          </div>
          <div class="modal-actions">
            <button :disabled="dialogBusy" @click="closeDialogs">
              取消
            </button>
            <button class="modal-primary" :disabled="dialogBusy" @click="confirmFork">
              {{ dialogBusy ? '签出中…' : '签出分支' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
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
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.turn-group:hover .turn-actions,
.turn-group:focus-within .turn-actions {
  opacity: 1;
}
.ta-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  background: var(--bg);
  color: var(--dim);
  transition: color 0.12s ease, background 0.12s ease;
}
.ta-icon svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.35;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ta-icon:hover {
  color: var(--accent);
  border-color: transparent;
  background: var(--accent-soft);
}
.ta-icon.danger:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

/* 撤回/分支确认弹窗(Teleport 到 body,scoped 样式仍随组件作用域) */
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}
.modal-dialog {
  width: 400px;
  max-width: calc(100vw - 48px);
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  box-shadow: 0 10px 32px var(--shadow-color);
}
.modal-title {
  margin-bottom: 8px;
  font-size: 14px;
  font-weight: 700;
}
.modal-body {
  margin-bottom: 16px;
  color: var(--dim);
  font-size: 13px;
  line-height: 1.65;
}
.modal-body p {
  margin: 0 0 6px;
}
.modal-body p:last-child {
  margin-bottom: 0;
}
.modal-warning {
  color: var(--danger);
  font-weight: 600;
}
.modal-list {
  margin: 4px 0 8px;
  padding-left: 18px;
}
.modal-progress {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--text);
  font-size: 12px;
  line-height: 1.5;
}
.modal-spinner {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  border: 2px solid color-mix(in srgb, var(--accent) 28%, transparent);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: modal-spin 0.8s linear infinite;
}
@keyframes modal-spin {
  to {
    transform: rotate(360deg);
  }
}
.modal-actions button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
.modal-danger {
  color: var(--danger);
  border-color: var(--danger);
}
.modal-danger:hover {
  border-color: var(--danger);
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 16%, transparent);
}
.modal-primary {
  color: var(--accent);
  border-color: var(--accent);
}
.modal-primary:hover {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-soft);
}
.entry {
  margin-bottom: 12px;
  max-width: 100%;
  line-height: 1.7;
  overflow-wrap: break-word;
}

/* ── 过程详情折叠条:无边框轻量文本样式,箭头为 SVG 图标 ─────── */
.detail-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin: 2px 0 10px;
  padding: 2px 4px;
  border: none;
  background: transparent;
  color: var(--dim);
  font-size: 12px;
  line-height: 1.6;
  cursor: pointer;
  transition: color 0.12s ease;
}
.detail-toggle:hover {
  color: var(--accent);
}
.detail-arrow {
  flex: none;
  transition: transform 0.15s ease;
}
.detail-arrow.open {
  transform: rotate(90deg);
}
.detail-body.nested {
  border-left: 2px solid var(--border);
  padding-left: 12px;
  margin-bottom: 4px;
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
  white-space: pre-wrap;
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

/* ── 滚动到底部按钮:居中悬浮于对话区底部,离开底部时浮现 ───────── */
.scroll-bottom-btn {
  position: absolute;
  left: 50%;
  bottom: 2px;
  transform: translateX(-50%);
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel);
  color: var(--dim);
  box-shadow: 0 2px 10px var(--shadow-color);
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease;
}
.scroll-bottom-btn:hover {
  color: var(--accent);
  border-color: var(--accent);
}
.fade-up-enter-active,
.fade-up-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.fade-up-enter-from,
.fade-up-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(6px);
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
