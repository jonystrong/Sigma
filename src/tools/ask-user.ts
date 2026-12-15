import { z } from 'zod'
import { defineTool } from './registry'

const ASK_USER_TOOL = 'ask_user'

const optionSchema = z.object({
  id: z.string().min(1).describe('Stable short id, e.g. a / b / recommended'),
  label: z.string().min(1).describe('Short display label'),
  description: z.string().optional().describe('Trade-off or cost in one line'),
  recommended: z.boolean().optional().describe('Set true on the option you recommend; it will be shown first and highlighted'),
})

/**
 * ask_user:模型发现多种可行方案时必须调用,把决策交给用户。
 * 真正的执行在 core/loop 经 choicePrompter 完成;这里的 execute 只是无通道时的兜底。
 */
export const askUserTool = defineTool({
  name: ASK_USER_TOOL,
  description: [
    'Ask the user to choose when two or more viable approaches/options exist; never pick one silently.',
    'Provide 2-4 options, put the one you recommend first and set recommended:true, with a one-line description each.',
    'The UI always offers an "other" free-text input, so do not add an "other" option yourself.',
    'Wait for the user decision before continuing; output is JSON {status:"chosen", question, optionId, label, source}.',
  ].join(' '),
  schema: z.object({
    question: z.string().min(1).describe('The decision question shown above the options'),
    options: z.array(optionSchema).min(2).max(4).describe('2-4 candidate options'),
  }),
  requiredPermission: 'readonly',
  sensitivity: 'reversible',
  interactive: 'choice',
  async execute() {
    return {
      output: JSON.stringify({
        status: 'error',
        error: 'choice_channel_missing',
        instruction: '当前运行没有可用的用户选择通道,不要自行决定;直接向用户列出方案并等待回复。',
      }),
      isError: true,
    }
  },
})
