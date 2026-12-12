import type { Session } from '../session/types'
import type { CompactionConfig } from './types'

/**
 * 自动压缩入口:M4 完成真实实现(消息数 & token 两个阈值都满足才压,
 * 产物是一条 system 续接消息)。当前保留调用点语义,恒不压缩。
 */
export async function maybeAutoCompact(_session: Session, _config?: CompactionConfig): Promise<boolean> {
  return false
}
