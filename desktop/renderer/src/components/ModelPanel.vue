<script setup lang="ts">
import type { AuthField, ModelProfile, ModelProfilesInfo, UpstreamFormat } from '../sigma'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { activateProfile, fetchModels, loadProfiles, removeProfile, saveProfile, state } from '../store'
import HelpTip from './HelpTip.vue'
import SelectMenu from './SelectMenu.vue'

interface AliasRow { display: string, actual: string }

/** 高级选项文案与落盘值分离:config.json 里存稳定的短标识 */
const UPSTREAM_OPTIONS: Array<{ value: UpstreamFormat, label: string }> = [
  { value: 'anthropic', label: 'Anthropic Messages(原生)' },
  { value: 'openai-chat', label: 'OpenAI Chat Completions(需开启路由)' },
  { value: 'openai-responses', label: 'OpenAI Responses API(需开启路由)' },
  { value: 'gemini', label: 'Gemini Native generateContent (需开启路由)' },
]
const AUTH_OPTIONS: Array<{ value: AuthField, label: string }> = [
  { value: 'AUTH_TOKEN', label: 'ANTHROPIC AUTH TOKEN(默认)' },
  { value: 'API_KEY', label: 'ANTHROPIC APIKEY' },
]

const UPSTREAM_TIP = '看供应商原生支持哪种协议：Anthropic Messages 原样转发、不转换格式；其余三种由路由转成 Anthropic Messages。'
const FULL_URL_TIP = '端点路径不标准的网关才需要：地址填完整请求地址，路由原样使用、不再拼接路径。'
const AUTH_FIELD_TIP = '直连时是写进 settings.json 的变量名；经过路由时，AUTH_TOKEN 以 Bearer、API_KEY 以 x-api-key 发给上游。'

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
  upstreamFormat: UpstreamFormat
  fullURL: boolean
  authField: AuthField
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
    upstreamFormat: 'anthropic',
    fullURL: false,
    authField: 'AUTH_TOKEN',
  }
}

const draft = ref<Draft>(blankDraft())
const selectedId = ref('')
const showKey = ref(false)
const fetching = ref(false)
const advancedOpen = ref(false)

/** 统一下拉 SelectMenu 候选是纯字符串:以 label 展示,选中后换回短标识落盘 */
const upstreamLabels = UPSTREAM_OPTIONS.map(o => o.label)
const authLabels = AUTH_OPTIONS.map(o => o.label)
const upstreamLabel = computed(() => UPSTREAM_OPTIONS.find(o => o.value === draft.value.upstreamFormat)?.label ?? '')
const authLabel = computed(() => AUTH_OPTIONS.find(o => o.value === draft.value.authField)?.label ?? '')

function onUpstreamPick(label: string): void {
  const hit = UPSTREAM_OPTIONS.find(o => o.label === label)
  if (hit)
    draft.value.upstreamFormat = hit.value
}

function onAuthPick(label: string): void {
  const hit = AUTH_OPTIONS.find(o => o.label === label)
  if (hit)
    draft.value.authField = hit.value
}

/** 当前启用入口名,抽屉头部副标题用 */
const activeName = computed(() => {
  const info = state.profiles
  if (!info?.activeProfileId)
    return ''
  return info.profiles.find(p => p.id === info.activeProfileId)?.name ?? ''
})

