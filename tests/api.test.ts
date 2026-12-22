/** Runs the built Worker with an empty local database. Use `pnpm test`, which builds first. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { after, before, test } from 'node:test'
import { startWorker, type Client as ApiClient, type Reply } from './worker.ts'

const worker = startWorker()
const { BASE, Client, PASSWORD, state } = worker
before(worker.ready)
after(worker.stop)

const owner = new Client()
const ana = new Client()
const ben = new Client()
const visitor = new Client()
let anaId = ''
let benId = ''
let boardId = ''

const rect = (id: string, version = 1, extra = {}) => ({ id, type: 'rectangle', version, versionNonce: version, x: 0, y: 0, width: 10, height: 10, ...extra })
const scene = (elements: unknown[], extra = {}) => ({ type: 'excalidraw', version: 2, source: 'test', elements, appState: {}, files: {}, ...extra })

async function join_(client: ApiClient, email: string, name: string) {
  const { body } = await owner.call('POST', '/api/org/invites', { email })
  const token = body.link.split('/invite/')[1]
  assert.equal((await visitor.call('GET', `/api/join/invites/${token}`)).body.orgName, 'Acme')
  assert.equal((await client.call('POST', `/api/join/invites/${token}`, { name, password: PASSWORD })).status, 201)
  assert.equal((await visitor.call('POST', `/api/join/invites/${token}`, { name: 'Thief', password: PASSWORD })).status, 404)
  assert.equal((await client.signIn(email)).status, 200)
}

test('the first person creates the organization, and only once', async () => {
  assert.equal((await visitor.call('GET', '/api/join/status')).body.needsSetup, true)
  const input = { orgName: 'Acme', name: 'Olive', email: 'Olive@acme.test', password: PASSWORD }
  assert.equal((await visitor.call('POST', '/api/join/setup', { ...input, password: 'short' })).status, 400)
  assert.equal((await visitor.call('POST', '/api/join/setup', { ...input, email: 'x@other.test' })).status, 400)
  const both = await Promise.all([visitor.call('POST', '/api/join/setup', input), visitor.call('POST', '/api/join/setup', { ...input, email: 'two@acme.test' })])
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409])
  const email = both[0].status === 201 ? 'olive@acme.test' : 'two@acme.test'
  assert.equal((await owner.signIn(email)).status, 200)
  assert.equal((await owner.call('GET', '/api/org')).body.me.role, 'owner')
})

test('nobody can sign up without an invite', async () => {
  const res = await visitor.call('POST', '/api/auth/sign-up/email', { email: 'x@acme.test', password: PASSWORD, name: 'X' })
  assert.ok(res.status >= 400)
  assert.equal((await visitor.call('GET', '/api/org')).status, 401)
})

test('the sign-in page knows who is signed in, and an active session is renewed in the browser too', async () => {
  const signedIn = async (who: ApiClient) => (await who.call('GET', '/api/join/status')).body.signedIn
  assert.equal(await signedIn(visitor), false)
  assert.equal(await signedIn(owner), true)
  for (const path of ['/api/drawings', '/api/org', '/api/join/status']) {
    assert.equal((await owner.call('GET', path)).headers.get('Set-Cookie'), null)
    const inFiveDays = new Date(Date.now() + 5 * 86_400_000).toISOString()
    execFileSync('npx', ['wrangler', 'd1', 'execute', 'boards-db', '--local', '--persist-to', state, '--command', `UPDATE session SET expiresAt = '${inFiveDays}'`])
    const renewed = (await owner.call('GET', path)).headers.get('Set-Cookie') ?? ''
    assert.ok(Number(renewed.match(/Max-Age=(\d+)/)?.[1]) > 6.9 * 86_400, `${path}: ${renewed}`)
  }
  assert.equal(await signedIn(owner), true)
})

test('people join with a link that works once', async () => {
  assert.equal((await owner.call('POST', '/api/org/invites', { email: 'x@other.test' })).status, 400)
  await join_(ana, 'ana@acme.test', 'Ana')
  await join_(ben, 'ben@acme.test', 'Ben')
  const { members } = (await owner.call('GET', '/api/org')).body
  anaId = members.find((m: any) => m.name === 'Ana').id
  benId = members.find((m: any) => m.name === 'Ben').id
  assert.equal((await ana.call('POST', '/api/org/invites', { email: 'y@acme.test' })).status, 403)
  assert.equal((await ana.call('DELETE', `/api/org/members/${benId}`)).status, 403)
  assert.equal((await ana.call('PATCH', `/api/org/members/${anaId}`, { role: 'admin' })).status, 403)
})

test('a replaced invite link stops working', async () => {
  const first = (await owner.call('POST', '/api/org/invites', { email: 'cat@acme.test' })).body.link
  const second = (await owner.call('POST', '/api/org/invites', { email: 'cat@acme.test' })).body.link
  assert.equal((await visitor.call('GET', `/api/join/invites/${first.split('/invite/')[1]}`)).status, 404)
  assert.equal((await visitor.call('GET', `/api/join/invites/${second.split('/invite/')[1]}`)).status, 200)
})

test('a new board is private', async () => {
  boardId = (await owner.call('POST', '/api/drawings', { title: 'Plan', elements: [rect('a'), rect('b')] })).body.id
  for (const who of [ana, visitor]) {
    for (const path of ['', '/content', '/state', '/access', '/versions', '/comments']) {
      const { status } = await who.call('GET', `/api/drawings/${boardId}${path}`)
      assert.equal(status, who === visitor ? 401 : 404, path)
    }
  }
  assert.equal((await ana.call('GET', '/api/drawings')).body.drawings.length, 0)
  const viaApi = (await owner.call('POST', '/api/v1/diagram', { title: 'API', elements: [] })).body
  assert.equal(viaApi.public, false)
  assert.equal(viaApi.shareUrl, undefined)
  assert.equal((await visitor.call('GET', `/api/drawings/${viaApi.drawingId}`)).status, 401)
  await owner.call('DELETE', `/api/drawings/${viaApi.drawingId}`)
})

test('each role can do its own part and no more', async () => {
  const can = async (who: ApiClient) => {
    const base = `/api/drawings/${boardId}`
    const rev = (await who.call('GET', `${base}/state`)).body?.rev
    return {
      view: (await who.call('GET', `${base}/content`)).status === 200,
      comment: (await who.call('POST', `${base}/comments`, { body: 'hi', x: 1, y: 1 })).status === 201,
      edit: (await who.call('PUT', `${base}/content?baseRev=${rev}`, scene([rect('a'), rect('b')]))).status === 200,
      rename: (await who.call('PATCH', base, { title: 'Plan' })).status === 200,
      history: (await who.call('GET', `${base}/versions`)).status === 200,
      share: (await who.call('PATCH', `${base}/access`, { isPublic: true })).status === 200,
      remove: (await who.call('DELETE', base)).status === 200,
    }
  }
  const none = { view: false, comment: false, edit: false, rename: false, history: false, share: false, remove: false }
  const roles = { viewer: { ...none, view: true }, commenter: { ...none, view: true, comment: true }, editor: { ...none, view: true, comment: true, edit: true, rename: true, history: true } }
  for (const [role, expected] of Object.entries(roles)) {
    assert.equal((await owner.call('PUT', `/api/drawings/${boardId}/access/${anaId}`, { role })).status, 200)
    assert.deepEqual(await can(ana), expected, `${role} by name`)
    assert.deepEqual(await can(ben), none)
  }
  await owner.call('PUT', `/api/drawings/${boardId}/access/${anaId}`, { role: null })
  assert.deepEqual(await can(ana), none, 'removed')

  for (const [role, expected] of Object.entries(roles)) {
    await owner.call('PATCH', `/api/drawings/${boardId}/access`, { orgRole: role })
    assert.deepEqual(await can(ben), expected, `${role} for the team`)
    assert.deepEqual(await can(visitor), none)
  }
  assert.equal((await ben.call('GET', '/api/drawings')).body.drawings[0].id, boardId)
  await owner.call('PATCH', `/api/drawings/${boardId}/access`, { orgRole: null })

  await owner.call('PATCH', `/api/drawings/${boardId}/access`, { isPublic: true })
  assert.deepEqual(await can(visitor), { ...none, view: true }, 'public')
})

test('a board is shared by email, also with somebody who still has to join', async () => {
  const { id } = (await owner.call('POST', '/api/drawings', {})).body
  const other = (await owner.call('POST', '/api/drawings', {})).body.id
  const share = (who: ApiClient, body: object, board = id) => who.call('POST', `/api/drawings/${board}/access`, body)
  const access = async () => (await owner.call('GET', `/api/drawings/${id}/access`)).body

  // A teammate gets it at once
  assert.deepEqual((await share(owner, { email: ' ANA@acme.test ', role: 'commenter' })).body, { added: true })
  assert.equal((await ana.call('GET', `/api/drawings/${id}`)).body.role, 'commenter')
  assert.equal((await share(ana, { email: 'ben@acme.test', role: 'editor' })).status, 404, 'only the owner shares')

  // Refused: bad input, an outside email, and new people when you are not an admin
  assert.equal((await share(owner, { email: 'nope', role: 'editor' })).status, 400)
  assert.equal((await share(owner, { email: 'cleo@acme.test', role: 'owner' })).status, 400)
  assert.match((await share(owner, { email: 'cleo@other.test', role: 'editor' })).body.error, /Anyone with the link/)
  const anaBoard = (await ana.call('POST', '/api/drawings', {})).body.id
  assert.equal((await share(ana, { email: 'cleo@acme.test', role: 'editor' }, anaBoard)).status, 403)
  await ana.call('DELETE', `/api/drawings/${anaBoard}`)

  // A new person gets a link, and the first link keeps working when more is shared
  const { link } = (await share(owner, { email: 'cleo@acme.test', role: 'viewer' })).body
  assert.equal((await share(owner, { email: 'cleo@acme.test', role: 'editor' })).body.link, null)
  assert.equal((await share(owner, { email: 'cleo@acme.test', role: 'viewer' }, other)).body.link, null)
  assert.deepEqual((await access()).invited.map((i: any) => [i.email, i.role]), [['cleo@acme.test', 'editor']])
  await share(owner, { email: 'cleo@acme.test', role: null }, other)
  const fresh = (await share(owner, { email: 'cleo@acme.test', role: 'editor', newLink: true })).body.link
  const cleo = new Client()
  const accept = (url: string) => cleo.call('POST', `/api/join/invites/${url.split('/invite/')[1]}`, { name: 'Cleo', password: PASSWORD })
  assert.equal((await accept(link)).status, 404)
  assert.equal((await accept(fresh)).body.boardId, id)
  await new Promise((r) => setTimeout(r, 10_500)) // sign-in allows 3 tries per 10 seconds
  await cleo.signIn('cleo@acme.test')
  assert.equal((await cleo.call('GET', `/api/drawings/${id}`)).body.role, 'editor')
  assert.equal((await cleo.call('GET', `/api/drawings/${other}`)).status, 404)
  assert.deepEqual((await access()).invited, [])
  await owner.call('DELETE', `/api/org/members/${(await access()).people.find((p: any) => p.name === 'Cleo').id}`)
  for (const board of [id, other]) await owner.call('DELETE', `/api/drawings/${board}`)
})

test('the public link shows no deleted content and stops when it is turned off', async () => {
  const { shareId } = (await owner.call('PATCH', `/api/drawings/${boardId}/access`, { isPublic: true })).body
  const { rev } = (await owner.call('GET', `/api/drawings/${boardId}/state`)).body
  await owner.call('PUT', `/api/drawings/${boardId}/content?baseRev=${rev}`, scene([rect('a'), rect('b'), rect('secret', 2, { isDeleted: true })]))
  const ids = (r: Reply) => r.body.elements.map((e: any) => e.id)
  assert.deepEqual(ids(await visitor.call('GET', `/api/drawings/${boardId}/content`)), ['a', 'b'])
  assert.deepEqual(ids(await visitor.call('GET', `/api/shares/${shareId}`)), ['a', 'b'])
  assert.ok(!JSON.stringify((await visitor.call('GET', `/api/drawings/${boardId}`)).body).includes('userId'))
  await owner.call('PATCH', `/api/drawings/${boardId}/access`, { isPublic: false })
  assert.equal((await visitor.call('GET', `/api/drawings/${boardId}/content`)).status, 401)
  assert.equal((await visitor.call('GET', `/api/shares/${shareId}`)).status, 404)
  assert.equal((await visitor.call('GET', `/api/shares/${shareId}/png`)).status, 404)
})

test('two people saving at once: the second one gets the newer content', async () => {
  const path = `/api/drawings/${boardId}`
  const { rev } = (await owner.call('GET', `${path}/state`)).body
  const saves = await Promise.all([1, 2].map((n) => owner.call('PUT', `${path}/content?baseRev=${rev}`, scene([rect('a'), rect('b'), rect(`n${n}`)]))))
  assert.deepEqual(saves.map((s) => s.status).sort(), [200, 409])
  const conflict = saves.find((s) => s.status === 409)!
  assert.equal(conflict.headers.get('X-Board-Rev'), String(rev + 1))
  assert.equal(conflict.body.elements.length, 3)
})

test('a deleted board can be brought back from history, with its images', async () => {
  const path = `/api/drawings/${boardId}`
  const image = { id: 'img', mimeType: 'image/png', dataURL: 'data:image/png;base64,' + 'A'.repeat(50_000), created: 1 }
  const elements = [...Array.from({ length: 20 }, (_, i) => rect(`r${i}`, 5)), rect('pic', 5, { type: 'image', fileId: 'img' })]
  const save = async (body: unknown) => {
    const { rev } = (await owner.call('GET', `${path}/state`)).body
    assert.equal((await owner.call('PUT', `${path}/content?baseRev=${rev}`, body)).status, 200)
  }
  await save(scene(elements, { files: { img: image } }))
  await save(scene(elements.map((e) => ({ ...e, isDeleted: true, version: 6 }))))
  const { versions } = (await owner.call('GET', `${path}/versions`)).body
  assert.deepEqual([versions[0].elementCount, versions[0].isCurrent, versions[1].elementCount], [0, true, 21])

  const old = (await owner.call('GET', `${path}/versions/${versions[1].rev}`)).body
  assert.equal(old.elements.find((e: any) => e.id === 'pic').fileId, 'img')
  assert.equal((await owner.call('POST', `${path}/versions/${versions[1].rev}/restore`)).status, 200)
  const now = (await owner.call('GET', `${path}/content`)).body
  assert.equal(now.elements.filter((e: any) => !e.isDeleted).length, 21)
  assert.ok(now.elements.find((e: any) => e.id === 'r0').version > 6, 'open tabs must accept the restored element')
  assert.equal((await owner.call('GET', `${path}/files/img`)).body, image.dataURL)
})

test('images are stored apart, once, and follow the access of the board', async () => {
  const { id } = (await owner.call('POST', '/api/drawings', {})).body
  const path = `/api/drawings/${id}`
  const pic = rect('pic', 1, { type: 'image', fileId: 'f1' })
  const early = await owner.call('PUT', `${path}/content?baseRev=0`, scene([pic]))
  assert.deepEqual(early.body.missingImages, ['f1'])
  assert.equal((await owner.call('GET', `${path}/files/f1`)).status, 404)

  const url = 'data:image/png;base64,AAAA'
  const put = (who: ApiClient, body: string) => who.call('PUT', `${path}/files/f1`, undefined, { 'Content-Type': 'text/plain' }, body)
  assert.equal((await put(owner, 'no image')).status, 400)
  assert.equal((await put(owner, 'data:' + 'A'.repeat(2_000_000))).status, 413)
  assert.equal((await put(new Client(), url)).status, 401)
  assert.equal((await put(owner, url)).status, 200)
  const saved = await owner.call('PUT', `${path}/content?baseRev=1`, scene([{ ...pic, version: 2 }]))
  assert.equal(saved.body.missingImages, undefined)
  assert.ok(saved.body.size > early.body.size)

  const stranger = new Client()
  assert.equal((await stranger.call('GET', `${path}/files/f1`)).status, 401)
  const { shareId } = (await owner.call('PATCH', `${path}/access`, { isPublic: true })).body
  assert.equal((await stranger.call('GET', `/api/shares/${shareId}/files/f1`)).body, url)
  await owner.call('PATCH', `${path}/access`, { isPublic: false })
  assert.equal((await stranger.call('GET', `/api/shares/${shareId}/files/f1`)).status, 404)
  await owner.call('DELETE', path)
})

test('the size is known, and a deleted image frees its space', async () => {
  const { id } = (await owner.call('POST', '/api/drawings', {})).body
  const path = `/api/drawings/${id}`
  const size = async () => {
    const listed = (await owner.call('GET', '/api/drawings')).body.drawings.find((d: any) => d.id === id).size
    assert.equal((await owner.call('GET', `${path}/state`)).body.size, listed)
    return listed
  }
  const files = { img: { id: 'img', dataURL: 'data:' + 'A'.repeat(900_000) } }
  const saved = await owner.call('PUT', `${path}/content?baseRev=0`, scene([rect('pic', 1, { fileId: 'img' })], { files }))
  assert.equal(saved.body.size, await size())
  assert.ok(saved.body.size > 900_000 && saved.body.size < 901_000)
  const tooBig = await owner.call('PUT', `${path}/content?baseRev=1`, scene([rect('pic', 1, { fileId: 'img2' })], { files: { img2: { dataURL: 'data:' + 'A'.repeat(1_995_000) } } }))
  assert.equal(tooBig.status, 413)
  await owner.call('PUT', `${path}/content`, scene([rect('small')], { files }))
  assert.ok((await size()) < 1000)
  await owner.call('DELETE', path)
})

test('a named version is the current board, and one revision is stored once', async () => {
  const path = `/api/drawings/${boardId}/versions`
  const { rev } = (await owner.call('GET', `/api/drawings/${boardId}/state`)).body
  const before = (await owner.call('GET', path)).body.versions.length
  assert.equal((await owner.call('POST', path, { name: 'Final' })).body.rev, rev)
  assert.equal((await owner.call('POST', path, { name: 'Final 2' })).body.rev, rev)
  const { versions } = (await owner.call('GET', path)).body
  assert.equal(versions.length, before)
  assert.equal(versions[0].name, 'Final 2')
})

test('every one of 130 random saves can be opened exactly as it was', async () => {
  const { id } = (await owner.call('POST', '/api/drawings', { elements: [{ type: 'rectangle', x: 1 }] })).body
  const path = `/api/drawings/${id}`
  let seed = 7
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  let elements: any[] = (await owner.call('GET', `${path}/content`)).body.elements
  const saved = [elements]
  for (let rev = 0; rev < 130; rev++) {
    elements = elements.map((el) => (random(4) ? el : { ...el, x: random(999), version: (el.version ?? 0) + 1, versionNonce: random(1e9) }))
    if (random(3)) elements = [...elements, rect(`n${rev}`, 1, { text: 'é✓' })]
    if (!random(5)) elements = elements.map((el) => (random(3) ? el : { ...el, isDeleted: true, version: (el.version ?? 0) + 1 }))
    if (!random(6)) elements = [...elements.slice(3), ...elements.slice(0, 3)]
    if (!random(8)) elements = elements.filter((el) => !el.isDeleted)
    const appState = { viewBackgroundColor: `#${random(9)}` }
    assert.equal((await owner.call('PUT', `${path}/content?baseRev=${rev}`, scene(elements, { appState }))).status, 200)
    saved.push(Object.assign(elements.filter((el) => !el.isDeleted), { appState }))
  }
  for (const [rev, expected] of saved.entries()) {
    const { status, body } = await owner.call('GET', `${path}/versions/${rev}`)
    assert.equal(status, 200, `revision ${rev}`)
    assert.deepEqual(body.elements, [...expected], `revision ${rev}`)
    if (rev) assert.equal(body.appState.viewBackgroundColor, (expected as any).appState.viewBackgroundColor)
  }
  const { versions, hasMore } = (await owner.call('GET', `${path}/versions`)).body
  assert.deepEqual(versions.map((v: any) => v.rev), saved.map((_, i) => 130 - i))
  assert.equal(hasMore, false)
  assert.equal((await owner.call('GET', `${path}/versions?before=10`)).body.versions[0].rev, 9)
  assert.equal((await owner.call('GET', `${path}/versions/131`)).status, 404)
  await owner.call('DELETE', path)
})

test('a script that overwrites the board leaves the old content in history', async () => {
  const path = `/api/drawings/${boardId}`
  assert.equal((await owner.call('PUT', `${path}/content`, scene([rect('script')]))).status, 200)
  const { elements } = (await owner.call('GET', `${path}/content`)).body
  assert.deepEqual(elements.filter((e: any) => !e.isDeleted).map((e: any) => e.id), ['script'])
  assert.ok((await owner.call('GET', `${path}/versions`)).body.versions.some((v: any) => v.elementCount === 21))
})

test('comments: replies, resolve, and only your own can be deleted', async () => {
  const path = `/api/drawings/${boardId}/comments`
  await owner.call('PATCH', `/api/drawings/${boardId}/access`, { orgRole: 'commenter' })
  const { id } = (await ana.call('POST', path, { body: 'Why?', x: 5, y: 5, elementId: 'script', dx: 1, dy: 1 })).body
  assert.equal((await ben.call('POST', path, { body: 'Because', parentId: id })).status, 201)
  assert.equal((await ben.call('DELETE', `${path}/${id}`)).status, 403)
  assert.equal((await ben.call('PATCH', `${path}/${id}`, { resolved: true })).status, 200)
  assert.equal((await ana.call('DELETE', `${path}/${id}`)).status, 200)
  const left = (await ana.call('GET', path)).body.comments
  assert.ok(!left.some((c: any) => c.id === id || c.parentId === id))
})

const mcp = (token: string, method: string, params: unknown = {}) =>
  new Client().call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' })

test('MCP tools follow the same access rules', async () => {
  const token = (await ben.call('POST', '/api/api-tokens', { name: 'mcp' })).body.token
  const tool = async (name: string, args: unknown) =>
    JSON.parse((await mcp(token, 'tools/call', { name, arguments: args })).body.result.content[0].text)
  assert.equal((await tool('get_drawing', { drawingId: boardId })).drawing.role, 'commenter')
  assert.ok((await tool('update_drawing', { drawingId: boardId, elements: [] })).error)
  assert.ok((await tool('share_drawing', { drawingId: boardId })).error)
  assert.equal((await tool('create_diagram', { title: 'x' })).public, false)
  assert.ok((await tool('create_diagram', { title: 'x', public: true })).shareUrl)
})

/** Goes through sign-in the way an AI app does. */
async function connect(who: ApiClient, redirectUri = 'http://localhost:41234/callback', registered = redirectUri) {
  const { body: app } = await visitor.call('POST', '/oauth/register', { client_name: 'Test app', redirect_uris: [registered] })
  const verifier = 'v'.repeat(50)
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const request: Record<string, string> = { response_type: 'code', client_id: app.client_id, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state: 's&1', resource: `${BASE}/mcp` }
  const answer = (allow: boolean, change = {}) => who.call('POST', '/api/connections/request', { allow, request: { ...request, ...change } })
  const token = async (form: Record<string, string>) => {
    const res = await fetch(`${BASE}/oauth/token`, { method: 'POST', body: new URLSearchParams({ client_id: app.client_id, ...form }) })
    return { status: res.status, body: (await res.json()) as any }
  }
  const redeem = (code: string, change = {}) => token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, ...change })
  const refresh = (refresh_token: string) => token({ grant_type: 'refresh_token', refresh_token })
  const allow = async () => new URL((await answer(true)).body.redirect).searchParams.get('code')!
  return { app, request, answer, redeem, refresh, allow }
}

