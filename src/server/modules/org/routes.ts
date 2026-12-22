import { Hono } from 'hono'
import { asc, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { invites, members, organization, users } from '../../db/schema'
import { hashToken } from '../../middleware/auth'
import type { AuthedEnv } from '../../types'
import { emailError, normalizeEmail } from './email'

const INVITE_DAYS = 7

const orgRoutes = new Hono<AuthedEnv>()

const isAdmin = (role: string) => role === 'owner' || role === 'admin'

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

orgRoutes.get('/', async (c) => {
  const user = c.get('user')
  const db = drizzle(c.env.DB)
  const [[org], people, pending] = await Promise.all([
    db.select({ name: organization.name }).from(organization).limit(1),
    db
      .select({ id: users.id, name: users.name, email: users.email, role: members.role })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .orderBy(asc(users.name)),
    isAdmin(user.orgRole)
      ? db.select({ id: invites.id, email: invites.email, role: invites.role, expiresAt: invites.expiresAt }).from(invites).orderBy(asc(invites.email))
      : [],
  ])
  return c.json({ name: org?.name ?? '', me: { id: user.id, role: user.orgRole }, members: people, invites: pending })
})

// Everything below changes the team
orgRoutes.use('*', async (c, next) => {
  if (!isAdmin(c.get('user').orgRole)) return c.json({ error: 'Only an admin can change the team.' }, 403)
  return next()
})

orgRoutes.patch('/', async (c) => {
  const { name } = await c.req.json<{ name?: string }>()
  if (typeof name !== 'string' || !name.trim()) return c.json({ error: 'Enter a name.' }, 400)
  await drizzle(c.env.DB).update(organization).set({ name: name.trim().slice(0, 100) })
  return c.json({ updated: true })
})

/** Create an invite. Inviting the same email again replaces the old link. The link is shown only once. */
orgRoutes.post('/invites', async (c) => {
  const user = c.get('user')
  const body = await c.req.json<{ email?: string; role?: string }>()
  const email = normalizeEmail(body.email)
  const badEmail = emailError(email, c.env.ALLOWED_EMAIL_DOMAINS)
  if (badEmail) return c.json({ error: badEmail }, 400)
  const role = body.role === 'admin' ? 'admin' : 'member'
  if (role === 'admin' && user.orgRole !== 'owner') return c.json({ error: 'Only the owner can invite an admin.' }, 403)

  const db = drizzle(c.env.DB)
  const [already] = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(members, eq(members.userId, users.id))
    .where(eq(users.email, email))
    .limit(1)
  if (already) return c.json({ error: 'This person is already in the team.' }, 409)

  const token = randomToken()
  const now = Date.now()
  const values = {
    role: role as 'admin' | 'member',
    tokenHash: await hashToken(token),
    invitedBy: user.id,
    expiresAt: new Date(now + INVITE_DAYS * 86_400_000).toISOString(),
    createdAt: new Date(now).toISOString(),
  }
  await db.insert(invites).values({ id: crypto.randomUUID(), email, ...values }).onConflictDoUpdate({ target: invites.email, set: values })
  return c.json({ link: `${new URL(c.req.url).origin}/invite/${token}`, email, expiresAt: values.expiresAt }, 201)
})

orgRoutes.delete('/invites/:id', async (c) => {
  await drizzle(c.env.DB).delete(invites).where(eq(invites.id, c.req.param('id')))
  return c.json({ deleted: true })
})

orgRoutes.patch('/members/:id', async (c) => {
  if (c.get('user').orgRole !== 'owner') return c.json({ error: 'Only the owner can change roles.' }, 403)
  const { role } = await c.req.json<{ role?: string }>()
  if (role !== 'admin' && role !== 'member') return c.json({ error: 'Unknown role.' }, 400)
  if (c.req.param('id') === c.get('user').id) return c.json({ error: 'The owner role cannot be changed.' }, 400)
  await drizzle(c.env.DB).update(members).set({ role }).where(eq(members.userId, c.req.param('id')))
  return c.json({ updated: true })
})

/** Remove a person: they are signed out everywhere, and the owner takes over their boards. */
orgRoutes.delete('/members/:id', async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  const db = drizzle(c.env.DB)
  const [target] = await db.select().from(members).where(eq(members.userId, id)).limit(1)
  if (!target) return c.json({ error: 'Not found' }, 404)
  if (target.role === 'owner') return c.json({ error: 'The owner cannot be removed.' }, 400)
  if (target.role === 'admin' && user.orgRole !== 'owner') return c.json({ error: 'Only the owner can remove an admin.' }, 403)

  const run = (sql: string) => c.env.DB.prepare(sql).bind(id)
  await c.env.DB.batch([
    run("UPDATE drawings SET user_id = (SELECT user_id FROM members WHERE role = 'owner') WHERE user_id = ?"),
    run('DELETE FROM drawing_members WHERE user_id = ?'),
    run('DELETE FROM session WHERE userId = ?'),
    run('DELETE FROM account WHERE userId = ?'),
    run('DELETE FROM api_tokens WHERE user_id = ?'),
    run('DELETE FROM connections WHERE user_id = ?'),
    run('DELETE FROM connection_codes WHERE user_id = ?'),
    run('DELETE FROM invites WHERE invited_by = ?'),
    run('DELETE FROM members WHERE user_id = ?'),
  ])
  return c.json({ removed: true })
})

export { orgRoutes }
