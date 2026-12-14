<script setup lang="ts">
import type { ModelProfile, ModelProfilesInfo } from '../sigma'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { activateProfile, fetchModels, loadProfiles, removeProfile, saveProfile, state } from '../store'

interface AliasRow { display: string, actual: string }

interface Draft {
  /** '' 表示尚未落盘的新建草稿 */
  id: string
  name: string
  remark: string
  website: string
  apiKey: string
  baseURL: string
  models: string[]
  aliasRows: AliasRow[]
  fallbackModel: string
}

function blankDraft(): Draft {
  return {
    id: '',
    name: '',
    remark: '',
    website: '',
    apiKey: '',
    baseURL: '',
    models: [],
    aliasRows: [],
    fallbackModel: '',
  }
}

const draft = ref<Draft>(blankDraft())
const selectedId = ref('')
const showKey = ref(false)
const fetching = ref(false)

/** 当前启用入口名,抽屉头部副标题用 */
const activeName = computed(() => {
  const info = state.profiles
  if (!info?.activeProfileId)
    return ''
  return info.profiles.find(p => p.id === info.activeProfileId)?.name ?? ''
})

const nameErr = ref('')
const keyErr = ref('')
const urlErr = ref('')
const fetchErr = ref('')
const fetchOk = ref('')
const newModelInput = ref('')
const confirmDeleteId = ref('')
let deleteTimer: ReturnType<typeof setTimeout> | null = null

function clearFeedback(): void {
  nameErr.value = ''
  keyErr.value = ''
  urlErr.value = ''
  fetchErr.value = ''
  fetchOk.value = ''
}

function loadIntoDraft(p: ModelProfile): void {
  draft.value = {
    id: p.id,
    name: p.name,
    remark: p.remark ?? '',
    website: p.website ?? '',
    apiKey: p.apiKey,
    baseURL: p.baseURL,
    models: [...p.models],
    aliasRows: Object.entries(p.aliases).map(([display, actual]) => ({ display, actual: actual ?? '' })),
    fallbackModel: p.fallbackModel ?? '',
  }
  selectedId.value = p.id
  clearFeedback()
}

function newDraft(): void {
  draft.value = blankDraft()
  selectedId.value = ''
  clearFeedback()
}

function select(id: string): void {
  const p = state.profiles?.profiles.find(x => x.id === id)
  if (p)
    loadIntoDraft(p)
}

/** 默认选中:优先启用项,否则第一项 */
function pickDefault(info: ModelProfilesInfo): void {
  const target = info.activeProfileId
    ? info.profiles.find(p => p.id === info.activeProfileId)
    : undefined
  const p = target ?? info.profiles[0]
  if (p)
    loadIntoDraft(p)
}

// 档案列表变化后维护编辑态:选中项被删则回草稿;无选中则优先选启用项
watch(() => state.profiles, (info) => {
  if (!info)
    return
  if (selectedId.value && !info.profiles.some(p => p.id === selectedId.value)) {
    newDraft()
    return
  }
  if (!selectedId.value)
    pickDefault(info)
})

onMounted(() => {
  if (!state.profiles)
    void loadProfiles()
  else
    pickDefault(state.profiles)
})

onUnmounted(() => {
  if (deleteTimer != null)
    clearTimeout(deleteTimer)
})

function removeModelLocal(id: string): void {
  draft.value.models = draft.value.models.filter(m => m !== id)
  if (draft.value.fallbackModel === id)
    draft.value.fallbackModel = ''
}

function addModelLocal(): void {
  const id = newModelInput.value.trim()
  if (!id)
    return
  if (!draft.value.models.includes(id))
    draft.value.models.push(id)
  newModelInput.value = ''
}

