// @env node
import type { Checkpoint, TurnPlan } from './types'
import { createHash } from 'node:crypto'
import { readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../fs/atomic'

export interface CheckpointStore {
  load: (sessionId: string) => Promise<Checkpoint | null>
  save: (checkpoint: Checkpoint) => Promise<void>
  clear: (sessionId: string) => Promise<void>
  list: () => Promise<Checkpoint[]>
}

/** 计划结构 hash:只取"步骤骨架",改文案不算换计划,改步骤才算 */
export function planHash(plan: TurnPlan | null): string {
  if (!plan)
    return ''
  const skeleton = {
    turnId: plan.turnId,
    steps: plan.steps.map(step => ({
      id: step.id,
      title: step.title,
      doneWhen: step.doneWhen,
    })),
  }
  return createHash('sha256').update(JSON.stringify(skeleton)).digest('hex').slice(0, 16)
}

export interface ResumeRejection {
  ok: false
  reason: string
  hint: 'rerun' | 'continue' | 'discard'
}

/**
 * 恢复前必须过两道校验,不满足就拒绝自动续跑:
 * ① 计划没被换过(hash 一致);② 断点记录的消息长度是当前数组的合法前缀。
 * 校验不过时把差异交给用户选,不猜、不硬续。
 */
export function checkResume(
  checkpoint: Checkpoint,
  plan: TurnPlan | null,
  messagesLength: number,
): { ok: true } | ResumeRejection {
  if (checkpoint.messagesLength > messagesLength) {
    return {
      ok: false,
      reason: `断点记录 ${checkpoint.messagesLength} 条消息,当前只剩 ${messagesLength} 条:上下文已被回滚或删除`,
      hint: 'rerun',
    }
  }
  if (checkpoint.messagesLength !== messagesLength) {
    return {
      ok: false,
      reason: `断点之后又产生了 ${messagesLength - checkpoint.messagesLength} 条新消息,断点已过期`,
      hint: 'continue',
    }
  }
  if (plan && planHash(plan) !== checkpoint.planHash) {
    return {
      ok: false,
      reason: '计划结构已变更,与断点记录不一致',
      hint: 'rerun',
    }
  }
  return { ok: true }
}

export class FileCheckpointStore implements CheckpointStore {
  constructor(private readonly dir: string) {}

  private fileOf(sessionId: string): string {
    return join(this.dir, `${sessionId}.json`)
  }

  async load(sessionId: string): Promise<Checkpoint | null> {
    const raw = await readFile(this.fileOf(sessionId), 'utf8').catch(() => null)
    if (raw == null)
      return null
    return parseCheckpoint(raw)
  }

  async save(checkpoint: Checkpoint): Promise<void> {
    await atomicWriteFile(this.fileOf(checkpoint.sessionId), JSON.stringify(checkpoint, null, 2))
  }

  async clear(sessionId: string): Promise<void> {
    await unlink(this.fileOf(sessionId)).catch(() => {})
  }

  async list(): Promise<Checkpoint[]> {
    const entries = await readdir(this.dir).catch(() => [])
    const result: Checkpoint[] = []
    for (const entry of entries) {
      if (!entry.endsWith('.json'))
        continue
      const raw = await readFile(join(this.dir, entry), 'utf8').catch(() => null)
      const parsed = raw == null
        ? null
        : parseCheckpoint(raw)
      if (parsed)
        result.push(parsed)
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
}

/** 脏数据一律当没有断点:续跑基于半个 JSON 比不续跑更危险 */
function parseCheckpoint(raw: string): Checkpoint | null {
  try {
    const parsed = JSON.parse(raw) as Partial<Checkpoint>
    if (parsed.version !== 1 || !parsed.sessionId || !parsed.turnId || typeof parsed.messagesLength !== 'number')
      return null
    return parsed as Checkpoint
  }
  catch {
    return null
  }
}

export class MemoryCheckpointStore implements CheckpointStore {
  private items = new Map<string, Checkpoint>()

  async load(sessionId: string): Promise<Checkpoint | null> {
    return this.items.get(sessionId) ?? null
  }

  async save(checkpoint: Checkpoint): Promise<void> {
    this.items.set(checkpoint.sessionId, checkpoint)
  }

  async clear(sessionId: string): Promise<void> {
    this.items.delete(sessionId)
  }

  async list(): Promise<Checkpoint[]> {
    return [
      ...this.items.values(),
    ]
  }
}
