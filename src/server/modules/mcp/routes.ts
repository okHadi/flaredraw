import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { and, eq, gt } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { connections } from '../../db/schema'
import { findMember, findTokenUser, hashToken } from '../../middleware/auth'
import type { Bindings, User } from '../../types'
import { createMcpServer, registerResources, registerTools } from './server'

type McpEnv = { Bindings: Bindings; Variables: { user: User } }

const mcpRoutes = new Hono<McpEnv>()
mcpRoutes.use(cors({ origin: '*', exposeHeaders: ['WWW-Authenticate'] }))

async function findConnectionUser(c: Context<McpEnv>, token: string): Promise<User | null> {
  const db = drizzle(c.env.DB)
  const [connection] = await db
    .select({ id: connections.id, userId: connections.userId })
    .from(connections)
    .where(and(eq(connections.accessHash, await hashToken(token)), gt(connections.accessExpiresAt, Math.floor(Date.now() / 1000))))
  if (!connection) return null
  c.executionCtx.waitUntil(db.update(connections).set({ lastUsedAt: new Date().toISOString() }).where(eq(connections.id, connection.id)))
  return findMember(c.env.DB, connection.userId)
}

// A person who opens the address in a browser gets the page that explains how to connect
mcpRoutes.get('/', async (c, next) => (c.req.header('Accept')?.includes('text/html') ? c.redirect('/settings') : next()))

// Only tokens count here, never the browser's cookie. The 401 tells the app where to sign in.
mcpRoutes.use(async (c, next) => {
  const token = c.req.header('Authorization')?.match(/^Bearer (.+)$/i)?.[1]
  const user = token ? await (token.startsWith('fd_') ? findTokenUser(c, token) : findConnectionUser(c, token)) : null
  if (!user) {
    const metadata = `${new URL(c.req.url).origin}/.well-known/oauth-protected-resource/mcp`
    return c.json({ error: 'Sign in to Boards to use this' }, 401, {
      'WWW-Authenticate': `Bearer resource_metadata="${metadata}"${token ? ', error="invalid_token"' : ''}`,
    })
  }
  c.set('user', user)
  return next()
})

mcpRoutes.post('/', async (c) => {
  // Create fresh server + transport per request (stateless mode for Workers)
  const server = createMcpServer()
  registerResources(server)
  registerTools(server, { userId: c.get('user').id, env: c.env, origin: new URL(c.req.url).origin })

  const transport = new WebStandardStreamableHTTPServerTransport({
    // Stateless mode — no session persistence across requests
    sessionIdGenerator: undefined,
    // Return JSON instead of SSE stream for simple request/response
    enableJsonResponse: true,
  })

  await server.connect(transport)

  try {
    // The transport handles the full Request → Response lifecycle
    return await transport.handleRequest(c.req.raw)
  } finally {
    await transport.close()
    await server.close()
  }
})

// Every request stands alone, so there is no stream to open (GET) and no session to end (DELETE)
mcpRoutes.all('/', (c) => c.json({ error: 'Use POST' }, 405, { Allow: 'POST' }))

export { mcpRoutes }
