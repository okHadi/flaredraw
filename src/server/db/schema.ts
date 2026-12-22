import { sqliteTable, text, integer, real, primaryKey } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'

// ─── Auth tables (managed by better-auth, defined here for reference) ───

export const users = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('emailVerified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: text('createdAt').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updatedAt').notNull().default(sql`(datetime('now'))`),
})

export const sessions = sqliteTable('session', {
  id: text('id').primaryKey(),
  expiresAt: text('expiresAt').notNull(),
  token: text('token').notNull().unique(),
  createdAt: text('createdAt').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updatedAt').notNull().default(sql`(datetime('now'))`),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  userId: text('userId').notNull().references(() => users.id),
})

export const accounts = sqliteTable('account', {
  id: text('id').primaryKey(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  userId: text('userId').notNull().references(() => users.id),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  accessTokenExpiresAt: text('accessTokenExpiresAt'),
  refreshTokenExpiresAt: text('refreshTokenExpiresAt'),
  scope: text('scope'),
  password: text('password'),
  createdAt: text('createdAt').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updatedAt').notNull().default(sql`(datetime('now'))`),
})

export const verifications = sqliteTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: text('expiresAt').notNull(),
  createdAt: text('createdAt').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updatedAt').notNull().default(sql`(datetime('now'))`),
})

// ─── API Tokens ───

export const apiTokens = sqliteTable('api_tokens', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  token: text('token').notNull().unique(),
  tokenPrefix: text('token_prefix').notNull(),
  lastUsedAt: text('last_used_at'),
  expiresAt: text('expires_at'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
})

// ─── Connected AI apps (MCP) ───

/** Handed to the app after the user presses Allow, and swapped for tokens within minutes. Times are in seconds. */
export const connectionCodes = sqliteTable('connection_codes', {
  codeHash: text('code_hash').primaryKey(),
  userId: text('user_id').notNull(),
  clientId: text('client_id').notNull(),
  clientName: text('client_name').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  expiresAt: integer('expires_at').notNull(),
})

/** One row per connected app. Refreshing replaces the tokens in place. Only hashes are stored. */
export const connections = sqliteTable('connections', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull(),
  clientName: text('client_name').notNull(),
  accessHash: text('access_hash').notNull().unique(),
  accessExpiresAt: integer('access_expires_at').notNull(),
  refreshHash: text('refresh_hash').notNull().unique(),
  refreshExpiresAt: integer('refresh_expires_at').notNull(),
  previousRefreshHash: text('previous_refresh_hash'),
  refreshedAt: integer('refreshed_at').notNull(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
})

// ─── Team (one organization per deployment) ───

export type OrgRole = 'owner' | 'admin' | 'member'
export type ShareRole = 'viewer' | 'commenter' | 'editor'

export const organization = sqliteTable('organization', {
  id: integer('id').primaryKey(), // always 1
  name: text('name').notNull(),
  createdAt: text('created_at').notNull(),
})

export const members = sqliteTable('members', {
  userId: text('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').$type<OrgRole>().notNull(),
  createdAt: text('created_at').notNull(),
})

export const invites = sqliteTable('invites', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  role: text('role').$type<OrgRole>().notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  invitedBy: text('invited_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
})

// ─── Application tables ───

export const drawings = sqliteTable('drawings', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id),
  title: text('title').default('Untitled'),
  r2Key: text('r2_key').notNull(),
  thumbnailKey: text('thumbnail_key'),
  isPublic: integer('is_public', { mode: 'boolean' }).default(false),
  shareId: text('share_id').unique(),
  elementCount: integer('element_count').default(0),
  lastModified: text('last_modified'),
  /** Access for the whole team. null = only people added by name. */
  orgRole: text('org_role').$type<ShareRole>(),
  /** Goes up by one on every content save. Used to detect two people saving at once. */
  rev: integer('rev').notNull().default(0),
  commentsRev: integer('comments_rev').notNull().default(0),
  updatedBy: text('updated_by'),
  /** Saves since the last full copy in the version history. null = no full copy to build on yet. */
  savesSinceFull: integer('saves_since_full'),
  /** Bytes of the stored content, set on every save. The limit is 2 MB. */
  size: integer('size').notNull().default(0),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const shares = sqliteTable('shares', {
  id: text('id').primaryKey(),
  drawingId: text('drawing_id').references(() => drawings.id),
  r2Key: text('r2_key').notNull(),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  expiresAt: text('expires_at'),
  viewCount: integer('view_count').default(0),
})

export const drawingMembers = sqliteTable('drawing_members', {
  drawingId: text('drawing_id').notNull().references(() => drawings.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').$type<ShareRole>().notNull(),
}, (t) => [primaryKey({ columns: [t.drawingId, t.userId] })])

/** Boards that a person gets when they accept their invite */
export const inviteBoards = sqliteTable('invite_boards', {
  inviteId: text('invite_id').notNull().references(() => invites.id, { onDelete: 'cascade' }),
  drawingId: text('drawing_id').notNull().references(() => drawings.id, { onDelete: 'cascade' }),
  role: text('role').$type<ShareRole>().notNull(),
}, (t) => [primaryKey({ columns: [t.inviteId, t.drawingId] })])

export const drawingVersions = sqliteTable('drawing_versions', {
  id: text('id').primaryKey(),
  drawingId: text('drawing_id').notNull().references(() => drawings.id, { onDelete: 'cascade' }),
  rev: integer('rev').notNull(),
  name: text('name'),
  authorId: text('author_id'),
  elementCount: integer('element_count'),
  blobKey: text('blob_key').notNull(),
  createdAt: text('created_at').notNull(),
  /** JSON list of the image ids it needs */
  files: text('files').notNull().default('[]'),
})

export const comments = sqliteTable('comments', {
  id: text('id').primaryKey(),
  drawingId: text('drawing_id').notNull().references(() => drawings.id, { onDelete: 'cascade' }),
  parentId: text('parent_id'),
  authorId: text('author_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  body: text('body').notNull(),
  x: real('x'),
  y: real('y'),
  elementId: text('element_id'),
  dx: real('dx'),
  dy: real('dy'),
  resolvedAt: text('resolved_at'),
  createdAt: text('created_at').notNull(),
})
