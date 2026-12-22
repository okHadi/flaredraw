import type { Context, Next } from 'hono'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { createAuth } from '../modules/auth'
import { apiTokens, mcpOAuthTokens, members, users } from '../db/schema'
import type { AuthMethod, User } from '../types'

/** Only current team members count as signed in, so removing a person cuts off every session and token at once. */
async function findMember(d1: D1Database, userId: string): Promise<User | null> {
  const [user] = await drizzle(d1)
    .select({ id: users.id, name: users.name, email: users.email, orgRole: members.role })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(eq(members.userId, userId))
    .limit(1)
  return user ?? null
}

/**
 * Hash a token string using SHA-256.
 * Used for both storing and looking up tokens.
 */
export async function hashToken(token: string): Promise<string> {
  const encoded = new TextEncoder().encode(token)
  const hash = await crypto.subtle.digest('SHA-256', encoded)
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Generate a new API token with fd_ prefix.
 * Returns { raw, hash, prefix } — raw is shown once, hash is stored.
 */
export async function generateToken(): Promise<{ raw: string; hash: string; prefix: string }> {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  const base64url = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '')
  const raw = `fd_${base64url}`
  const hash = await hashToken(raw)
  const prefix = raw.slice(0, 12) + '...'
  return { raw, hash, prefix }
}

/**
 * Dual-auth middleware: supports Bearer token OR session cookie.
 * Sets c.var.user and c.var.authMethod on success.
 * With `optional`, a visitor who is not signed in passes with user = null (for public links).
 */
export function authMiddleware({ optional = false } = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return async (c: Context<any>, next: Next) => {
    const authHeader = c.req.header('Authorization')

    // Try Bearer token first
    if (authHeader?.startsWith('Bearer ')) {
      const rawToken = authHeader.slice(7)
      const db = drizzle(c.env.DB)

      if (rawToken.startsWith('fd_')) {
        const hash = await hashToken(rawToken)

        const [tokenRecord] = await db
          .select()
          .from(apiTokens)
          .where(eq(apiTokens.token, hash))
          .limit(1)

        if (!tokenRecord) {
          return c.json({ error: 'Invalid API token' }, 401)
        }

        // Check expiry
        if (tokenRecord.expiresAt && new Date(tokenRecord.expiresAt) < new Date()) {
          return c.json({ error: 'API token expired' }, 401)
        }

        // Look up user
        const user = await findMember(c.env.DB, tokenRecord.userId)

        if (!user) {
          return c.json({ error: 'Token user not found' }, 401)
        }

        c.set('user', user)
        c.set('authMethod', 'api-token' as AuthMethod)

        // Fire-and-forget: update lastUsedAt
        c.executionCtx.waitUntil(
          db
            .update(apiTokens)
            .set({ lastUsedAt: new Date().toISOString() })
            .where(eq(apiTokens.id, tokenRecord.id))
        )

        return next()
      }

      // Non-fd_ Bearer token → check MCP OAuth tokens
      const tokenHash = await hashToken(rawToken)
      const [oauthToken] = await db
        .select()
        .from(mcpOAuthTokens)
        .where(eq(mcpOAuthTokens.token, tokenHash))
        .limit(1)

      if (oauthToken) {
        // Check expiry
        if (oauthToken.expiresAt < Math.floor(Date.now() / 1000)) {
          return c.json({ error: 'OAuth token expired' }, 401)
        }

        // Look up user
        const user = await findMember(c.env.DB, oauthToken.userId)

        if (!user) {
          return c.json({ error: 'Token user not found' }, 401)
        }

        c.set('user', user)
        c.set('authMethod', 'mcp-oauth' as AuthMethod)
        return next()
      }

      // Unknown Bearer token
      return c.json({ error: 'Invalid token' }, 401)
    }

    // Fall back to session cookie
    const auth = createAuth(c)
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    const user = session?.user ? await findMember(c.env.DB, session.user.id) : null
    if (!user && !optional) {
      return c.json({ error: 'Unauthorized' }, 401)
    }

    c.set('user', user)
    c.set('authMethod', 'session' as AuthMethod)
    return next()
  }
}

/**
 * Session-only auth middleware — for routes that should not accept API tokens
 * (e.g., token management routes, to prevent token self-management).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sessionOnlyMiddleware() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return async (c: Context<any>, next: Next) => {
    const auth = createAuth(c)
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    const user = session?.user ? await findMember(c.env.DB, session.user.id) : null
    if (!user) {
      return c.json({ error: 'Unauthorized — session required' }, 401)
    }

    c.set('user', user)
    c.set('authMethod', 'session' as AuthMethod)
    return next()
  }
}
