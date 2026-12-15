import type { PermissionMode } from '../permissions/types'
// @env node
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { atomicWriteFile } from '../fs/atomic'

/** 上游原生协议;非 anthropic 时由外部路由转成 Anthropic Messages */
export type UpstreamFormat = 'anthropic' | 'openai-chat' | 'openai-responses' | 'gemini'
/** 认证字段:AUTH_TOKEN 走 Bearer,API_KEY 走 x-api-key */
export type AuthField = 'AUTH_TOKEN' | 'API_KEY'

/** 模型入口档案:一个网关/供应商的完整配置 */
export interface ModelProfile {
  id: string
  /** 模型入口名称 */
  name: string
  /** 备注 */
  remark?: string
  /** 官网链接 */
  website?: string
  /** API Key(必填) */
  apiKey: string
  /** 请求地址 */
  baseURL: string
  /** 该入口可用的模型 id 列表 */
  models: string[]
  /** 模型映射:显示名 → 实际模型 id */
  aliases: Record<string, string>
  /** 默认兜底模型(回合失败时自动重试一次) */
  fallbackModel?: string
  /** 上游格式(高级选项),默认 anthropic */
  upstreamFormat?: UpstreamFormat
  /** 完整 URL(高级选项):baseURL 直接作为请求地址,不再拼接路径 */
  fullURL?: boolean
  /** 认证字段(高级选项),默认 AUTH_TOKEN */
  authField?: AuthField
}

/** 会话组的展示信息(按工作目录索引;组本身由会话的 cwd 决定) */
export interface GroupMeta {
  /** 自定义组名;空则用目录名 */
  name?: string
  /** 置顶(按置顶时间先后排在最前) */
  pinnedAt?: number
}

export interface SigmaConfig {
  /** 用户显式选择的模型;优先级高于 ANTHROPIC_MODEL 环境变量 */
  model?: string
  baseURL?: string
  permissionMode?: PermissionMode
  /** /model 无参数时展示的候选列表 */
  models?: string[]
  /** 工作目录(桌面端"添加工作目录"持久化) */
  cwd?: string
  /** 模型入口档案 */
  providers?: ModelProfile[]
  /** 当前启用的入口 id */
  activeProviderId?: string
  /** 当前入口的兜底模型 id */
  fallbackModel?: string
  /** 凭证文件位置(默认 ~/.sigma/credentials.json,可由用户在设置里改) */
  credentialsPath?: string
  /** 会话组自定义名/置顶,键是工作目录绝对路径 */
  groups?: Record<string, GroupMeta>
  /** 存在组目录会话(.sigma/<sessionId>/)的工作目录,查询/删除时一起扫 */
  sessionGroups?: string[]
}

export const DEFAULT_MODEL_CANDIDATES = [
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'glm-5.3-flash',
  'glm-4.6',
]

function defaultConfigPath(): string {
  return join(homedir(), '.sigma', 'config.json')
}

/** 配置损坏时按空处理并如实返回警告(偏好文件,不阻塞启动) */
export async function loadConfig(path = defaultConfigPath()): Promise<{ config: SigmaConfig, warning?: string }> {
  const raw = await readFile(path, 'utf8').catch(() => null)
  if (raw == null)
    return { config: {} }
  try {
    const parsed = JSON.parse(raw) as SigmaConfig
    return {
      config: typeof parsed === 'object' && parsed !== null
        ? parsed
        : {},
    }
  }
  catch {
    return { config: {}, warning: `config.json 损坏,已按空配置处理: ${path}` }
  }
}

/** 合并补丁并原子写回 */
export async function saveConfig(patch: SigmaConfig, path = defaultConfigPath()): Promise<void> {
  const { config } = await loadConfig(path)
  const merged = {
    ...config,
    ...patch,
  }
  await atomicWriteFile(path, JSON.stringify(merged, null, 2))
}
