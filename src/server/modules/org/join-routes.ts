import { Hono, type Context } from 'hono'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { inviteBoards, invites, organization, users, type OrgRole } from '../../db/schema'
import { findSessionUser, hashToken } from '../../middleware/auth'
import type { Bindings } from '../../types'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hashPassword } from '../auth/password'
import { emailError, normalizeEmail } from './email'

/** Public routes: first-run setup, and opening an invite link. */
const joinRoutes = new Hono<{ Bindings: Bindings }>()

type AccountInput = { name: string; password: string }

function readAccount(body: Partial<AccountInput>): AccountInput | { error: string } {
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const password = typeof body.password === 'string' ? body.password : ''
  if (!name) return { error: 'Enter your name.' }
  if (password.length < MIN_PASSWORD_LENGTH) return { error: `Use a password with at least ${MIN_PASSWORD_LENGTH} characters.` }
  if (password.length > MAX_PASSWORD_LENGTH) return { error: `Use a password with at most ${MAX_PASSWORD_LENGTH} characters.` }
  return { name: name.slice(0, 100), password }
}

/** Same rows better-auth writes for an email + password account, plus the team membership. */
async function accountStatements(c: Context<{ Bindings: Bindings }>, input: AccountInput & { email: string; role: OrgRole; existingUserId?: string }) {
  const now = new Date().toISOString()
  const userId = input.existingUserId ?? crypto.randomUUID()
  const hash = await hashPassword(input.password)
  const db = c.env.DB
  return [
    input.existingUserId
      ? db.prepare('UPDATE user SET name = ?, updatedAt = ? WHERE id = ?').bind(input.name, now, userId)
      : db
          .prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)')
          .bind(userId, input.name, input.email, now, now),
    db.prepare("DELETE FROM account WHERE userId = ? AND providerId = 'credential'").bind(userId),
    db
      .prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), userId, userId, hash, now, now),
    db.prepare('INSERT INTO members (user_id, role, created_at) VALUES (?, ?, ?)').bind(userId, input.role, now),
  ]
}

/** What the sign-in page needs to know before it shows a form. */
joinRoutes.get('/status', async (c) => {
  const [org] = await drizzle(c.env.DB).select({ name: organization.name }).from(organization).limit(1)
  const { user, cookies } = await findSessionUser(c)
  for (const cookie of cookies) c.header('Set-Cookie', cookie, { append: true })
  return c.json({ needsSetup: !org, signedIn: !!user })
})

joinRoutes.post('/setup', async (c) => {
  const body = await c.req.json<Partial<AccountInput> & { email?: string; orgName?: string }>()
  const orgName = typeof body.orgName === 'string' ? body.orgName.trim().slice(0, 100) : ''
  const email = normalizeEmail(body.email)
  const account = readAccount(body)
  if (!orgName) return c.json({ error: 'Enter a name for your organization.' }, 400)
  const badEmail = emailError(email, c.env.ALLOWED_EMAIL_DOMAINS)
  if (badEmail) return c.json({ error: badEmail }, 400)
  if ('error' in account) return c.json(account, 400)

  const [org] = await drizzle(c.env.DB).select({ id: organization.id }).from(organization).limit(1)
  if (org) return c.json({ error: 'This site is already set up. Ask your admin for an invite link.' }, 409)

  // The table allows only id 1, so if two people submit at once the second batch fails as a whole.
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO organization (id, name, created_at) VALUES (1, ?, ?)').bind(orgName, new Date().toISOString()),
      ...(await accountStatements(c, { ...account, email, role: 'owner' })),
    ])
  } catch (err) {
    console.error(JSON.stringify({ event: 'setup_failed', error: String(err) }))
    return c.json({ error: 'Setup did not finish. Reload the page and try again.' }, 409)
  }
  return c.json({ email }, 201)
})

async function findInvite(d1: D1Database, token: string) {
  const [invite] = await drizzle(d1)
    .select({ id: invites.id, email: invites.email, role: invites.role, expiresAt: invites.expiresAt, inviterName: users.name })
    .from(invites)
    .innerJoin(users, eq(users.id, invites.invitedBy))
    .where(eq(invites.tokenHash, await hashToken(token)))
    .limit(1)
  return invite && Date.parse(invite.expiresAt) > Date.now() ? invite : null
}

const INVITE_GONE = { error: 'This invite link was already used, replaced or expired. Ask your admin for a new one.' }

joinRoutes.get('/invites/:token', async (c) => {
  const invite = await findInvite(c.env.DB, c.req.param('token'))
  if (!invite) return c.json(INVITE_GONE, 404)
  const [org] = await drizzle(c.env.DB).select({ name: organization.name }).from(organization).limit(1)
  return c.json({ email: invite.email, inviterName: invite.inviterName, orgName: org?.name ?? '' })
})

joinRoutes.post('/invites/:token', async (c) => {
  const invite = await findInvite(c.env.DB, c.req.param('token'))
  if (!invite) return c.json(INVITE_GONE, 404)
  const account = readAccount(await c.req.json<Partial<AccountInput>>())
  if ('error' in account) return c.json(account, 400)

  const boards = await drizzle(c.env.DB).select({ id: inviteBoards.drawingId }).from(inviteBoards).where(eq(inviteBoards.inviteId, invite.id))
  // A person who was removed earlier still has a user row, so they get that one back.
  const [existing] = await drizzle(c.env.DB).select({ id: users.id }).from(users).where(eq(users.email, invite.email)).limit(1)
  try {
    // members.user_id and user.email are unique, so a second click on the same link fails as a whole.
    await c.env.DB.batch([
      ...(await accountStatements(c, { ...account, email: invite.email, role: invite.role, existingUserId: existing?.id })),
      c.env.DB
        .prepare(
          'INSERT INTO drawing_members (drawing_id, user_id, role) SELECT b.drawing_id, u.id, b.role FROM invite_boards b, user u WHERE b.invite_id = ? AND u.email = ? ' +
            'ON CONFLICT(drawing_id, user_id) DO UPDATE SET role = excluded.role',
        )
        .bind(invite.id, invite.email),
      c.env.DB.prepare('DELETE FROM invites WHERE id = ?').bind(invite.id),
    ])
  } catch (err) {
    console.error(JSON.stringify({ event: 'invite_accept_failed', error: String(err) }))
    return c.json(INVITE_GONE, 409)
  }
  // Invited for one board: open that board first
  return c.json({ email: invite.email, boardId: boards.length === 1 ? boards[0].id : null }, 201)
})

export { joinRoutes }
