import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { invites, type OrgRole } from '../../db/schema'
import { hashToken } from '../../middleware/auth'

const INVITE_DAYS = 7

export const isAdmin = (role: string) => role === 'owner' || role === 'admin'

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

/**
 * Inviting the same email again replaces the old link and keeps the boards that wait for that person.
 * Without `role`, an invite that exists keeps its role. Only a hash is stored, so the link is shown once.
 */
export async function createInvite(d1: D1Database, input: { email: string; role?: Exclude<OrgRole, 'owner'>; invitedBy: string; origin: string }) {
  const { email, role, invitedBy, origin } = input
  const token = randomToken()
  const now = Date.now()
  const values = {
    tokenHash: await hashToken(token),
    invitedBy,
    expiresAt: new Date(now + INVITE_DAYS * 86_400_000).toISOString(),
    createdAt: new Date(now).toISOString(),
  }
  const [{ id }] = await drizzle(d1)
    .insert(invites)
    .values({ id: crypto.randomUUID(), email, role: role ?? 'member', ...values })
    .onConflictDoUpdate({ target: invites.email, set: { ...values, ...(role && { role }) } })
    .returning({ id: invites.id })
  return { id, email, link: `${origin}/invite/${token}`, expiresAt: values.expiresAt }
}

export async function findInviteByEmail(d1: D1Database, email: string) {
  const [invite] = await drizzle(d1).select({ id: invites.id, expiresAt: invites.expiresAt }).from(invites).where(eq(invites.email, email)).limit(1)
  return invite ? { id: invite.id, isValid: Date.parse(invite.expiresAt) > Date.now() } : null
}
