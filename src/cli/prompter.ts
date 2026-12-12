import type { Interface } from 'node:readline/promises'
import type { PermissionPrompter, PermissionRequest, PrompterDecision } from '../permissions/types'
// @env node
import process from 'node:process'

/** 终端 y/N 询问。M3 会加 /permissions 等命令面;这里保持最小实现 */
export class CliPrompter implements PermissionPrompter {
  private pending: ((decision: PrompterDecision) => void) | null = null

  constructor(private readonly rl: Interface) {}

  decide(req: PermissionRequest): Promise<PrompterDecision> {
    return new Promise((resolve) => {
      this.pending = resolve
      const summary = req.inputSummary.length > 160
        ? `${req.inputSummary.slice(0, 160)}…`
        : req.inputSummary
      process.stdout.write(`\n[权限] ${req.tool} 需要 ${req.required}(当前模式 ${req.active})\n  输入: ${summary}\n允许执行? [y/N] `)

      this.rl.question('')
        .then((answer) => {
          this.pending = null
          const yes = answer.trim().toLowerCase()
          resolve(yes === 'y' || yes === 'yes'
            ? { decision: 'allow' }
            : { decision: 'deny', reason: '用户拒绝' })
        })
        .catch(() => {
          this.pending = null
          resolve({ decision: 'deny', reason: '输入流已关闭' })
        })
    })
  }

  /** Ctrl-C 中断当前轮时把挂起的询问按拒绝处理,避免 REPL 卡死 */
  cancelPending(): void {
    const resolve = this.pending
    if (resolve) {
      this.pending = null
      resolve({ decision: 'deny', reason: '用户中断' })
    }
  }
}