/** 折叠态下用一句话标注已改动的高级项 */
const advancedSummary = computed(() => {
  const d = draft.value
  const label = UPSTREAM_OPTIONS.find(o => o.value === d.upstreamFormat)?.label ?? ''
  const parts: string[] = []
  if (d.upstreamFormat !== 'anthropic')
    parts.push(label)
  if (d.fullURL)
    parts.push('完整 URL')
  if (d.authField !== 'AUTH_TOKEN')
    parts.push('ANTHROPIC APIKEY')
  return parts.length > 0
    ? parts.join(' · ')
    : '默认'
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
    upstreamFormat: p.upstreamFormat ?? 'anthropic',
    fullURL: p.fullURL ?? false,
    authField: p.authField ?? 'AUTH_TOKEN',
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

/** 映射行从下拉选中实际模型 id 时,显示名同步填充为同一个值 */
function onAliasChoose(row: AliasRow, value: string): void {
  row.display = value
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
    const ids = await fetchModels({
      baseURL,
      apiKey,
      fullURL: draft.value.fullURL,
      authField: draft.value.authField,
    })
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

/** 校验并保存当前表单;成功后保持编辑态。返回保存的档案(失败为 null) */
async function saveCurrent(): Promise<ModelProfile | null> {
  const name = draft.value.name.trim()
  const apiKey = draft.value.apiKey.trim()
  const baseURL = draft.value.baseURL.trim()
  nameErr.value = name ? '' : '必填'
  keyErr.value = apiKey ? '' : '必填'
  urlErr.value = baseURL ? '' : '必填'
  if (!name || !apiKey || !baseURL)
    return null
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
    upstreamFormat: draft.value.upstreamFormat,
    fullURL: draft.value.fullURL,
    authField: draft.value.authField,
  }
  // 先锁定选中态再刷新档案列表,避免 state.profiles 变化时 watch 把草稿重置成别的入口
  const prevId = draft.value.id
  const prevSelected = selectedId.value
  draft.value.id = profile.id
  selectedId.value = profile.id
  const ok = await saveProfile(profile)
  if (!ok) {
    draft.value.id = prevId
    selectedId.value = prevSelected
    return null
  }
  return profile
}

async function save(): Promise<void> {
  await saveCurrent()
}

/** 启用:先保存表单,再以该入口的模型激活;直接用保存返回的档案,不受 watch 重置草稿影响 */
async function activateCurrent(): Promise<void> {
  const profile = await saveCurrent()
  if (!profile)
    return
  await activateProfile(profile.id, profile.fallbackModel || profile.models[0])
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
        <span class="head-icon" aria-hidden="true">
          <svg viewBox="0 0 16 16">
            <path d="M2.5 5.25h4.1M10.2 5.25h3.3M2.5 10.75h3.3M9.4 10.75h4.1" />
            <circle cx="8.4" cy="5.25" r="1.6" />
            <circle cx="7.6" cy="10.75" r="1.6" />
          </svg>
        </span>
        <div class="head-text">
          <span class="title">模型入口配置</span>
          <span class="subtitle">
            {{ (state.profiles?.profiles ?? []).length }} 个入口<template v-if="activeName">
              · 启用中:{{ activeName }}
            </template>
          </span>
        </div>
        <span class="spacer" />
        <button class="close" title="关闭" @click="close">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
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
          <div class="section">
            <span class="section-title">基本信息</span>
          </div>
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
          <div class="section">
            <span class="section-title">连接配置</span>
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
          <div class="advanced">
            <button
              class="adv-toggle"
              :aria-expanded="advancedOpen"
              @click="advancedOpen = !advancedOpen"
            >
              <svg class="adv-caret" :class="{ open: advancedOpen }" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M6 4l4 4-4 4" />
              </svg>
              <span class="adv-title">高级选项</span>
              <span class="adv-summary">{{ advancedSummary }}</span>
            </button>
            <div v-if="advancedOpen" class="adv-body">
              <div class="field">
                <span class="flabel">上游格式 <HelpTip :text="UPSTREAM_TIP" /></span>
                <SelectMenu
                  :model-value="upstreamLabel"
                  :options="upstreamLabels"
                  @update:model-value="onUpstreamPick"
                />
              </div>
              <div class="field">
                <span class="flabel">完整 URL <HelpTip :text="FULL_URL_TIP" /></span>
                <button
                  class="switch"
                  role="switch"
                  :aria-checked="draft.fullURL"
                  @click="draft.fullURL = !draft.fullURL"
                >
                  <span class="switch-track" :class="{ on: draft.fullURL }">
                    <span class="switch-knob" />
                  </span>
                  <span class="switch-label">{{ draft.fullURL ? '已开启' : '关闭' }}</span>
                </button>
              </div>
              <div class="field">
                <span class="flabel">认证字段 <HelpTip :text="AUTH_FIELD_TIP" /></span>
                <SelectMenu
                  :model-value="authLabel"
                  :options="authLabels"
                  @update:model-value="onAuthPick"
                />
              </div>
            </div>
          </div>
          <div class="section">
            <span class="section-title">模型与映射</span>
          </div>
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
              <SelectMenu
                v-model="row.actual"
                :options="draft.models"
                editable
                placeholder="实际模型 id"
                @choose="onAliasChoose(row, $event)"
              />
              <button class="mini" title="移除映射" @click="draft.aliasRows.splice(i, 1)">
                ✕
              </button>
            </div>
            <div>
              <button class="mini" @click="draft.aliasRows.push({ display: '', actual: '' })">
                添加映射
              </button>
            </div>
          </div>
          <div class="field">
            <span class="flabel">默认兜底模型</span>
            <SelectMenu v-model="draft.fallbackModel" :options="draft.models" empty-label="不设置" />
          </div>
        </div>
      </div>
      <div class="foot">
        <button class="primary" @click="save">
          <svg class="btn-ico" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 2.5h8L13 4.5v9H3zM5.5 2.5v4h5v-4M5.5 13.5v-4h5v4" />
          </svg>
          保存
        </button>
        <button class="outline" @click="activateCurrent">
          <svg class="btn-ico" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 2.5v7M5 6.5 8 9.5l3-3M3 12.5h10" />
          </svg>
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
  backdrop-filter: blur(2px);
}

.panel {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 41;
  width: 620px;
  max-width: 100vw;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border-left: 1px solid var(--border);
  border-radius: 12px 0 0 12px;
  overflow: hidden;
  box-shadow: -16px 0 48px var(--shadow-color);
}

.head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.head-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
}

.head-icon svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-color: transparent;
  background: transparent;
  color: var(--dim);
  border-radius: 6px;
  transition: background 0.12s ease, color 0.12s ease;
}

