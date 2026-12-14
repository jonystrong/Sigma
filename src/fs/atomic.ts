// @env node
import { copyFile, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import process from 'node:process'

const RENAME_ATTEMPTS = 5

/**
 * Windows 上目标文件被杀软/索引器短暂占用时 rename 会报 EPERM:
 * 退避重试,重试耗尽后回退为 copy+unlink,保住"临时文件再落盘"的崩溃安全语义。
 */
async function renameWithFallback(tmp: string, target: string, attempt = 0): Promise<void> {
  try {
    await rename(tmp, target)
  }
  catch (err) {
    const code = (err as { code?: string }).code
    const isBusy = code === 'EPERM' || code === 'EACCES'
    const exhausted = attempt >= RENAME_ATTEMPTS - 1
    if (!isBusy) {
      throw err
    }
    if (exhausted) {
      await copyFile(tmp, target)
      await unlink(tmp).catch(() => {})
      return
    }
    await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)))
    await renameWithFallback(tmp, target, attempt + 1)
  }
}

/** 原子写文本文件:tmp+rename(Windows 占用时退避重试/copy 兜底),自动建父目录 */
export async function atomicWriteFile(target: string, content: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await writeFile(tmp, content, 'utf8')
  try {
    await renameWithFallback(tmp, target)
  }
  catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
}
