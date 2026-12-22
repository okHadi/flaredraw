import type { Context, Next } from 'hono'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { createAuth } from '../modules/auth'
import { apiTokens, members, users } from '../db/schema'
import type { AuthMethod, User } from '../types'

/** Only current team members count as signed in, so removing a person cuts off every session and token at once. */
export async function findMember(d1: D1Database, userId: string): Promise<User | null> {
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

/** The user behind an API token (fd_...), or null when it is unknown or expired. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function findTokenUser(c: Context<any>, rawToken: string): Promise<User | null> {
  const db = drizzle(c.env.DB)
  const [token] = await db.select().from(apiTokens).where(eq(apiTokens.token, await hashToken(rawToken))).limit(1)
  if (!token || (token.expiresAt && new Date(token.expiresAt) < new Date())) return null
  c.executionCtx.waitUntil(db.update(apiTokens).set({ lastUsedAt: new Date().toISOString() }).where(eq(apiTokens.id, token.id)))
  return findMember(c.env.DB, token.userId)
}

/**
 * The team member behind the session cookie. `cookies` must go into the answer: an active session is
 * renewed once a day, and the browser signs the person out after 7 days if it never hears about that.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function findSessionUser(c: Context<any>): Promise<{ user: User | null; cookies: string[] }> {
  const { headers, response } = await createAuth(c).api.getSession({ headers: c.req.raw.headers, returnHeaders: true })
  return { user: response?.user ? await findMember(c.env.DB, response.user.id) : null, cookies: headers.getSetCookie() }
}

/**
 * Dual-auth middleware: supports an API token OR the session cookie.
 * Tokens of connected AI apps work only on /mcp (modules/mcp/routes.ts).
 * Sets c.var.user and c.var.authMethod on success.
 * With `optional`, a visitor who is not signed in passes with user = null (for public links).
 */
export function authMiddleware({ optional = false } = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return async (c: Context<any>, next: Next) => {
    const authHeader = c.req.header('Authorization')

    // Try the API token first
    if (authHeader?.startsWith('Bearer ')) {
      const user = await findTokenUser(c, authHeader.slice(7))
      if (!user) return c.json({ error: 'Invalid or expired API token' }, 401)
      c.set('user', user)
      c.set('authMethod', 'api-token' as AuthMethod)
      return next()
    }

    // Fall back to session cookie
    const { user, cookies } = await findSessionUser(c)
    if (!user && !optional) {
      return c.json({ error: 'Unauthorized' }, 401)
    }

    c.set('user', user)
    c.set('authMethod', 'session' as AuthMethod)
    await next()
    for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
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
    const { user, cookies } = await findSessionUser(c)
    if (!user) {
      return c.json({ error: 'Unauthorized — session required' }, 401)
    }

    c.set('user', user)
    c.set('authMethod', 'session' as AuthMethod)
    await next()
    for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
  }
}
