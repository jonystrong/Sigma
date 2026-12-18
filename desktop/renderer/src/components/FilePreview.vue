<script setup lang="ts">
import type { WorkspaceFileContent, WorkspaceMediaContent } from '../sigma'
import { computed, onMounted, ref, watch } from 'vue'
import { highlightCode } from '../markdown'
import { sigma } from '../sigma'
import { state } from '../store'
import { formatBytes, languageFromPath, mediaKindOf } from '../toolbar-utils'

const props = defineProps<{ path: string }>()

const loading = ref(true)
const error = ref('')
const file = ref<WorkspaceFileContent | null>(null)
const media = ref<WorkspaceMediaContent | null>(null)
const mediaKind = ref<'image' | 'video'>('image')

const lines = computed(() => (file.value?.content ?? '').split('\n'))
const language = computed(() => languageFromPath(props.path))

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  file.value = null
  media.value = null
  try {
    // 产物按扩展名路由:图片/视频走媒体 data URL,其余按文本读(二进制只给提示)
    const kind = mediaKindOf(props.path)
    if (kind) {
      mediaKind.value = kind
      media.value = await sigma().readWorkspaceMedia(props.path, state.snapshot?.sessionId)
    }
    else {
      file.value = await sigma().readWorkspaceFile(props.path, state.snapshot?.sessionId)
    }
  }
  catch (err) {
    error.value = err instanceof Error
      ? err.message
      : String(err)
  }
  finally {
    loading.value = false
  }
}

function openExternally(): void {
  void sigma().openPath(props.path).catch((err: unknown) => {
    error.value = err instanceof Error
      ? err.message
      : String(err)
  })
}

watch(() => props.path, () => {
  void load()
})

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="file-preview">
    <div class="file-head">
      <div class="file-name" :title="path">
        {{ path.split(/[\\/]/).pop() || path }}
      </div>
      <button title="在系统中打开文件" @click="openExternally">
        系统打开
      </button>
    </div>
    <div class="file-path" :title="path">
      {{ path }}
    </div>
    <div v-if="loading" class="hint">
      正在读取文件…
    </div>
    <div v-else-if="error" class="hint error">
      {{ error }}
    </div>
    <template v-else-if="media">
      <img v-if="mediaKind === 'image'" class="media" :src="media.dataUrl" :alt="media.name">
      <video v-else class="media" :src="media.dataUrl" controls />
      <div class="media-meta">
        {{ media.mime }} · {{ formatBytes(media.size) }}
      </div>
    </template>
    <template v-else-if="file">
      <div v-if="file.truncated" class="hint warn">
        文件较大,仅显示前 200000 字符
      </div>
      <div class="code" :class="{ binary: file.isBinary }">
        <template v-if="!file.isBinary">
          <div v-for="(line, index) in lines" :key="index" class="code-line">
            <span class="line-no">{{ index + 1 }}</span>
            <span class="line-text" v-html="highlightCode(line, language)" />
          </div>
        </template>
        <div v-else class="binary-note">
          {{ file.content }}
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.file-preview {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  padding: 12px;
}

.file-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.file-name {
  flex: 1;
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-head button {
  padding: 2px 8px;
  font-size: 11px;
}

.file-path {
  margin-bottom: 8px;
  overflow: hidden;
  color: var(--dim);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hint {
  color: var(--dim);
  font-size: 11px;
  line-height: 1.6;
}

.hint.error {
  color: var(--danger);
}

.hint.warn {
  color: var(--warn);
}

.code {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--md-code-bg);
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  font-size: 11px;
  line-height: 1.7;
}

.code-line {
  display: flex;
  min-width: max-content;
}

.line-no {
  position: sticky;
  left: 0;
  width: 34px;
  flex-shrink: 0;
  padding-right: 8px;
  border-right: 1px solid var(--border);
  background: var(--md-code-bg);
  color: var(--dim);
  text-align: right;
  user-select: none;
}

.line-text {
  padding: 0 10px;
  white-space: pre;
}

.line-text :deep(.hljs-keyword) {
  color: var(--hl-keyword);
}

.line-text :deep(.hljs-string) {
  color: var(--hl-string);
}

.line-text :deep(.hljs-number) {
  color: var(--hl-number);
}

.line-text :deep(.hljs-comment) {
  color: var(--hl-comment);
}

.line-text :deep(.hljs-title),
.line-text :deep(.hljs-title.function_) {
  color: var(--hl-title);
}

.line-text :deep(.hljs-built_in) {
  color: var(--hl-built);
}

.line-text :deep(.hljs-attr) {
  color: var(--hl-attr);
}

.binary-note {
  padding: 16px;
  color: var(--dim);
}

/* 媒体产物:自适应容器,视频/图片超限等比缩放 */
.media {
  display: block;
  max-width: 100%;
  max-height: calc(100% - 28px);
  margin: 8px auto 0;
  border: 1px solid var(--border);
  border-radius: 4px;
  object-fit: contain;
}

.media-meta {
  margin-top: 6px;
  color: var(--dim);
  font-size: 11px;
  text-align: center;
}
</style>
