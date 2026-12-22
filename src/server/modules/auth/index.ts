import { betterAuth } from 'better-auth'
import { APIError } from 'better-auth/api'
import type { Context } from 'hono'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hashPassword, verifyPassword } from './password'

// Accept any context that has at least the auth-related bindings
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createAuth(c: Context<any>) {
  const db = c.env.DB as D1Database
  return betterAuth({
    database: c.env.DB,
    secret: c.env.BETTER_AUTH_SECRET,
    baseURL: c.env.BETTER_AUTH_URL,
    emailAndPassword: {
      enabled: true,
      // Accounts are only created by the first-run setup and by invite links (modules/org/join-routes.ts).
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    // Sign-in attempts are limited per visitor, and Cloudflare puts the visitor's address here.
    advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
    databaseHooks: {
      session: {
        create: {
          before: async (session: { userId: string }) => {
            const member = await db.prepare('SELECT 1 FROM members WHERE user_id = ?').bind(session.userId).first()
            if (!member) throw new APIError('FORBIDDEN', { message: 'This account is not part of the team.' })
            return { data: session }
          },
        },
      },
    },
    trustedOrigins: [c.env.BETTER_AUTH_URL, 'http://localhost:5173', 'http://localhost:5174'],
  })
}
