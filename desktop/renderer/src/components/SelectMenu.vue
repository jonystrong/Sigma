<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(defineProps<{
  modelValue: string
  options: string[]
  placeholder?: string
  /** 可输入并过滤候选(用于模型映射的"实际模型 id") */
  editable?: boolean
  /** 空值选项文案,传入则在候选顶部插入一项值为 '' 的选项 */
  emptyLabel?: string
}>(), {
  placeholder: '请选择',
  editable: false,
  emptyLabel: '',
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  /** 从候选项中选定(区别于手动输入),父级可据此做联动填充 */
  'choose': [value: string]
}>()

const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const open = ref(false)
const active = ref(-1)
const menuStyle = ref<Record<string, string>>({})
/** 搜索词:与已选值(modelValue)分离,避免选中后候选项被自身过滤而变少 */
const query = ref('')

/** 候选项:仅按当前搜索词过滤,而非已选值 */
const list = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (props.editable && q)
    return props.options.filter(o => o.toLowerCase().includes(q))
  return props.options
})

function labelOf(value: string): string {
  return value === ''
    ? (props.emptyLabel || '不设置')
    : value
}

/** 弹出层用 fixed 定位并挂到 body,避免被抽屉内滚动容器裁切 */
async function place(): Promise<void> {
  if (!open.value)
    return
  const el = trigger.value
  if (!el)
    return
  await nextTick()
  const rect = el.getBoundingClientRect()
  const height = menu.value?.offsetHeight ?? 200
  const gap = 4
  const below = window.innerHeight - rect.bottom - gap
  const above = rect.top - gap
  const up = below < Math.min(height, 180) && above > below
  const top = up
    ? rect.top - gap - height
    : rect.bottom + gap
  menuStyle.value = {
    top: `${Math.max(4, top)}px`,
    left: `${rect.left}px`,
    width: `${rect.width}px`,
  }
}

function toggle(force?: boolean): void {
  const next = force ?? !open.value
  if (next === open.value)
    return
  open.value = next
  if (open.value) {
    active.value = -1
    // 每次打开都清空搜索词,展示完整候选(选中后不会被自身名称过滤)
    query.value = ''
    void place()
  }
}

function choose(value: string): void {
  emit('update:modelValue', value)
  emit('choose', value)
  query.value = ''
  open.value = false
  active.value = -1
}

function onInput(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  emit('update:modelValue', value)
  query.value = value
  active.value = -1
  if (!open.value)
    open.value = true
  void place()
}

function move(step: number): void {
  if (list.value.length === 0)
    return
  active.value = (active.value + step + list.value.length) % list.value.length
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) {
      toggle(true)
      return
    }
    move(event.key === 'ArrowDown'
      ? 1
      : -1)
  }
  else if (event.key === 'Enter') {
    event.preventDefault()
    if (open.value && active.value >= 0 && list.value[active.value] !== undefined)
      choose(list.value[active.value])
    else if (open.value)
      open.value = false
  }
  else if (event.key === 'Escape' && open.value) {
    event.preventDefault()
    open.value = false
  }
}

function onOutside(event: PointerEvent): void {
  const target = event.target as Node
  if (root.value?.contains(target) || menu.value?.contains(target))
    return
  open.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onOutside, true)
  document.addEventListener('scroll', place, true)
  window.addEventListener('resize', place)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside, true)
  document.removeEventListener('scroll', place, true)
  window.removeEventListener('resize', place)
})
</script>

<template>
  <div ref="root" class="sel" :class="{ 'is-open': open }" @keydown="onKeydown">
    <div v-if="editable" ref="trigger" class="sel-trigger">
      <input
        class="sel-input"
        :value="modelValue"
        :placeholder="placeholder"
        autocomplete="off"
        @focus="toggle(true)"
        @input="onInput"
      >
      <button type="button" class="sel-caret-btn" tabindex="-1" title="选择模型" @click="toggle()">
        <svg class="sel-caret" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
    </div>
    <button v-else ref="trigger" type="button" class="sel-trigger" @click="toggle()">
      <span class="sel-text" :class="{ placeholder: !modelValue }">
        {{ modelValue ? labelOf(modelValue) : placeholder }}
      </span>
      <svg class="sel-caret" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 6l4 4 4-4" />
      </svg>
    </button>

    <Teleport to="body">
      <Transition name="sel-pop">
        <ul v-if="open" ref="menu" class="sel-menu" :style="menuStyle" role="listbox">
          <li
            v-if="emptyLabel"
            class="sel-opt"
            :class="{ active: active === 0, selected: !modelValue }"
            @click="choose('')"
          >
            <span>{{ emptyLabel }}</span>
            <svg v-if="!modelValue" class="sel-check" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8.5l3 3 6-7" />
            </svg>
          </li>
          <li
            v-for="(o, i) in list"
            :key="o"
            class="sel-opt"
            :class="{ active: active === i + (emptyLabel ? 1 : 0), selected: modelValue === o }"
            @click="choose(o)"
          >
            <span>{{ o }}</span>
            <svg v-if="modelValue === o" class="sel-check" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8.5l3 3 6-7" />
            </svg>
          </li>
          <li v-if="list.length === 0" class="sel-empty">
            无匹配模型
          </li>
        </ul>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.sel {
  position: relative;
  flex: 1;
  min-width: 0;
}

.sel-trigger {
  display: flex;
  align-items: center;
  width: 100%;
  height: 30px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}

button.sel-trigger:hover {
  border-color: var(--accent);
}

.sel.is-open .sel-trigger {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.sel-text {
  flex: 1;
  min-width: 0;
  padding: 0 9px;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sel-text.placeholder {
  color: var(--dim);
}

.sel-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 9px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
}

.sel-input::placeholder {
  color: var(--dim);
}

.sel-caret-btn {
  display: inline-flex;
  align-items: center;
  height: 100%;
  padding: 0 8px 0 4px;
  border: none;
  background: transparent;
}

.sel-caret {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  fill: none;
  stroke: var(--dim);
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: stroke 0.12s ease, transform 0.18s ease;
}

.sel.is-open .sel-caret {
  stroke: var(--accent);
  transform: rotate(180deg);
}

/* 弹出层:主题变量配色 + 阴影圆角,选中项带勾,支持过渡 */
.sel-menu {
  position: fixed;
  z-index: 100;
  margin: 0;
  padding: 4px;
  list-style: none;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 12px 32px var(--shadow-color);
  max-height: 240px;
  overflow-y: auto;
}

.sel-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 5px;
  font-size: 13px;
  line-height: 1.4;
  color: var(--text);
  cursor: pointer;
  transition: background 0.1s ease, color 0.1s ease;
}

.sel-opt > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sel-opt:hover,
.sel-opt.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.sel-opt.selected {
  color: var(--accent);
  font-weight: 600;
}

.sel-check {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.sel-empty {
  padding: 10px 8px;
  text-align: center;
  color: var(--dim);
  font-size: 12px;
}

.sel-pop-enter-active,
.sel-pop-leave-active {
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.sel-pop-enter-from,
.sel-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
