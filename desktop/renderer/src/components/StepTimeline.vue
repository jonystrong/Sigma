<script setup lang="ts">
import { computed, ref } from 'vue'
import { PHASE_LABEL, STEP_STATUS_LABEL } from '../../../../src/pipeline/types'
import { abortSession, resumeSessionTurn, state } from '../store'

/** 步骤时间线默认折叠:长任务才展开看细节,普通回合不该被它挡住对话 */
const expanded = ref(false)

const plan = computed(() => state.pipeline)
const verdict = computed(() => state.verdict)
const steps = computed(() => plan.value?.steps ?? [])
const doneCount = computed(() => steps.value.filter(step => step.status === 'done').length)
/** 有步骤停在"等用户"才算挂了断点,这时候才给续跑按钮 */
const paused = computed(() => steps.value.some(step => step.status === 'waiting-user'))
/** 诉求比对有缺项/偏差/未验证:必须让用户看见,不能只写进 trace */
const gaps = computed(() => {
  const result = verdict.value
  if (!result)
    return []
  return [
    ...result.missing.map(item => `缺:${item}`),
    ...result.deviations.map(item => `偏差:${item}`),
    ...result.unverified.map(item => `未验证:${item}`),
  ]
})

const statusOf = (status: keyof typeof STEP_STATUS_LABEL): string => STEP_STATUS_LABEL[status]

function toggle(): void {
  expanded.value = !expanded.value
}

function resume(): void {
  void resumeSessionTurn()
}

function discard(): void {
  void abortSession(undefined, 'discard')
}
</script>

<template>
  <div v-if="plan && steps.length > 0" class="steps">
    <button class="steps-head" @click="toggle">
      <span class="caret">{{ expanded ? '▾' : '▸' }}</span>
      <span class="phase">{{ PHASE_LABEL[plan.phase] }}</span>
      <span class="count">{{ doneCount }}/{{ steps.length }}</span>
      <span class="goal" :title="plan.brief.goal">{{ plan.brief.goal }}</span>
      <span v-if="paused" class="paused-tag">已暂停</span>
    </button>

    <ol v-if="expanded" class="steps-body">
      <li
        v-for="step in steps"
        :key="step.id"
        class="step"
        :class="`st-${step.status}`"
      >
        <span class="id">{{ step.id }}</span>
        <span class="title" :title="step.title">{{ step.title }}</span>
        <span class="status">{{ statusOf(step.status) }}</span>
        <span v-if="step.reused" class="reused">复用 {{ step.reused }}</span>
        <div v-if="step.evidence.length > 0" class="evidence" :title="step.evidence.slice(-2).join(' · ')">
          {{ step.evidence.slice(-2).join(' · ') }}
        </div>
      </li>
    </ol>

    <div v-if="paused" class="steps-actions">
      <span class="hint">断点已保存,可以从这里接着跑</span>
      <button class="ghost" @click="discard">
        放弃断点
      </button>
      <button class="primary" @click="resume">
        继续执行
      </button>
    </div>

    <div v-if="verdict" class="verdict" :class="verdict.escalated ? 'warn' : 'ok'">
      <div class="verdict-head">
        {{ verdict.summary }}
        <span v-if="verdict.escalated" class="verdict-tag">需要你确认</span>
      </div>
      <ul v-if="gaps.length > 0" class="verdict-list">
        <li v-for="item in gaps" :key="item">
          {{ item }}
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.steps {
  margin: 0 0 6px;
  border: 1px solid var(--line, #2a2a2e);
  border-radius: 8px;
  background: var(--panel, #16161a);
  font-size: 12px;
}
.steps-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
  text-align: left;
}
.caret {
  opacity: 0.6;
}
.phase {
  padding: 0 6px;
  border-radius: 4px;
  background: rgba(120, 170, 255, 0.16);
  color: #8fb6ff;
}
.count {
  opacity: 0.7;
}
.goal {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  opacity: 0.8;
}
.paused-tag {
  color: #ffb454;
}
.steps-body {
  margin: 0;
  padding: 0 10px 8px;
  list-style: none;
}
.step {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 3px 0;
  border-top: 1px dashed rgba(255, 255, 255, 0.06);
}
.step .id {
  flex-shrink: 0;
  opacity: 0.5;
  min-width: 18px;
}
.step .title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.step .status {
  flex-shrink: 0;
  opacity: 0.75;
}
.st-done .status {
  color: #64d08a;
}
.st-failed .status {
  color: #ff6b6b;
}
.st-suspended .status {
  color: #ffb454;
}
.st-waiting-user .status {
  color: #ffb454;
}
.reused {
  flex-shrink: 0;
  max-width: 30%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  opacity: 0.6;
}
.evidence {
  flex-basis: 100%;
  min-width: 0;
  padding-left: 26px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  opacity: 0.55;
}
.steps-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}
.steps-actions .hint {
  flex: 1;
  opacity: 0.7;
}
.steps-actions button {
  padding: 3px 10px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: none;
  color: inherit;
  cursor: pointer;
}
.steps-actions .primary {
  border-color: #4a7dff;
  background: rgba(74, 125, 255, 0.18);
}
.verdict {
  padding: 6px 10px 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  font-size: 12px;
}
.verdict.ok {
  color: #64d08a;
}
.verdict.warn {
  color: #ffb454;
}
.verdict-head {
  display: flex;
  gap: 8px;
  align-items: center;
}
.verdict-tag {
  padding: 0 6px;
  border-radius: 4px;
  background: rgba(255, 180, 84, 0.16);
}
.verdict-list {
  margin: 4px 0 0;
  padding-left: 18px;
  opacity: 0.85;
}
</style>
