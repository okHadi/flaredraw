/**
 * Lets an AI app connect with the user's own Boards sign-in (OAuth 2.1 as described by the MCP spec):
 * the app opens /connect in the browser, the user presses Allow, and the app swaps the code it gets
 * for tokens. Every app is a public client, so PKCE is always required and there are no secrets.
 */
import { and, desc, eq, gt, lt, or } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { connectionCodes, connections } from '../../db/schema'
import { hashToken } from '../../middleware/auth'
import type { AuthedEnv, Bindings } from '../../types'
import { findClient, redirectAllowed, redirectHost, registerClient } from './clients'

const HOUR = 3600
const ACCESS_SECONDS = HOUR
const REFRESH_SECONDS = 90 * 24 * HOUR
/** Two windows of one app can refresh at the same moment, so the token just replaced still works briefly. */
const REFRESH_GRACE_SECONDS = 60

const now = () => Math.floor(Date.now() / 1000)
const randomToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
const originOf = (c: Context) => new URL(c.req.url).origin
export const mcpUrl = (c: Context) => `${originOf(c)}/mcp`

// ─── For apps: discovery, registration and tokens (no sign-in, any origin) ───

export const oauthRoutes = new Hono<{ Bindings: Bindings }>()
oauthRoutes.use('/.well-known/*', cors())
oauthRoutes.use('/oauth/*', cors())

for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
  oauthRoutes.get(path, (c) => c.json({ resource: mcpUrl(c), resource_name: 'Boards', authorization_servers: [originOf(c)] }))
}

oauthRoutes.get('/.well-known/oauth-authorization-server', (c) => {
  const origin = originOf(c)
  return c.json({
    issuer: origin,
    authorization_endpoint: `${origin}/connect`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  })
})

oauthRoutes.post('/oauth/register', async (c) => {
  const body = await c.req.json().catch(() => null)
  const clientId = registerClient(body)
  if (!clientId) return c.json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris must be https, localhost or an app link' }, 400)
  return c.json({
    client_id: clientId,
    client_id_issued_at: now(),
    client_name: body.client_name,
    redirect_uris: body.redirect_uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }, 201)
})

oauthRoutes.post('/oauth/token', async (c) => {
  c.header('Cache-Control', 'no-store')
  const form = (await c.req.parseBody()) as Record<string, string | undefined>
  const db = drizzle(c.env.DB)
  const refused = (error: string, description: string) => c.json({ error, error_description: description }, 400)
  if (form.resource && ![mcpUrl(c), originOf(c)].includes(form.resource.replace(/\/$/, ''))) return refused('invalid_target', 'Unknown resource')

  const access = randomToken()
  const refresh = randomToken()
  const tokens = {
    accessHash: await hashToken(access),
    accessExpiresAt: now() + ACCESS_SECONDS,
    refreshHash: await hashToken(refresh),
    refreshExpiresAt: now() + REFRESH_SECONDS,
    refreshedAt: now(),
  }
  const reply = () => c.json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh })

  if (form.grant_type === 'authorization_code') {
    if (!form.code || !form.code_verifier) return refused('invalid_request', 'Missing code or code_verifier')
    // Deleting it first means a code can be tried only once
    const [code] = await db.delete(connectionCodes).where(eq(connectionCodes.codeHash, await hashToken(form.code))).returning()
    const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(form.code_verifier))).toString('base64url')
    if (!code || code.expiresAt < now() || code.clientId !== form.client_id || code.redirectUri !== form.redirect_uri || code.codeChallenge !== challenge) {
      return refused('invalid_grant', 'This code is not valid. Connect again.')
    }
    await db.insert(connections).values({
      id: crypto.randomUUID(),
      userId: code.userId,
      clientId: code.clientId,
      clientName: code.clientName,
      createdAt: new Date().toISOString(),
      ...tokens,
    })
    return reply()
  }

  if (form.grant_type === 'refresh_token') {
    if (!form.refresh_token) return refused('invalid_request', 'Missing refresh_token')
    const hash = await hashToken(form.refresh_token)
    const [renewed] = await db
      .update(connections)
      .set({ ...tokens, previousRefreshHash: hash })
      .where(and(
        or(eq(connections.refreshHash, hash), and(eq(connections.previousRefreshHash, hash), gt(connections.refreshedAt, now() - REFRESH_GRACE_SECONDS))),
        eq(connections.clientId, form.client_id ?? ''),
        gt(connections.refreshExpiresAt, now()),
      ))
      .returning({ id: connections.id })
    return renewed ? reply() : refused('invalid_grant', 'This connection has ended. Connect again.')
  }

  return refused('unsupported_grant_type', 'Use authorization_code or refresh_token')
})

