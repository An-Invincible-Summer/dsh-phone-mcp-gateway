import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { chmod, copyFile, mkdir, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'

/**
 * Userspace Tailscale sidecar (0.2.6).
 *
 * Runs the official static `tailscaled` inside the phone DSH proot with
 * `--tun=userspace-networking`, so it never takes Android's single VPN slot
 * (the user's proxy app keeps working). Inbound tailnet connections are
 * forwarded by tailscaled to the same port on localhost, which is exactly
 * where this gateway listens, and the gateway sees source 127.0.0.1 — already
 * inside the tightened allowedCidrs. No security setting is loosened.
 *
 * The auth key is read from the DSH credential store (DSH_TAILSCALE_AUTHKEY),
 * written to a mode-0600 temp file only for `tailscale up --auth-key=file:…`,
 * and deleted immediately after. It never appears in argv, logs or config.
 * Once the node has joined, persisted state in stateDir keeps it logged in
 * and the key is not needed again.
 */

export const TAILSCALE_CREDENTIAL_REF = 'DSH_TAILSCALE_AUTHKEY'
const FALLBACK_TARBALL = 'tailscale_1.98.9_arm64.tgz'
const PKGS_BASE = 'https://pkgs.tailscale.com/stable/'

function redact(text) {
  return String(text).replace(/tskey-[A-Za-z0-9-]+/g, 'tskey-***')
}

async function exists(p) {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

function run(cmd, args, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ code: -1, out, err: String(e?.message || e) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, out, err })
    })
  })
}

export class TailscaleSidecar {
  /**
   * @param {{ getConfig: () => any, getAuthKey: () => Promise<string|null>, logger?: any }} opts
   */
  constructor({ getConfig, getAuthKey, logger }) {
    this.getConfig = getConfig
    this.getAuthKey = getAuthKey
    this.logger = logger || console
    this.child = null
    this.stopping = false
    this.restartDelayMs = 5000
    this.restartTimer = null
    this.state = 'idle' // idle | downloading | starting | running | needs-auth | error | disabled
    this.detail = ''
    this.ips = []
    this.dnsName = ''
  }

  cfg() {
    return this.getConfig()?.tailscale || {}
  }

  paths() {
    const stateDir = this.cfg().stateDir || '/root/.dsh/tailscale'
    return {
      stateDir,
      binDir: path.join(stateDir, 'bin'),
      tailscale: path.join(stateDir, 'bin', 'tailscale'),
      tailscaled: path.join(stateDir, 'bin', 'tailscaled'),
      socket: path.join(stateDir, 'tailscaled.sock'),
      stateFile: path.join(stateDir, 'tailscaled.state'),
    }
  }

  status() {
    return {
      state: this.state,
      detail: this.detail,
      ips: [...this.ips],
      dnsName: this.dnsName,
      hostname: this.cfg().hostname || 'voka-phone',
    }
  }

