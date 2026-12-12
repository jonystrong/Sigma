import type { ChildProcess } from 'node:child_process'
// @env node
import { spawn } from 'node:child_process'
import process from 'node:process'

/**
 * 只杀 shell 本身时,孙进程(如 sleep)仍握着 stdio 管道,close 事件要等它们退出;
 * 必须整树终止:Windows 用 taskkill /T,POSIX 杀 detached 进程组。
 */
export function killTree(child: ChildProcess): void {
  if (child.pid == null)
    return
  if (process.platform === 'win32') {
    spawn(
      'taskkill',
      [
        '/pid',
        String(child.pid),
        '/T',
        '/F',
      ],
      {
        windowsHide: true,
        stdio: 'ignore',
      },
    )
  }
  else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    }
    catch {
      child.kill('SIGKILL')
    }
  }
}
