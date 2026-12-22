import type { OrgRole } from './db/schema'

export type Bindings = {
  DB: D1Database
  STORAGE: R2Bucket
  BROWSER: Fetcher
  BETTER_AUTH_SECRET: string
  BETTER_AUTH_URL: string
  /** Old version history is removed above this size. Default 400, because the free plan stops at 500. */
  DATABASE_LIMIT_MB?: string
  /** Comma-separated. When set, only these email domains can hold an account. */
  ALLOWED_EMAIL_DOMAINS?: string
}

export type User = { id: string; name: string; email: string; orgRole: OrgRole }
export type AuthMethod = 'session' | 'api-token'

/** Routes where the visitor is always signed in. */
export type AuthedEnv = { Bindings: Bindings; Variables: { user: User; authMethod: AuthMethod } }
/** Routes that a public link can reach, so there may be no user. */
export type MaybeAuthedEnv = { Bindings: Bindings; Variables: { user: User | null; authMethod: AuthMethod } }