test('an AI app finds the sign-in by itself and connects after Allow', async () => {
  const refused = await visitor.call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  assert.equal(refused.status, 401)
  const metadata = refused.headers.get('WWW-Authenticate')!.match(/resource_metadata="([^"]+)"/)![1]
  const resource = (await visitor.call('GET', new URL(metadata).pathname)).body
  assert.equal(resource.resource, `${BASE}/mcp`)
  const server = (await visitor.call('GET', '/.well-known/oauth-authorization-server')).body
  assert.equal(server.issuer, resource.authorization_servers[0])

  const app = await connect(ben, 'http://localhost:41234/callback', 'http://localhost/callback')
  const asked = await ben.call('GET', `/api/connections/request?${new URLSearchParams(app.request)}`)
  assert.deepEqual(asked.body, { appName: 'Test app', host: null, email: 'ben@acme.test' })
  assert.equal((await visitor.call('POST', '/api/connections/request', { allow: true, request: app.request })).status, 401)

  const back = new URL((await app.answer(true)).body.redirect)
  assert.equal(back.origin, 'http://localhost:41234')
  assert.equal(back.searchParams.get('state'), 's&1')
  assert.equal(back.searchParams.get('iss'), server.issuer)
  const first = await app.redeem(back.searchParams.get('code')!)
  assert.equal(first.status, 200)
  const tools = (await mcp(first.body.access_token, 'tools/list')).body.result.tools
  assert.ok(tools.some((t: any) => t.name === 'list_drawings' && t.annotations.readOnlyHint))

  const get = await visitor.call('GET', '/mcp', undefined, { Authorization: `Bearer ${first.body.access_token}` })
  assert.equal(get.status, 405)

  // The token opens boards through /mcp only
  for (const path of ['/api/drawings', '/api/org', '/api/api-tokens', '/api/connections']) {
    assert.equal((await visitor.call('GET', path, undefined, { Authorization: `Bearer ${first.body.access_token}` })).status, 401, path)
  }

  // Refreshing twice with one token works (two windows), and the old access token ends
  const [one, two] = [await app.refresh(first.body.refresh_token), await app.refresh(first.body.refresh_token)]
  assert.deepEqual([one.status, two.status], [200, 200])
  assert.equal((await mcp(first.body.access_token, 'tools/list')).status, 401)
  assert.equal((await mcp(two.body.access_token, 'tools/list')).status, 200)

  // Ben sees one connection and only Ben can end it
  const { connections } = (await ben.call('GET', '/api/connections')).body
  assert.equal(connections.length, 1)
  assert.ok(connections[0].lastUsedAt)
  assert.equal((await owner.call('GET', '/api/connections')).body.connections.length, 0)
  await owner.call('DELETE', `/api/connections/${connections[0].id}`)
  assert.equal((await mcp(two.body.access_token, 'tools/list')).status, 200)
  await ben.call('DELETE', `/api/connections/${connections[0].id}`)
  assert.equal((await mcp(two.body.access_token, 'tools/list')).status, 401)
  assert.equal((await app.refresh(two.body.refresh_token)).body.error, 'invalid_grant')
})

