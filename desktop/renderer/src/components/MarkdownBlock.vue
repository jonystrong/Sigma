<script setup lang="ts">
import { computed } from 'vue'
import { renderMarkdown } from '../markdown'

/** 一块 markdown 文本的渲染;computed 按 text 缓存,流式增量不会反复解析旧条目 */
const props = defineProps<{ text: string }>()

const html = computed(() => renderMarkdown(props.text))
</script>

<template>
  <div class="md" v-html="html" />
</template>

<style scoped>
.md {
  overflow-wrap: break-word;
}

.md :deep(p) {
  margin: 0 0 8px;
}

.md :deep(p:last-child) {
  margin-bottom: 0;
}

.md :deep(h1),
.md :deep(h2),
.md :deep(h3),
.md :deep(h4),
.md :deep(h5),
.md :deep(h6) {
  margin: 14px 0 8px;
  line-height: 1.4;
  font-weight: 700;
}

.md :deep(h1) {
  font-size: 1.3em;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--border);
}

.md :deep(h2) {
  font-size: 1.18em;
}

.md :deep(h3) {
  font-size: 1.08em;
}

.md :deep(h1:first-child),
.md :deep(h2:first-child),
.md :deep(h3:first-child) {
  margin-top: 0;
}

.md :deep(ul),
.md :deep(ol) {
  margin: 0 0 8px;
  padding-left: 22px;
}

.md :deep(li) {
  margin: 2px 0;
}

.md :deep(blockquote) {
  margin: 8px 0;
  padding: 4px 12px;
  border-left: 3px solid var(--border);
  color: var(--dim);
}

.md :deep(a) {
  color: var(--accent);
  text-decoration: none;
}

.md :deep(a:hover) {
  text-decoration: underline;
}

/* 行内代码 */
.md :deep(code) {
  font-family: Consolas, 'Courier New', monospace;
  font-size: 0.92em;
  background: var(--accent-soft);
  border-radius: 4px;
  padding: 1px 5px;
}

/* 代码块:markdown-it highlight 已输出 md-code 包裹 */
.md :deep(.md-code) {
  margin: 8px 0;
  padding: 10px 12px;
  background: var(--md-code-bg);
  border-radius: 8px;
  overflow-x: auto;
  line-height: 1.55;
}

.md :deep(.md-code code) {
  background: transparent;
  padding: 0;
  font-size: 13px;
}

/* 表格 */
.md :deep(table) {
  display: block;
  width: max-content;
  max-width: 100%;
  margin: 8px 0;
  border-collapse: collapse;
  overflow-x: auto;
  font-size: 13px;
}

.md :deep(th),
.md :deep(td) {
  border: 1px solid var(--border);
  padding: 5px 10px;
  text-align: left;
}

.md :deep(th) {
  background: var(--accent-soft);
  font-weight: 600;
}

.md :deep(hr) {
  border: none;
  border-top: 1px solid var(--border);
  margin: 12px 0;
}

/* highlight.js token 色(随主题切换) */
.md :deep(.hljs-keyword),
.md :deep(.hljs-selector-tag),
.md :deep(.hljs-literal),
.md :deep(.hljs-section) {
  color: var(--hl-keyword);
}

.md :deep(.hljs-string),
.md :deep(.hljs-regexp),
.md :deep(.hljs-addition) {
  color: var(--hl-string);
}

.md :deep(.hljs-number),
.md :deep(.hljs-symbol),
.md :deep(.hljs-bullet) {
  color: var(--hl-number);
}

.md :deep(.hljs-comment),
.md :deep(.hljs-quote),
.md :deep(.hljs-deletion) {
  color: var(--hl-comment);
  font-style: italic;
}

.md :deep(.hljs-title),
.md :deep(.hljs-name),
.md :deep(.hljs-function) {
  color: var(--hl-title);
}

.md :deep(.hljs-built_in),
.md :deep(.hljs-type),
.md :deep(.hljs-class) {
  color: var(--hl-built);
}

.md :deep(.hljs-attr),
.md :deep(.hljs-attribute),
.md :deep(.hljs-variable),
.md :deep(.hljs-template-variable),
.md :deep(.hljs-property) {
  color: var(--hl-attr);
}

.md :deep(.hljs-emphasis) {
  font-style: italic;
}

.md :deep(.hljs-strong) {
  font-weight: 700;
}
</style>
