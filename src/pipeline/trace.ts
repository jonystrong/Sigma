// @env node
import type { Phase, StepStatus } from './types'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

interface TraceEvent {
  seq: number
  ts: string
  sessionId: string
  turnId: string
  phase: Phase
  stepId?: string
  kind: 'phase' | 'step' | 'tool' | 'gate' | 'handoff' | 'memory' | 'verify' | 'thinking' | 'interrupt'
  status?: StepStatus
  payload?: unknown
}

export type TraceInput = Omit<TraceEvent, 'seq' | 'ts' | 'sessionId'>

export interface TraceSink {
  record: (event: TraceInput) => Promise<void>
}

export const NULL_TRACE: TraceSink = {
  record: async () => {},
}

/**
 * append-only jsonl:带 seq、崩溃时最多丢最后一行。
 * 用串行队列写,保证 seq 连续;trace 失败只吞掉警告,绝不因为"记日志"打断回合。
 */
export class FileTraceSink implements TraceSink {
  private seq = 0
  private loaded = false
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly dir: string,
    private readonly sessionId: string,
    private readonly onError?: (message: string) => void,
  ) {}

  private fileOf(): string {
    return join(this.dir, `${this.sessionId}.jsonl`)
  }

  private async ensureSeq(): Promise<void> {
    if (this.loaded)
      return
    this.loaded = true
    const raw = await readFile(this.fileOf(), 'utf8').catch(() => null)
    if (raw == null)
      return
    const lines = raw.split('\n').filter(Boolean)
    const last = lines[lines.length - 1]
    if (!last)
      return
    try {
      const parsed = JSON.parse(last) as { seq?: number }
      this.seq = typeof parsed.seq === 'number'
        ? parsed.seq
        : lines.length
    }
    catch {
      this.seq = lines.length
    }
  }

  async record(event: TraceInput): Promise<void> {
    const write = async (): Promise<void> => {
      await this.ensureSeq()
      this.seq += 1
      const line: TraceEvent = {
        seq: this.seq,
        ts: new Date().toISOString(),
        sessionId: this.sessionId,
        ...event,
      }
      try {
        await mkdir(this.dir, { recursive: true })
        await appendFile(this.fileOf(), `${JSON.stringify(line)}\n`, 'utf8')
      }
      catch (err) {
        this.onError?.(err instanceof Error
          ? err.message
          : String(err))
      }
    }
    this.queue = this.queue.then(write).catch(() => {})
    return this.queue
  }
}
