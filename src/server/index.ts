import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { createAuth } from './modules/auth'
import { authMiddleware, sessionOnlyMiddleware } from './middleware/auth'
import { drawingRoutes } from './modules/drawings/routes'
import { trimHistory } from './modules/drawings/history'
import { shareRoutes } from './modules/shares/routes'
import { apiTokenRoutes } from './modules/api-tokens/routes'
import { diagramRoutes } from './modules/api/routes'
import { mcpRoutes } from './modules/mcp/routes'
import { connectionRoutes, oauthRoutes } from './modules/mcp/oauth'
import { joinRoutes } from './modules/org/join-routes'
import { orgRoutes } from './modules/org/routes'
import type { AuthedEnv, Bindings } from './types'
import { d1Storage } from './storage'

const app = new Hono<AuthedEnv>()

// CORS: other sites may call the API with a token, never with the visitor's cookies
app.use('/api/*', cors({
  origin: (origin) => origin || '',
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}))

// Health check
app.get('/api/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }))

// Auth routes — better-auth handles /api/auth/*
app.all('/api/auth/*', async (c) => {
  const auth = createAuth(c)
  return auth.handler(c.req.raw)
})

// Boards: a public link works without signing in, so reads of one board allow a missing user.
// The routes check access per board (modules/drawings/access.ts).
app.use('/api/drawings/*', async (c, next) => authMiddleware({ optional: c.req.method === 'GET' })(c, next))
app.use('/api/shares/*', async (c, next) => authMiddleware({ optional: c.req.method === 'GET' })(c, next))

// Team: joining is public, managing the team needs a signed-in person (no API tokens)
app.use('/api/org/*', sessionOnlyMiddleware())

// API token management: session-only (can't manage tokens via tokens)
app.use('/api/api-tokens/*', sessionOnlyMiddleware())

// Diagram API: dual auth
app.use('/api/v1/*', authMiddleware())

// Connecting an AI app is the user's own decision: session-only
app.use('/api/connections/*', sessionOnlyMiddleware())

// Mount routes
app.route('/api/drawings', drawingRoutes as unknown as Hono<AuthedEnv>)
app.route('/api/shares', shareRoutes as unknown as Hono<AuthedEnv>)
app.route('/api/join', joinRoutes)
app.route('/api/org', orgRoutes)
app.route('/api/api-tokens', apiTokenRoutes)
app.route('/api/v1', diagramRoutes)
app.route('/api/connections', connectionRoutes)
app.route('/mcp', mcpRoutes)
app.route('/', oauthRoutes)

// Drawings are stored in D1 (see ./storage) so the app needs no R2 bucket.
export default {
  async fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
    const response = await app.fetch(request, { ...env, STORAGE: d1Storage(env.DB) as unknown as R2Bucket }, ctx)
    // `wrangler dev` fails later requests when a refused request (401, 404) leaves its body unread.
    if (request.body && !request.bodyUsed) await request.arrayBuffer()
    return response
  },
  /** Every hour (wrangler.jsonc): make room when the version history fills the database. */
  async scheduled(_: ScheduledController, env: Bindings) {
    const { size, rounds } = await trimHistory(env.DB, Number(env.DATABASE_LIMIT_MB || 400) * 1_000_000)
    console.log(JSON.stringify({ event: 'trim_history', size, rounds }))
  },
}