.close svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
}

.close:hover {
  color: var(--text);
  background: var(--border);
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

/* 分组标签:细线 + 小标题,把长表单切成有节奏的几段 */
.section {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}

.section::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border);
}

.section-title {
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.section:first-child {
  margin-top: 0;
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

/* 高级选项:默认折叠,展开后三项各带问号说明 */
.advanced {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
}

.adv-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 22px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--text);
  text-align: left;
}

.adv-toggle:hover .adv-title {
  color: var(--accent);
}

.adv-caret {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  fill: none;
  stroke: var(--dim);
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform 0.16s ease;
}

.adv-caret.open {
  transform: rotate(90deg);
  stroke: var(--accent);
}

.adv-title {
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

.adv-summary {
  flex: 1;
  min-width: 0;
  color: var(--dim);
  font-size: 11px;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.adv-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 2px;
}

.switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dim);
}

.switch-track {
  position: relative;
  width: 34px;
  height: 18px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel);
  transition: background 0.14s ease, border-color 0.14s ease;
}

.switch-track.on {
  background: var(--accent);
  border-color: var(--accent);
}

.switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--dim);
  transition: transform 0.14s ease, background 0.14s ease;
}

.switch-track.on .switch-knob {
  transform: translateX(16px);
  background: var(--on-accent);
}

.switch-label {
  font-size: 12px;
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

/* 抽屉内的输入框统一 30px 高、6px 圆角,聚焦时描边加光晕(下拉由 SelectMenu 自带同款样式) */
.editor input,
.editor .mini {
  height: 30px;
  border-radius: 6px;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}

.editor .mini {
  padding: 0 10px;
  flex-shrink: 0;
}

.editor input:focus {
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
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 13px;
  border-radius: 6px;
  transition: background 0.12s ease, border-color 0.12s ease, filter 0.12s ease;
}

.btn-ico {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}

.primary:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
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
