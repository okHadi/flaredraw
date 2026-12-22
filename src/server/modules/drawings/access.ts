import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { drawingMembers, drawings, type ShareRole } from '../../db/schema'

export type Drawing = typeof drawings.$inferSelect
export type BoardRole = ShareRole | 'owner'

const RANK: Record<BoardRole, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 }

export const atLeast = (role: BoardRole, needed: BoardRole) => RANK[role] >= RANK[needed]
export const isShareRole = (value: unknown): value is ShareRole =>
  value === 'viewer' || value === 'commenter' || value === 'editor'

/**
 * The single place that decides who may do what with a board. A null userId is a visitor who is
 * not signed in. Returns null both for "no such board" and "no access", so callers cannot leak
 * which one it was. A non-null userId must already be a member of the team (see middleware/auth).
 */
export async function getBoard(
  d1: D1Database,
  drawingId: string,
  userId: string | null,
  needed: BoardRole = 'viewer',
): Promise<{ drawing: Drawing; role: BoardRole } | null> {
  const [row] = await drizzle(d1)
    .select({ drawing: drawings, memberRole: drawingMembers.role })
    .from(drawings)
    .leftJoin(drawingMembers, and(eq(drawingMembers.drawingId, drawings.id), eq(drawingMembers.userId, userId ?? '')))
    .where(eq(drawings.id, drawingId))
    .limit(1)
  if (!row) return null

  const { drawing } = row
  const roles: (BoardRole | null)[] = [
    drawing.isPublic ? 'viewer' : null,
    userId ? row.memberRole : null,
    userId ? drawing.orgRole : null,
    userId && drawing.userId === userId ? 'owner' : null,
  ]
  const role = roles.reduce<BoardRole | null>((best, r) => (r && (!best || RANK[r] > RANK[best]) ? r : best), null)
  return role && atLeast(role, needed) ? { drawing, role } : null
}
