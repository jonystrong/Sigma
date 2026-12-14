import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * 打包入口:electron-builder 默认在工作区 release/ 内解压 Electron 到 win-unpacked.tmp,
 * 其中自带的 default_app.asar 会被 IDE(VS Code / WorkBuddy)的文件索引独占句柄,
 * 打包时删除该文件触发 EBUSY: resource busy or locked。
 * 解决:输出到系统临时目录(IDE 不索引),打包成功后再把产物拷回 release/。
 */
const target = process.argv[2] ?? 'current'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const releaseDir = join(root, 'release')

const out = mkdtempSync(join(tmpdir(), 'sigma-pack-'))
function cleanup() {
  try {
    rmSync(out, { recursive: true, force: true })
  }
  catch {
    console.warn(`[pack] 临时目录未能清理,可手动删除: ${out}`)
  }
}

const args = [
  'exec',
  'electron-builder',
  '--publish',
  'never',
]
if (target === 'win') {
  args.push('--win', '--x64')
}
else if (target === 'mac') {
  args.push('--mac')
}
args.push(`-c.directories.output=${out}`)

console.log(`[pack] 临时输出目录: ${out}`)
const result = spawnSync('pnpm', args, {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

if (result.status !== 0) {
  console.error(`[pack] electron-builder 失败,退出码 ${result.status ?? 1}`)
  cleanup()
  process.exit(result.status ?? 1)
}

mkdirSync(releaseDir, { recursive: true })
const artifacts = readdirSync(out).filter(name => /\.(?:exe|blockmap|yml|yaml|dmg|zip|AppImage|deb|rpm)$/i.test(name))
for (const name of artifacts) {
  cpSync(join(out, name), join(releaseDir, name))
  console.log(`[pack] 已输出: ${join(releaseDir, name)}`)
}
cleanup()

if (!existsSync(releaseDir)) {
  console.error('[pack] 未生成 release 目录')
  process.exit(1)
}
console.log('[pack] 打包完成')
