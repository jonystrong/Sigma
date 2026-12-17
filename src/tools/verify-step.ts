import type { DoneWhenClaim } from '../pipeline/types'
import { z } from 'zod'
import { createSyntaxChecker, verifyStep } from '../pipeline/verify'
import { defineTool } from './registry'

const claimSchema = z.object({
  condition: z.string().min(2).describe('doneWhen 里的某一条,原样抄'),
  satisfied: z.boolean().describe('这一条到底满没满足,别猜'),
  evidence: z.string().optional().describe('证据:命令与退出码 / 文件行号 / 测试输出'),
})

/**
 * 步骤校验:语法 + doneWhen 两层。
 * 只读工具:它不改文件,只把结论写回计划,所以不需要权限弹窗。
 */
export const verifyStepTool = defineTool({
  name: 'verify_step',
  description: [
    'Verify ONE step of the current plan before marking it done: syntax layer (JSON/JS/shell are checked automatically) + doneWhen layer (you must answer each condition with evidence).',
    'Use: after editing files and running the project checks, before plan_write status=done. plan_write refuses status=done for a step that has never been verified.',
    'Output: JSON {ok, attempts, escalated, notes, syntax, doneWhen}. escalated=true means you already failed twice: stop retrying and hand it to the user.',
  ].join(' '),
  schema: z.object({
    stepId: z.string().optional().describe('默认当前步骤'),
    touched: z.array(z.string()).optional().describe('这一步动过的文件(相对 cwd 或绝对路径)'),
    claims: z.array(claimSchema).optional().describe('逐条回答 doneWhen'),
    notes: z.array(z.string()).optional().describe('额外的校验观察'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input, ctx) {
    if (!ctx.plan) {
      return {
        output: JSON.stringify({ error: 'plan_channel_missing', hint: '没有回合上下文,校验依附于计划' }),
        isError: true,
      }
    }
    const plan = ctx.plan.read()
    if (!plan) {
      return {
        output: JSON.stringify({ error: 'no_plan', hint: '先调用 plan_write 写步骤' }),
        isError: true,
      }
    }
    const stepId = input.stepId ?? plan.currentStepId ?? plan.steps[0]?.id
    const step = plan.steps.find(item => item.id === stepId)
    if (!step) {
      return {
        output: JSON.stringify({ error: 'unknown_step', stepId }),
        isError: true,
      }
    }
    const syntax = input.touched && input.touched.length > 0
      ? await createSyntaxChecker(() => ctx.cwd).check(input.touched)
      : []
    const verification = verifyStep({
      step,
      ...(input.touched
        ? { touched: input.touched }
        : {}),
      ...(input.claims
        ? { claims: input.claims as DoneWhenClaim[] }
        : {}),
      attempts: ctx.plan.attemptsOf?.(step.id) ?? 0,
      syntax,
    })
    const updated = ctx.plan.recordVerification?.(verification) ?? plan
    return {
      output: JSON.stringify({
        ok: verification.ok,
        attempts: verification.attempts,
        escalated: verification.escalated,
        notes: [
          ...verification.notes,
          ...(input.notes ?? []),
        ],
        syntax: verification.syntax,
        doneWhen: verification.doneWhen,
        step: updated.steps.find(item => item.id === step.id),
      }),
      meta: { stepId: step.id, ok: verification.ok, escalated: verification.escalated },
    }
  },
})