  async ensureBinary() {
    const p = this.paths()
    if (await exists(p.tailscaled) && await exists(p.tailscale)) return true
    if (process.arch !== 'arm64') {
      this.state = 'error'
      this.detail = `架构 ${process.arch} 不是 arm64，跳过 userspace tailscaled`
      this.logger?.warn?.(`[phone-mcp-gateway] ${this.detail}`)
      return false
    }
    this.state = 'downloading'
    this.detail = '正在下载官方 tailscale arm64 静态包'
    await mkdir(p.binDir, { recursive: true, mode: 0o700 })

    let tarball = FALLBACK_TARBALL
    try {
      const res = await fetch(`${PKGS_BASE}?mode=json`, { signal: AbortSignal.timeout(20000) })
      if (res.ok) {
        const json = await res.json()
        const name = json?.Tarballs?.arm64
        if (typeof name === 'string' && /^tailscale_[0-9.]+_arm64\.tgz$/.test(name)) tarball = name
      }
    } catch {
      // fall back to the pinned tarball
    }

    const tgzPath = path.join(p.stateDir, tarball)
    const tmpDir = path.join(p.stateDir, 'extract-tmp')
    try {
      const res = await fetch(PKGS_BASE + tarball, { signal: AbortSignal.timeout(180000) })
      if (!res.ok || !res.body) throw new Error(`下载失败 HTTP ${res.status}`)
      await pipeline(Readable.fromWeb(res.body), createWriteStream(tgzPath, { mode: 0o600 }))
      await rm(tmpDir, { recursive: true, force: true })
      await mkdir(tmpDir, { recursive: true })
      const untar = await run('tar', ['-xzf', tgzPath, '-C', tmpDir], { timeoutMs: 120000 })
      if (untar.code !== 0) throw new Error(`解包失败: ${redact(untar.err).slice(0, 200)}`)
      // archive contains one top dir tailscale_<ver>_arm64/ with both binaries
      let srcDir = tmpDir
      for (const entry of await readdir(tmpDir)) {
        const candidate = path.join(tmpDir, entry)
        if (await exists(path.join(candidate, 'tailscaled'))) { srcDir = candidate; break }
      }
      for (const bin of ['tailscale', 'tailscaled']) {
        await copyFile(path.join(srcDir, bin), path.join(p.binDir, bin))
        await chmod(path.join(p.binDir, bin), 0o755)
      }
      const ver = await run(p.tailscaled, ['--version'], { timeoutMs: 15000 })
      if (ver.code !== 0) throw new Error('tailscaled 无法运行（proot 兼容性问题）')
      this.logger?.info?.(`[phone-mcp-gateway] tailscaled 就绪: ${redact(ver.out).split('\n')[0]}`)
      return true
    } catch (error) {
      this.state = 'error'
      this.detail = redact(error?.message || error)
      this.logger?.warn?.(`[phone-mcp-gateway] tailscale 下载/安装失败: ${this.detail}`)
      return false
    } finally {
      await unlink(tgzPath).catch(() => {})
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async cliStatus() {
    const p = this.paths()
    const res = await run(p.tailscale, ['--socket', p.socket, 'status', '--json'], { timeoutMs: 15000 })
    if (res.code !== 0) return null
    try {
      return JSON.parse(res.out)
    } catch {
      return null
    }
  }

  async bringUp() {
    const p = this.paths()
    const hostname = this.cfg().hostname || 'voka-phone'
    const status = await this.cliStatus()
    if (status?.BackendState === 'Running') {
      this.ips = status?.Self?.TailscaleIPs || []
      this.dnsName = (status?.Self?.DNSName || '').replace(/\.$/, '')
      this.state = 'running'
      this.detail = this.ips[0] || ''
      this.restartDelayMs = 5000
      this.logger?.info?.(`[phone-mcp-gateway] userspace tailscale 已在线 ${this.dnsName} ${this.ips.join(' ')}`)
      return true
    }
    const authKey = await this.getAuthKey().catch(() => null)
    const args = ['--socket', p.socket, 'up', `--hostname=${hostname}`, '--accept-dns=false', '--timeout=60s']
    let keyFile = null
    if (authKey) {
      keyFile = path.join(p.stateDir, '.authkey.tmp')
      await writeFile(keyFile, authKey, { mode: 0o600 })
      args.push(`--auth-key=file:${keyFile}`)
    }
    try {
      const res = await run(p.tailscale, args, { timeoutMs: 90000 })
      if (res.code !== 0) {
        this.state = authKey ? 'error' : 'needs-auth'
        this.detail = authKey
          ? redact(res.err || res.out).slice(0, 200)
          : `未配置 ${TAILSCALE_CREDENTIAL_REF}，且节点尚未入网`
        this.logger?.warn?.(`[phone-mcp-gateway] tailscale up 未成功: ${this.detail}`)
        return false
      }
    } finally {
      if (keyFile) await unlink(keyFile).catch(() => {})
    }
    // poll briefly for Running
    for (let i = 0; i < 10; i++) {
      const s = await this.cliStatus()
      if (s?.BackendState === 'Running') {
        this.ips = s?.Self?.TailscaleIPs || []
        this.dnsName = (s?.Self?.DNSName || '').replace(/\.$/, '')
        this.state = 'running'
        this.detail = this.ips[0] || ''
        this.restartDelayMs = 5000
        this.logger?.info?.(`[phone-mcp-gateway] userspace tailscale 已入网 ${this.dnsName} ${this.ips.join(' ')}`)
        return true
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
    this.state = 'error'
    this.detail = 'tailscale up 后未进入 Running'
    return false
  }

  async start() {
    if (this.cfg().enabled === false) {
      this.state = 'disabled'
      return
    }
    // Only auto-start when there is something to join with: a configured auth
    // key, or persisted node state from a previous join. Upgrading the plugin
    // alone must not download 34MB uninvited.
    const p = this.paths()
    const hasState = await exists(p.stateFile)
    const authKey = await this.getAuthKey().catch(() => null)
    if (!hasState && !authKey) {
      this.state = 'needs-auth'
      this.detail = `未配置 ${TAILSCALE_CREDENTIAL_REF}`
      return
    }
    await mkdir(p.stateDir, { recursive: true, mode: 0o700 })
    if (!(await this.ensureBinary())) return
    this.spawnDaemon()
  }

  spawnDaemon() {
    if (this.stopping || this.child) return
    const p = this.paths()
    this.state = 'starting'
    const child = spawn(p.tailscaled, [
      '--tun=userspace-networking',
      `--statedir=${p.stateDir}`,
      `--socket=${p.socket}`,
      '--port=0',
      '--no-logs-no-support',
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    this.child = child
    const onData = (d) => {
      const line = redact(d).trim().split('\n').pop()
      if (line) this.logger?.info?.(`[tailscaled] ${line.slice(0, 200)}`)
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', (e) => {
      this.logger?.warn?.(`[phone-mcp-gateway] tailscaled 启动失败: ${redact(e?.message || e)}`)
    })
    child.on('close', (code) => {
      this.child = null
      if (this.stopping) return
      this.state = 'error'
      this.detail = `tailscaled 退出 code=${code}，${Math.round(this.restartDelayMs / 1000)}s 后重启`
      this.logger?.warn?.(`[phone-mcp-gateway] ${this.detail}`)
      this.restartTimer = setTimeout(() => {
        this.restartDelayMs = Math.min(this.restartDelayMs * 2, 60000)
        void this.start()
      }, this.restartDelayMs)
    })
    // wait for socket, then join / reconcile
    void (async () => {
      for (let i = 0; i < 30 && !this.stopping; i++) {
        if (await exists(p.socket)) break
        await new Promise((r) => setTimeout(r, 500))
      }
      if (!this.stopping && this.child === child) await this.bringUp()
    })()
  }

  /** Called when the auth-key credential is written/rotated. */
  async retry() {
    if (this.stopping) return
    if (this.child) {
      await this.bringUp()
    } else {
      this.restartDelayMs = 5000
      await this.start()
    }
  }

  async stop() {
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    if (this.child) {
      const child = this.child
      this.child = null
      child.kill('SIGTERM')
      await new Promise((r) => setTimeout(r, 1000))
      try { child.kill('SIGKILL') } catch { /* already gone */ }
    }
    this.state = 'idle'
  }
}