test('a connection cannot be stolen or sent to another address', async () => {
  const app = await connect(ben)
  const denied = new URL((await app.answer(false)).body.redirect)
  assert.equal(denied.searchParams.get('error'), 'access_denied')
  assert.equal(denied.searchParams.get('code'), null)

  for (const change of [
    { redirect_uri: 'https://evil.test/callback' },
    { redirect_uri: 'http://localhost:41234/other' },
    { client_id: 'unknown' },
    { client_id: 'https://evil.test/client.json' },
    { client_id: 'app.nonsense' },
    { code_challenge: '' },
    { code_challenge_method: 'plain' },
    { resource: 'https://evil.test/mcp' },
  ]) assert.equal((await app.answer(true, change)).status, 400, JSON.stringify(change))
  for (const uri of ['javascript:alert(1)', 'javascript://x/%0aalert(1)', 'data:text/html,x', 'http://evil.test/cb', 'nonsense']) {
    assert.equal((await visitor.call('POST', '/oauth/register', { redirect_uris: [uri] })).status, 400, uri)
    const forged = 'app.' + Buffer.from(JSON.stringify({ client_name: 'x', redirect_uris: [uri] })).toString('base64url')
    assert.equal((await app.answer(true, { client_id: forged, redirect_uri: uri })).status, 400, `forged ${uri}`)
  }

  assert.equal((await app.redeem(await app.allow(), { code_verifier: 'w'.repeat(50) })).body.error, 'invalid_grant')
  assert.equal((await app.redeem(await app.allow(), { client_id: 'other' })).body.error, 'invalid_grant')
  const code = await app.allow()
  const tries = await Promise.all([app.redeem(code), app.redeem(code)])
  assert.deepEqual(tries.map((t) => t.status).sort(), [200, 400])

  // Links of installed apps work too
  const editor = await connect(ben, 'cursor://anysphere.cursor-mcp/oauth/callback')
  assert.ok((await editor.answer(true)).body.redirect.startsWith('cursor://anysphere.cursor-mcp/oauth/callback?code='))
})

