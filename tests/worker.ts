/** Starts the built Worker with an empty local database. */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PASSWORD = 'correct horse battery'

/** A port nobody uses, so a Worker left over from another run cannot answer the tests. */
const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
const PORT = await freePort()

export type Reply = { status: number; body: any; headers: Headers }
export type Client = { call: (method: string, path: string, body?: unknown, headers?: Record<string, string>, raw?: string) => Promise<Reply>; signIn: (email: string) => Promise<Reply> }

export function startWorker(vars: string[] = []) {
  const BASE = `http://localhost:${PORT}`
  const state = mkdtempSync(join(tmpdir(), 'boards-test-'))
  let worker: ChildProcess | undefined
  let log = ''
  let configFile = ''

  async function ready() {
    // Without the website files: with them, wrangler dev does not pass a test cron run to our code
    const { assets: _, ...config } = JSON.parse(readFileSync('dist/boards/wrangler.json', 'utf8'))
    const configPath = `dist/boards/wrangler.test-${PORT}.json`
    configFile = configPath
    writeFileSync(configPath, JSON.stringify(config))
    execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'boards-db', '--local', '--persist-to', state], { stdio: 'pipe', env: { ...process.env, CI: '1' } })
    worker = spawn(
      'npx',
      ['wrangler', 'dev', '-c', configPath, '--port', String(PORT), '--persist-to', state,
        '--var', 'BETTER_AUTH_SECRET:test-secret-test-secret-test-secret', `BETTER_AUTH_URL:${BASE}`, 'ALLOWED_EMAIL_DOMAINS:acme.test', ...vars],
      { stdio: ['ignore', 'pipe', 'pipe'], detached: true },
    )
    worker.stdout!.on('data', (d) => (log += d))
    worker.stderr!.on('data', (d) => (log += d))
    for (let i = 0; i < 60 && worker.exitCode === null; i++) {
      if (await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false)) return
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error('The Worker did not start:\n' + log)
  }

  function stop() {
    if (worker?.pid && worker.exitCode === null) process.kill(-worker.pid)
    rmSync(configFile, { force: true })
    rmSync(state, { recursive: true, force: true })
  }

  class Client {
    cookie = ''
    async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, raw?: string): Promise<Reply> {
      const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: BASE, Cookie: this.cookie, ...headers },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
        signal: AbortSignal.timeout(10_000),
      }).catch((err) => {
        throw new Error(`${method} ${path}: ${err}\n${log.slice(-3000)}`)
      })
      const cookies = res.headers.getSetCookie()
      if (cookies.length) this.cookie = cookies.map((c) => c.split(';')[0]).join('; ')
      const text = await res.text()
      let parsed: unknown = text
      try {
        parsed = JSON.parse(text)
      } catch {} // an image, or the website page
      return { status: res.status, body: parsed, headers: res.headers }
    }
    signIn = (email: string) => this.call('POST', '/api/auth/sign-in/email', { email, password: PASSWORD })
  }

  return { BASE, PASSWORD, Client, state, ready, stop }
}
