import type { PlanStep, TurnPlan } from '../pipeline/types'
import { z } from 'zod'
import { describeCapabilities, matchCapabilities, probeCapabilities } from '../pipeline/capability'
import { defineTool } from './registry'

/**
 * 该把证据记到哪一步:正在做的那步优先,没有就落到第一个还没做的。
 * 空计划(模型还没 plan_write)就返回 undefined,绝不凭空造步骤。
 */
function pickTargetStep(plan: TurnPlan | null | undefined): PlanStep | undefined {
  if (!plan)
    return undefined
  return plan.steps.find(step => step.id === plan.currentStepId)
    ?? plan.steps.find(step => step.status === 'running')
    ?? plan.steps.find(step => step.status === 'pending')
}

/**
 * 能力探测:动手之前先问"本地有没有能复用的"。
 * 只读目录与注册表,不执行任何东西。
 */
export const findCapabilityTool = defineTool({
  name: 'find_capability',
  description: [
    'Look for something you can REUSE before writing a new implementation: local skills (SKILL.md), registered tools, MCP servers.',
    'Use: right after you know what a step needs, before creating files or new code. Empty hits is a valid answer meaning "nothing to reuse", then you may build it yourself.',
    'Output: JSON {hits:[{kind,name,score,detail?}], summary}.',
  ].join(' '),
  schema: z.object({
    need: z.string().min(2).describe('你要做的事,一句话(如 "优化简历" / "读 PDF")'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  async execute(input, ctx) {
    const report = await probeCapabilities({
      cwd: ctx.cwd,
      toolNames: ctx.capabilities?.toolNames ?? [],
      ...(ctx.capabilities?.mcpNames
        ? { mcpNames: ctx.capabilities.mcpNames }
        : {}),
      ...(ctx.capabilities?.skillDirs
        ? { skillDirs: ctx.capabilities.skillDirs }
        : {}),
    })
    const hits = matchCapabilities(report, input.need)
    // 命中就把复用证据写进当前步骤:模型忘了记也不会丢"我用了什么"
    const plan = ctx.plan?.read()
    const target = pickTargetStep(plan)
    const top = hits[0]
    if (top && target && !target.reused) {
      ctx.plan?.update(target.id, {
        reused: `${top.kind}:${top.name}`,
        evidence: [
          `find_capability:${top.name}(${top.score})`,
        ],
      })
    }
    return {
      output: JSON.stringify({
        hits,
        summary: describeCapabilities(hits),
        scanned: {
          tools: report.tools.length,
          skills: report.skills.length,
          mcps: report.mcps.length,
        },
        ...(top && target && !target.reused
          ? { recordedOn: target.id }
          : {}),
      }),
      meta: { hits: hits.length },
    }
  },
})
