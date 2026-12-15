<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{ text: string }>()

const root = ref<HTMLElement | null>(null)
const visible = ref(false)
const style = ref<Record<string, string>>({})
const TIP_WIDTH = 280

/** 气泡挂到 body 并固定定位,避免被抽屉内的滚动容器裁切 */
async function place(): Promise<void> {
  const el = root.value
  if (!el)
    return
  await nextTick()
  const rect = el.getBoundingClientRect()
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - TIP_WIDTH / 2),
    window.innerWidth - TIP_WIDTH - 8,
  )
  const below = window.innerHeight - rect.bottom
  const top = below < 110
    ? rect.top - 8
    : rect.bottom + 6
  style.value = {
    top: `${Math.max(8, top)}px`,
    left: `${left}px`,
    width: `${TIP_WIDTH}px`,
    transform: below < 110
      ? 'translateY(-100%)'
      : 'none',
  }
}

function show(): void {
  visible.value = true
  void place()
}

function hide(): void {
  visible.value = false
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape')
    hide()
}

onMounted(() => {
  window.addEventListener('resize', place)
  document.addEventListener('scroll', place, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', place)
  document.removeEventListener('scroll', place, true)
})
</script>

<template>
  <span
    ref="root"
    class="help"
    tabindex="0"
    role="note"
    :aria-label="props.text"
    @mouseenter="show"
    @mouseleave="hide"
    @focus="show"
    @blur="hide"
    @keydown="onKeydown"
  >?</span>
  <Teleport to="body">
    <Transition name="help-pop">
      <div v-if="visible" class="help-tip" :style="style" role="tooltip">
        {{ props.text }}
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: 50%;
  color: var(--dim);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  cursor: help;
  user-select: none;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}

.help:hover,
.help:focus-visible {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-soft);
  outline: none;
}

.help-tip {
  position: fixed;
  z-index: 120;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  color: var(--text);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.6;
  white-space: normal;
  overflow-wrap: anywhere;
  box-shadow: 0 10px 28px var(--shadow-color);
  pointer-events: none;
}

.help-pop-enter-active,
.help-pop-leave-active {
  transition: opacity 0.12s ease;
}

.help-pop-enter-from,
.help-pop-leave-to {
  opacity: 0;
}
</style>
