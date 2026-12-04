// dsh-web-remote / lib/mobile-bridge.js
// 与 dsh-web-mobile 的融合层：不 fork 它的代码，而是检测 / 一键安装 / 复用它的压缩能力。
// 这样上游更新能直接吃到，开源者也只需要装两个包（我们负责把这一步自动化）。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function profileDir() {
  return process.env.DSH_PROFILE_DIR || path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
}

export function mobileState() {
  const dir = path.join(profileDir(), 'node_modules', 'dsh-web-mobile')
  let installed = false
  let version = ''
  try {
    installed = fs.existsSync(path.join(dir, 'package.json'))
    if (installed) version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || ''
  } catch {}
  let inBundles = false
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(profileDir(), 'package.json'), 'utf8'))
    const list = (pkg.dsh && pkg.dsh.profile && pkg.dsh.profile.bundles) || []
    inBundles = list.includes('dsh-web-mobile')
  } catch {}
  return { installed, version, inBundles, ready: installed && inBundles }
}

export function installMobile(cliPath) {
  const now = mobileState()
  if (now.ready) return { ok: true, already: true, version: now.version }
  if (now.installed && !now.inBundles) {
    return { ok: false, code: 'MOBILE_NOT_IN_BUNDLES', message: '已安装但未加入 bundles，请手动执行 dsh plugin add dsh-web-mobile' }
  }
  const cli = cliPath || path.join('D:', 'apps', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd')
  try {
    const out = execFileSync(cli, ['plugin', '--profile', 'desktop', 'add', 'dsh-web-mobile'], { shell: true,
      encoding: 'utf8', timeout: 180000, windowsHide: true,
    })
    return { ok: true, out: String(out).slice(-400) }
  } catch (error) {
    return { ok: false, code: 'MOBILE_INSTALL_FAILED', error: String((error && error.message) || error) }
  }
}

// 复用它的判断口径：桌面鼠标指针环境不启用移动 UI，避免把桌面端也改窄。
export function isTouchLike(userAgent) {
  const ua = String(userAgent || '')
  return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua)
}
