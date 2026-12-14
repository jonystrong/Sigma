// @env node
import type { AuditEvent, AuditSink } from './types'
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * 审计落盘:`~/.sigma/audit/YYYY-MM.jsonl`,append-only。
 * 审计写失败不阻断执行(但会通过 onError 上报,不静默吞掉)。
 */
export class FileAuditSink implements AuditSink {
  constructor(
    private readonly root: string,
    private readonly onError?: (error: unknown) => void,
  ) {}

  async record(event: AuditEvent): Promise<void> {
    try {
      const dir = join(this.root, 'audit')
      await mkdir(dir, { recursive: true })
      const month = event.ts.slice(0, 7) || new Date().toISOString().slice(0, 7)
      await appendFile(join(dir, `${month}.jsonl`), `${JSON.stringify(event)}\n`, 'utf8')
    }
    catch (error) {
      this.onError?.(error)
    }
  }
}