// ─── For the signed-in user: the Allow page and the list of connected apps ───

export const connectionRoutes = new Hono<AuthedEnv>()

type ConnectRequest = Record<string, string | undefined>

function checkRequest(c: Context, request: ConnectRequest) {
  const client = request.client_id ? findClient(request.client_id) : null
  if (!client) return { problem: 'Boards could not find out which app this is. Start again from the app.' }
  if (!request.redirect_uri || !redirectAllowed(client, request.redirect_uri)) {
    return { problem: `${client.name} asked to send you to an address that it did not register, so Boards stopped here.` }
  }
  const resource = request.resource?.replace(/\/$/, '')
  if (request.response_type !== 'code' || !request.code_challenge || request.code_challenge_method !== 'S256' || (resource && ![mcpUrl(c), originOf(c)].includes(resource))) {
    return { problem: `${client.name} sent a request that Boards does not support. Update the app and try again.` }
  }
  return { client, redirectUri: request.redirect_uri, codeChallenge: request.code_challenge }
}

connectionRoutes.get('/request', async (c) => {
  const found = checkRequest(c, c.req.query())
  if ('problem' in found) return c.json({ error: found.problem }, 400)
  return c.json({ appName: found.client.name, host: redirectHost(found.redirectUri), email: c.get('user').email })
})

connectionRoutes.post('/request', async (c) => {
  const { allow, request } = await c.req.json<{ allow: boolean; request: ConnectRequest }>()
  const found = checkRequest(c, request)
  if ('problem' in found) return c.json({ error: found.problem }, 400)

  const redirect = new URL(found.redirectUri)
  if (allow === true) {
    const db = drizzle(c.env.DB)
    const code = randomToken()
    await db.batch([
      db.delete(connectionCodes).where(lt(connectionCodes.expiresAt, now())),
      db.delete(connections).where(lt(connections.refreshExpiresAt, now())),
      db.insert(connectionCodes).values({
        codeHash: await hashToken(code),
        userId: c.get('user').id,
        clientId: request.client_id!,
        clientName: found.client.name,
        redirectUri: found.redirectUri,
        codeChallenge: found.codeChallenge,
        expiresAt: now() + 300,
      }),
    ])
    redirect.searchParams.set('code', code)
  } else {
    redirect.searchParams.set('error', 'access_denied')
  }
  if (request.state) redirect.searchParams.set('state', request.state)
  redirect.searchParams.set('iss', originOf(c))
  return c.json({ redirect: redirect.href })
})

connectionRoutes.get('/', async (c) => {
  const rows = await drizzle(c.env.DB)
    .select({ id: connections.id, appName: connections.clientName, createdAt: connections.createdAt, lastUsedAt: connections.lastUsedAt })
    .from(connections)
    .where(and(eq(connections.userId, c.get('user').id), gt(connections.refreshExpiresAt, now())))
    .orderBy(desc(connections.createdAt))
  return c.json({ connections: rows })
})

connectionRoutes.delete('/:id', async (c) => {
  await drizzle(c.env.DB).delete(connections).where(and(eq(connections.id, c.req.param('id')), eq(connections.userId, c.get('user').id)))
  return c.json({ deleted: true })
})
