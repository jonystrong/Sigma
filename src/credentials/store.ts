// @env node
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { atomicWriteFile } from '../fs/atomic'

export interface SigmaCredentials {
  /** 网关/Bearer 令牌(SDK 的 authToken,Authorization: Bearer 头) */
  authToken?: string
  /** Anthropic API 密钥(x-api-key 头) */
  apiKey?: string
  /** 模型网关地址(如智谱:https://open.bigmodel.cn/api/anthropic) */
  baseURL?: string
}

export const CREDENTIALS_EXAMPLE = JSON.stringify(
  {
    authToken: '<你的令牌>',
    baseURL: 'https://open.bigmodel.cn/api/anthropic',
  },
  null,
  2,
)

function defaultCredentialsPath(): string {
  return join(homedir(), '.sigma', 'credentials.json')
}

/**
 * 凭证文件解析:authToken 与 apiKey 至少其一;都不存在视为未配置(返回 null)。
 * 损坏/字段非法时如实返回警告,不阻塞启动(回合时会以未认证失败呈现)。
 */
export async function loadCredentials(path = defaultCredentialsPath()): Promise<{
  credentials: SigmaCredentials | null
  warning?: string
}> {
  const raw = await readFile(path, 'utf8').catch(() => null)
  if (raw == null)
    return { credentials: null }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    return { credentials: null, warning: `credentials.json 不是合法 JSON,已忽略: ${path}` }
  }

  const candidate = (parsed ?? {}) as SigmaCredentials
  const hasAuthToken = typeof candidate.authToken === 'string' && candidate.authToken.length > 0
  const hasApiKey = typeof candidate.apiKey === 'string' && candidate.apiKey.length > 0
  if (!hasAuthToken && !hasApiKey)
    return { credentials: null, warning: `credentials.json 缺少 authToken/apiKey,已忽略: ${path}` }

  return {
    credentials: {
      ...(hasAuthToken
        ? { authToken: candidate.authToken }
        : {}),
      ...(hasApiKey
        ? { apiKey: candidate.apiKey }
        : {}),
      ...(typeof candidate.baseURL === 'string' && candidate.baseURL
        ? { baseURL: candidate.baseURL }
        : {}),
    },
  }
}

/** 原子写回(启动引导与 /login 使用) */
export async function saveCredentials(credentials: SigmaCredentials, path?: string): Promise<void> {
  const target = path ?? defaultCredentialsPath()
  await atomicWriteFile(target, JSON.stringify(credentials, null, 2))
}