test('a removed person is out at once, and can be invited again', async () => {
  const app = await connect(ana)
  const { access_token, refresh_token } = (await app.redeem(await app.allow())).body
  assert.equal((await mcp(access_token, 'tools/list')).status, 200)
  const anaBoard = (await ana.call('POST', '/api/drawings', { title: "Ana's" })).body.id
  assert.equal((await owner.call('DELETE', `/api/org/members/${anaId}`)).status, 200)
  assert.equal((await ana.call('GET', '/api/drawings')).status, 401)
  assert.equal((await mcp(access_token, 'tools/list')).status, 401)
  assert.equal((await app.refresh(refresh_token)).status, 400)
  assert.ok((await ana.signIn('ana@acme.test')).status >= 400)
  assert.equal((await owner.call('GET', `/api/drawings/${anaBoard}`)).body.role, 'owner')
  await new Promise((r) => setTimeout(r, 10_500)) // sign-in allows 3 tries per 10 seconds
  await join_(ana, 'ana@acme.test', 'Ana')
  assert.equal((await ana.call('GET', `/api/drawings/${anaBoard}`)).status, 404)
})

test('deleting a board removes everything it had', async () => {
  assert.equal((await owner.call('DELETE', `/api/drawings/${boardId}`)).status, 200)
  assert.equal((await owner.call('GET', `/api/drawings/${boardId}`)).status, 404)
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'boards-db', '--local', '--persist-to', state, '--json', '--command',
    `SELECT (SELECT count(*) FROM blobs WHERE key LIKE '%${boardId}%') + (SELECT count(*) FROM comments) + (SELECT count(*) FROM drawing_versions WHERE drawing_id = '${boardId}') + (SELECT count(*) FROM drawing_saves WHERE drawing_id = '${boardId}') AS left_over`])
  assert.equal(JSON.parse(out.toString())[0].results[0].left_over, 0)
})