async function fetchModelList(): Promise<void> {
  if (fetching.value)
    return
  fetchErr.value = ''
  fetchOk.value = ''
  const baseURL = draft.value.baseURL.trim()
  const apiKey = draft.value.apiKey.trim()
  if (!baseURL || !apiKey) {
    fetchErr.value = '需先填写请求地址与 API Key'
    return
  }
  fetching.value = true
  try {
    const ids = await fetchModels(baseURL, apiKey)
    const set = new Set(draft.value.models)
    let added = 0
    for (const id of ids) {
      if (!set.has(id)) {
        set.add(id)
        added++
      }
    }
    draft.value.models = [...set]
    fetchOk.value = `已获取 ${ids.length} 个模型,新增 ${added} 个`
  }
  catch (error) {
    const msg = error instanceof Error
      ? error.message
      : String(error)
    fetchErr.value = `获取失败:${msg};网关可能不支持模型列表接口,请手动填写`
  }
  finally {
    fetching.value = false
  }
}

/** 校验并保存当前表单;成功后保持编辑态。返回是否成功 */
async function saveCurrent(): Promise<boolean> {
  const name = draft.value.name.trim()
  const apiKey = draft.value.apiKey.trim()
  const baseURL = draft.value.baseURL.trim()
  nameErr.value = name ? '' : '必填'
  keyErr.value = apiKey ? '' : '必填'
  urlErr.value = baseURL ? '' : '必填'
  if (!name || !apiKey || !baseURL)
    return false
  const aliases: Record<string, string> = {}
  for (const row of draft.value.aliasRows) {
    const d = row.display.trim()
    const a = row.actual.trim()
    if (d && a)
      aliases[d] = a
  }
  const remark = draft.value.remark.trim()
  const website = draft.value.website.trim()
  const profile: ModelProfile = {
    id: draft.value.id || `mp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    apiKey,
    baseURL,
    models: [...draft.value.models],
    aliases,
    ...(remark
      ? { remark }
      : {}),
    ...(website
      ? { website }
      : {}),
    ...(draft.value.fallbackModel
      ? { fallbackModel: draft.value.fallbackModel }
      : {}),
  }
  const ok = await saveProfile(profile)
  if (!ok)
    return false
  draft.value.id = profile.id
  selectedId.value = profile.id
  return true
}

async function save(): Promise<void> {
  await saveCurrent()
}

/** 启用:先保存表单,再以兜底模型(或首个模型)激活该入口 */
async function activateCurrent(): Promise<void> {
  if (!await saveCurrent())
    return
  await activateProfile(draft.value.id, draft.value.fallbackModel || draft.value.models[0])
}

function armDelete(): void {
  if (!draft.value.id)
    return
  confirmDeleteId.value = draft.value.id
  if (deleteTimer != null)
    clearTimeout(deleteTimer)
  deleteTimer = setTimeout(() => {
    deleteTimer = null
    confirmDeleteId.value = ''
  }, 3000)
}

function cancelDelete(): void {
  confirmDeleteId.value = ''
  if (deleteTimer != null) {
    clearTimeout(deleteTimer)
    deleteTimer = null
  }
}

async function confirmDelete(): Promise<void> {
  cancelDelete()
  const id = draft.value.id
  if (!id)
    return
  await removeProfile(id)
}

function close(): void {
  state.modelPanelVisible = false
}
</script>

<template>
  <div class="wrap">
    <div class="backdrop" @click="close" />
    <aside class="panel">
      <div class="head">
        <div class="head-text">
          <span class="title">模型入口配置</span>
          <span class="subtitle">
            {{ (state.profiles?.profiles ?? []).length }} 个入口<template v-if="activeName">
              · 启用中:{{ activeName }}
            </template>
          </span>
        </div>
        <span class="spacer" />
        <button class="mini close" title="关闭" @click="close">
          ✕
        </button>
      </div>
      <div class="body">
        <div class="list-col">
          <button class="new-btn" @click="newDraft">
            ＋ 新建入口
          </button>
          <ul class="profiles">
            <li
              v-for="p in state.profiles?.profiles ?? []"
              :key="p.id"
              class="p-item"
              :class="{ selected: p.id === selectedId }"
              @click="select(p.id)"
            >
              <span class="p-name">{{ p.name }}</span>
              <span class="p-url">{{ p.baseURL }}</span>
              <span v-if="p.id === state.profiles?.activeProfileId" class="p-active">● 启用中</span>
            </li>
            <li v-if="(state.profiles?.profiles ?? []).length === 0" class="p-empty">
              暂无入口,点击新建
            </li>
          </ul>
        </div>
        <div class="editor">
          <label class="field">
            <span class="flabel">名称 <em v-if="nameErr" class="err">{{ nameErr }}</em></span>
            <input v-model="draft.name" placeholder="入口名称">
          </label>
          <label class="field">
            <span class="flabel">备注</span>
            <input v-model="draft.remark" placeholder="可选">
          </label>
          <div class="field">
            <span class="flabel">官网链接</span>
            <div class="h-row">
              <input v-model="draft.website" placeholder="https://...">
              <a
                v-if="draft.website.trim()"
                class="open-link"
                :href="draft.website.trim()"
                target="_blank"
                rel="noopener"
              >打开</a>
            </div>
          </div>
          <div class="field">
            <span class="flabel">API Key <em v-if="keyErr" class="err">{{ keyErr }}</em></span>
            <div class="h-row">
              <input
                v-model="draft.apiKey"
                :type="showKey ? 'text' : 'password'"
                placeholder="sk-..."
                autocomplete="off"
              >
              <button class="mini" :title="showKey ? '隐藏' : '显示'" @click="showKey = !showKey">
                👁
              </button>
            </div>
          </div>
          <label class="field">
            <span class="flabel">请求地址 <em v-if="urlErr" class="err">{{ urlErr }}</em></span>
            <input v-model="draft.baseURL" placeholder="https://open.bigmodel.cn/api/anthropic">
          </label>
          <div class="field">
            <span class="flabel">
              模型列表
              <button class="mini" :disabled="fetching" @click="fetchModelList">一键获取</button>
            </span>
            <div v-if="fetchErr" class="err-text">
              {{ fetchErr }}
            </div>
            <div v-if="fetchOk" class="ok-text">
              {{ fetchOk }}
            </div>
            <div class="chips">
              <span v-for="m in draft.models" :key="m" class="chip-item">
                {{ m }}
                <button class="chip-x" title="移除" @click="removeModelLocal(m)">✕</button>
              </span>
              <span v-if="draft.models.length === 0" class="dim-text">暂无模型</span>
            </div>
            <div class="h-row">
              <input v-model="newModelInput" placeholder="模型 id,如 glm-4.6" @keydown.enter="addModelLocal">
              <button class="mini" :disabled="!newModelInput.trim()" @click="addModelLocal">
                添加
              </button>
            </div>
          </div>
          <div class="field">
            <span class="flabel">模型映射(显示名 → 实际 id)</span>
            <div v-for="(row, i) in draft.aliasRows" :key="i" class="h-row">
              <input v-model="row.display" placeholder="显示名">
              <span class="arrow">→</span>
              <input v-model="row.actual" list="mp-model-options" placeholder="实际模型 id">
              <button class="mini" title="移除映射" @click="draft.aliasRows.splice(i, 1)">
                ✕
              </button>
            </div>
            <datalist id="mp-model-options">
              <option v-for="m in draft.models" :key="m" :value="m" />
            </datalist>
            <div>
              <button class="mini" @click="draft.aliasRows.push({ display: '', actual: '' })">
                添加映射
              </button>
            </div>
          </div>
          <label class="field">
            <span class="flabel">默认兜底模型</span>
            <select v-model="draft.fallbackModel" class="select">
              <option value="">
                不设置
              </option>
              <option v-for="m in draft.models" :key="m" :value="m">
                {{ m }}
              </option>
            </select>
          </label>
        </div>
      </div>
      <div class="foot">
        <button class="primary" @click="save">
          保存
        </button>
        <button class="outline" @click="activateCurrent">
          启用
        </button>
        <button @click="state.credentialsDialogVisible = true">
          凭证配置
        </button>
        <span class="spacer" />
        <template v-if="draft.id && confirmDeleteId === draft.id">
          <button class="danger" @click="confirmDelete">
            确认删除
          </button>
          <button @click="cancelDelete">
            取消
          </button>
        </template>
        <button v-else class="danger-outline" :disabled="!draft.id" @click="armDelete">
          删除
        </button>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: var(--overlay);
}

.panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 41;
  width: 520px;
  max-width: 100vw;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border-left: 1px solid var(--border);
  box-shadow: -12px 0 32px var(--shadow-color);
}

.head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.head-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.title {
  font-weight: 700;
  font-size: 14px;
}

.subtitle {
  color: var(--dim);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.spacer {
  flex: 1;
}

.mini {
  padding: 1px 6px;
  font-size: 13px;
}

.close {
  border-color: transparent;
  background: transparent;
  color: var(--dim);
}

.close:hover {
  color: var(--text);
  border-color: var(--border);
}

/* 两栏各自滚动:左侧入口列表不会跟着右侧表单一起跑 */
.body {
  display: flex;
  gap: 16px;
  padding: 14px 16px 4px;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.list-col {
  width: 168px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}

.new-btn {
  padding: 6px 8px;
  font-size: 13px;
  border-style: dashed;
  color: var(--dim);
  background: transparent;
}

.new-btn:hover {
  color: var(--accent);
  background: var(--accent-soft);
}

.profiles {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.p-item {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: border-color 0.12s ease, background 0.12s ease;
}

.p-item:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.p-item.selected {
  border-color: var(--accent);
  background: var(--accent-strong);
}

.p-name {
  font-weight: 600;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.p-url {
  color: var(--dim);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.p-active {
  color: var(--ok);
  font-size: 11px;
}

.p-empty {
  color: var(--dim);
  font-size: 13px;
}

/* 右侧表单独占滚动,底部留白避免最后一个控件贴边被裁 */
.editor {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 6px 20px 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.flabel {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--dim);
  font-size: 12px;
}

.err {
  color: var(--danger);
  font-style: normal;
}

.h-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.h-row input {
  flex: 1;
  min-width: 0;
}

.open-link {
  color: var(--accent);
  font-size: 13px;
  flex-shrink: 0;
}

.arrow {
  color: var(--dim);
  flex-shrink: 0;
}

/* 抽屉内的输入框统一 30px 高、6px 圆角,聚焦时描边加光晕 */
.editor input,
.editor select,
.editor .mini {
  height: 30px;
  border-radius: 6px;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}

.editor .mini {
  padding: 0 10px;
  flex-shrink: 0;
}

.editor input:focus,
.editor select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

/* 模型 id 胶囊 */
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 0;
}

.chip-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 4px 0 9px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 12px;
  background: var(--bg);
  overflow-wrap: anywhere;
}

.chip-x {
  border: none;
  background: transparent;
  padding: 0 4px;
  font-size: 11px;
  color: var(--dim);
  line-height: 1;
}

.chip-x:hover {
  color: var(--danger);
  border-color: transparent;
}

.err-text {
  color: var(--danger);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.ok-text {
  color: var(--ok);
  font-size: 12px;
}

.dim-text {
  color: var(--dim);
  font-size: 12px;
}

/* 下拉框:去掉系统箭头,换成自绘小三角,悬停/聚焦有反馈 */
.select {
  appearance: none;
  width: 100%;
  padding: 0 28px 0 9px;
  color: var(--text);
  cursor: pointer;
  background-color: var(--bg);
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%238a949e' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round' d='M4.5 6.5L8 10l3.5-3.5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 8px center;
  background-size: 12px;
}

.select:hover {
  border-color: var(--accent);
  background-color: var(--accent-soft);
}

.select option {
  background: var(--panel);
  color: var(--text);
}

/* 底部操作栏常驻,不随表单滚动,避免滚到底被裁掉 */
.foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-top: 1px solid var(--border);
  background: var(--panel);
  flex-shrink: 0;
}

.foot button {
  height: 28px;
  padding: 0 12px;
  border-radius: 6px;
}

.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #04141b;
  font-weight: 600;
}

.primary:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: #04141b;
  filter: brightness(1.08);
}

.outline {
  color: var(--accent);
  border-color: var(--accent);
}

.outline:hover {
  background: var(--accent-soft);
}

.danger {
  color: var(--danger);
  border-color: var(--danger);
}

.danger:hover {
  background: var(--danger-soft);
  color: var(--danger);
}

.danger-outline {
  color: var(--danger);
  border-color: var(--danger-border);
}

.danger-outline:hover {
  border-color: var(--danger);
  color: var(--danger);
  background: var(--danger-soft);
}
</style>
