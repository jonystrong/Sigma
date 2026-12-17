import { z } from 'zod'
import { describeVerdict, verifyTurn } from '../pipeline/verify'
import { defineTool } from './registry'

const claimSchema = z.object({
  acceptance: z.string().min(2).describe('用户诉求里的一条,原样抄 brief.acceptance'),
  status: z.enum([
    'done',
    'missing',
    'deviation',
    'unverified',
  ]).describe('done=做到;missing=没做;deviation=做了但和诉求不一致;unverified=没法确认'),
  evidence: z.string().optional().describe('证据:测试输出 / 文件行号 / 命令退出码'),
})

/**
 * 回合收尾比对:把用户原始 message 里的 acceptance 逐条对回来。
 * 有缺项就必须升级给用户,不许模型自己打"已完成"。
 */
export const verifyTurnTool = defineTool({
  name: 'verify_turn',
  description: [
    'Compare the turn result against the user\'s ORIGINAL request, item by item, before you claim the task is finished.',
    'Use: as the last thing you do in a multi-step turn. Answer every acceptance item in plan.brief.acceptance; anything you leave out is reported as unverified.',
    'Output: JSON {done, missing, deviations, unverified, escalated, summary}. escalated=true means your final answer must state the gaps and ask the user instead of claiming completion.',
  ].join(' '),
  schema: z.object({
    claims: z.array(claimSchema).min(1),
    notes: z.array(z.string()).optional().describe('无法验证的风险,例如"没跑测试"'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input, ctx) {
    if (!ctx.plan) {
      return {
        output: JSON.stringify({ error: 'plan_channel_missing', hint: '没有回合上下文,无法比对诉求' }),
        isError: true,
      }
    }
    const plan = ctx.plan.read()
    if (!plan) {
      return {
        output: JSON.stringify({ error: 'no_plan', hint: '先调用 plan_write 写步骤,再比对' }),
        isError: true,
      }
    }
    const verdict = verifyTurn({
      brief: plan.brief,
      steps: plan.steps,
      claims: input.claims,
      ...(input.notes
        ? { notes: input.notes }
        : {}),
    })
    ctx.plan.recordVerdict?.(verdict)
    return {
      output: JSON.stringify({
        ...verdict,
        summary: describeVerdict(verdict),
        acceptance: plan.brief.acceptance,
      }),
      meta: { escalated: verdict.escalated },
    }
  },
})
