import { betterAuth } from 'better-auth'
import { APIError } from 'better-auth/api'
import type { Context } from 'hono'

// Only work emails may hold an account. Sign-up is off unless SIGNUP_ENABLED is "true",
// so accounts are created on purpose (see README "Accounts").
const AUTH_ALLOWED_DOMAINS = ['contentstudio.io', 'd4interactive.io']
function isAuthEmailAllowed(email: string | null | undefined): boolean {
  if (!email) return false
  const e = email.toLowerCase()
  return AUTH_ALLOWED_DOMAINS.some((d) => e.endsWith('@' + d))
}

// PBKDF2 through WebCrypto instead of better-auth's default scrypt, which runs in JS and
// goes past the 10 ms CPU limit of the Workers free plan.
const PBKDF2_ITERATIONS = 20000
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0))

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)
  return new Uint8Array(bits)
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS)
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`
}

async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  const [scheme, iter, salt, expected] = hash.split('$')
  if (scheme !== 'pbkdf2' || !iter || !salt || !expected) return false
  const actual = await pbkdf2(password, unb64(salt), Number(iter))
  const exp = unb64(expected)
  if (actual.length !== exp.length) return false
  let diff = 0
  for (let i = 0; i < exp.length; i++) diff |= actual[i] ^ exp[i]
  return diff === 0
}

// Accept any context that has at least the auth-related bindings
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createAuth(c: Context<any>) {
  const db = c.env.DB
  return betterAuth({
    database: c.env.DB,
    secret: c.env.BETTER_AUTH_SECRET,
    baseURL: c.env.BETTER_AUTH_URL,
    emailAndPassword: {
      enabled: true,
      disableSignUp: c.env.SIGNUP_ENABLED !== 'true',
      minPasswordLength: 12,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user: { email: string }) => {
            if (!isAuthEmailAllowed(user.email)) {
              throw new APIError('FORBIDDEN', { message: 'Access denied. This account is not authorised.' })
            }
            return { data: user }
          },
        },
      },
      session: {
        create: {
          before: async (session: { userId: string }) => {
            const row = await db.prepare('SELECT email FROM user WHERE id = ?').bind(session.userId).first()
            if (!isAuthEmailAllowed(row?.email as string | undefined)) {
              throw new APIError('FORBIDDEN', { message: 'Access denied. This account is not authorised.' })
            }
            return { data: session }
          },
        },
      },
    },
    trustedOrigins: [c.env.BETTER_AUTH_URL, 'http://localhost:5173', 'http://localhost:5174'],
  })
}
