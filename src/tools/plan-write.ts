import { z } from 'zod'
import { defineTool } from './registry'

const STEP_STATUS = [
  'pending',
  'running',
  'waiting-user',
  'done',
  'failed',
  'suspended',
  'skipped',
] as const

const stepSchema = z.object({
  title: z.string().min(2).describe('步骤标题,一句话说清要做什么'),
  intent: z.string().optional().describe('这一步要达成什么'),
  doneWhen: z.array(z.string()).min(1).describe('可逐条核对的验收条件,至少一条'),
  inputs: z.array(z.string()).optional().describe('这一步依赖的路径/附件/URL'),
  risk: z.enum(['reversible', 'sensitive', 'irreversible']).optional(),
})

/**
 * 计划写入:模型把"我要怎么干"摊到步骤上,宿主据此做步骤时间线与断点续跑。
 * 只动计划,不碰文件,所以是 readonly + reversible,不需要权限弹窗。
 */
export const planWriteTool = defineTool({
  name: 'plan_write',
  description: [
    'Write or update the step plan of the CURRENT turn (host-side state, not ~/.sigma/todos.json).',
    'Use: when the request needs more than one step, or when a step finished/failed and you must record it.',
    'action=set replaces the whole plan (max 12 steps, each needs doneWhen).',
    'action=update patches ONE existing step by stepId: status / evidence / reused.',
    'Output: JSON {ok, plan} with phases, step statuses and evidence.',
  ].join(' '),
  schema: z.object({
    action: z.enum(['set', 'update']),
    steps: z.array(stepSchema).optional().describe('action=set 时必填'),
    stepId: z.string().optional().describe('action=update 时必填'),
    status: z.enum(STEP_STATUS).optional(),
    evidence: z.array(z.string()).optional().describe('工具调用 id / 文件行号 / 校验输出'),
    reused: z.string().optional().describe('复用的 skill / 工具 / CLI 名'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input, ctx) {
    if (!ctx.plan) {
      return {
        output: JSON.stringify({ error: 'plan_channel_missing', hint: '当前没有回合上下文,计划只能在一个运行中的回合里写' }),
        isError: true,
      }
    }
    try {
      if (input.action === 'set') {
        if (!input.steps || input.steps.length === 0) {
          return {
            output: JSON.stringify({ error: 'missing_steps' }),
            isError: true,
          }
        }
        const plan = ctx.plan.write(input.steps)
        return {
          output: JSON.stringify({ ok: true, plan }),
          meta: { steps: plan.steps.length },
        }
      }
      if (!input.stepId) {
        return {
          output: JSON.stringify({ error: 'missing_step_id' }),
          isError: true,
        }
      }
      const plan = ctx.plan.update(input.stepId, {
        ...(input.status
          ? { status: input.status }
          : {}),
        ...(input.evidence
          ? { evidence: input.evidence }
          : {}),
        ...(input.reused
          ? { reused: input.reused }
          : {}),
      })
      return {
        output: JSON.stringify({ ok: true, plan }),
        meta: { stepId: input.stepId },
      }
    }
    catch (err) {
      return {
        output: JSON.stringify({
          error: 'plan_write_failed',
          detail: err instanceof Error
            ? err.message
            : String(err),
        }),
        isError: true,
      }
    }
  },
})
