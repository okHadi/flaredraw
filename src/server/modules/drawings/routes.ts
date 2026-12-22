import { Hono, type Context } from 'hono'
import { and, asc, eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { nanoid } from 'nanoid'
import { comments, drawingMembers, drawings, inviteBoards, invites, members, organization, users, type ShareRole } from '../../db/schema'
import type { MaybeAuthedEnv, User } from '../../types'
import { emailError, normalizeEmail } from '../org/email'
import { createInvite, findInviteByEmail, isAdmin } from '../org/invites'
import { atLeast, getBoard, isShareRole, type BoardRole } from './access'
import { keepCurrent, listVersions, loadVersion } from './history'
import { isDataUrl, loadImage, putImage } from './images'
import { visibleScene, type Scene } from './scene'
import {
  BoardTooLargeError,
  checkSize,
  createBoard,
  deleteBoard,
  listBoards,
  loadContent,
  replaceContent,
  restoreVersion,
  saveContent,
  setPublic,
} from './store'

type Ctx = Context<MaybeAuthedEnv>

const drawingRoutes = new Hono<MaybeAuthedEnv>()

drawingRoutes.onError((err, c) => {
  if (err instanceof BoardTooLargeError) return c.json({ error: err.message }, 413)
  if (err instanceof SyntaxError) return c.json({ error: 'The request body is not valid JSON.' }, 400)
  console.error(JSON.stringify({ event: 'drawing_route_error', path: c.req.path, error: String(err) }))
  return c.json({ error: 'Something went wrong. Try again.' }, 500)
})

/** Every route except reading a public board goes through here, so a visitor can never get past "viewer". */
async function board(c: Ctx, needed: BoardRole) {
  const user = c.get('user')
  const found = await getBoard(c.env.DB, c.req.param('id')!, user?.id ?? null, needed)
  return found && { ...found, user }
}

const denied = (c: Ctx) =>
  c.get('user')
    ? c.json({ error: 'This board does not exist, or you do not have access to it.' }, 404)
    : c.json({ error: 'Sign in to open this board.' }, 401)

// ─── Boards ───

drawingRoutes.get('/', async (c) => {
  const user = c.get('user')
  if (!user) return denied(c)
  return c.json({ drawings: await listBoards(c.env.DB, user.id) })
})

// Create new drawing, optionally with content and title
drawingRoutes.post('/', async (c) => {
  const user = c.get('user')
  if (!user) return denied(c)
  const body = (await c.req.text()) || '{}'
  const { id } = await createBoard(c.env.DB, user.id, JSON.parse(body))
  return c.json({ id }, 201)
})

drawingRoutes.get('/:id', async (c) => {
  const found = await board(c, 'viewer')
  if (!found) return denied(c)
  const { drawing, role, user } = found
  return c.json({
    drawing: user
      ? { id: drawing.id, userId: drawing.userId, title: drawing.title, isPublic: drawing.isPublic, orgRole: drawing.orgRole, shareId: drawing.shareId, elementCount: drawing.elementCount, size: drawing.size, lastModified: drawing.lastModified, createdAt: drawing.createdAt }
      : { id: drawing.id, title: drawing.title, isPublic: drawing.isPublic, lastModified: drawing.lastModified },
    role,
    me: user && { id: user.id, name: user.name },
  })
})

/** Small answer that open tabs ask for every few seconds. */
drawingRoutes.get('/:id/state', async (c) => {
  const found = await board(c, 'viewer')
  if (!found) return denied(c)
  const { drawing, role } = found
  return c.json({ rev: drawing.rev, commentsRev: atLeast(role, 'commenter') ? drawing.commentsRev : 0, role, title: drawing.title, size: drawing.size })
})

drawingRoutes.patch('/:id', async (c) => {
  const found = await board(c, 'editor')
  if (!found) return denied(c)
  const { title } = await c.req.json<{ title?: string }>()
  if (typeof title !== 'string') return c.json({ error: 'Enter a title.' }, 400)
  await drizzle(c.env.DB)
    .update(drawings)
    .set({ title: title.trim().slice(0, 200) || 'Untitled' })
    .where(eq(drawings.id, found.drawing.id))
  return c.json({ updated: true })
})

drawingRoutes.delete('/:id', async (c) => {
  const found = await board(c, 'owner')
  if (!found) return denied(c)
  await deleteBoard(c.env.DB, found.drawing)
  return c.json({ deleted: true })
})

// ─── Content ───

const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } })

drawingRoutes.get('/:id/content', async (c) => {
  const found = await board(c, 'viewer')
  if (!found) return denied(c)
  const content = await loadContent(c.env.DB, found.drawing.id)
  if (!content) return c.json({ error: 'Drawing content not found' }, 404)
  // Editors need the deleted markers to merge. Everyone else must not see deleted content.
  const body = atLeast(found.role, 'editor') ? content.json : JSON.stringify(visibleScene(JSON.parse(content.json) as Scene))
  return json(body, 200, { 'X-Board-Rev': String(content.rev) })
})

/**
 * With ?baseRev=N (the web editor): saves only if the board is still at revision N. Otherwise it
 * answers 409 with the newer content, and the editor merges and tries again.
 * Without it (scripts): replaces the whole board, and the old content stays in version history.
 */
drawingRoutes.put('/:id/content', async (c) => {
  const found = await board(c, 'editor')
  if (!found || !found.user) return denied(c)
  const scene = await c.req.json<Partial<Scene>>()
  if (!Array.isArray(scene?.elements)) return c.json({ error: 'The content needs an "elements" list.' }, 400)

  const base = c.req.query('baseRev')
  if (base === undefined) {
    const saved = await replaceContent(c.env.DB, found.drawing.id, found.user.id, (current) => ({
      ...current,
      elements: scene.elements!,
      appState: scene.appState ?? current.appState,
      files: scene.files ?? current.files,
    }))
    return saved ? c.json({ saved: true, ...saved }) : c.json({ error: 'The board is being edited right now. Try again.' }, 409)
  }

  const saved = await saveContent(c.env.DB, found.drawing, { scene: scene as Scene, baseRev: Number(base), userId: found.user.id })
  if (saved) return c.json({ saved: true, ...saved })
  const latest = await loadContent(c.env.DB, found.drawing.id)
  if (!latest) return denied(c)
  return json(latest.json, 409, { 'X-Board-Rev': String(latest.rev) })
})

/** Images are apart from the content, as data URL text. An image never changes, so browsers keep it. */
drawingRoutes.get('/:id/files/:fileId', async (c) => {
  const found = await board(c, 'viewer')
  return found ? loadImage(c.env.DB, found.drawing.id, c.req.param('fileId')) : denied(c)
})

drawingRoutes.put('/:id/files/:fileId', async (c) => {
  const found = await board(c, 'editor')
  if (!found) return denied(c)
  const url = await c.req.text()
  if (!isDataUrl(url)) return c.json({ error: 'Send the image as a data URL.' }, 400)
  checkSize(url)
  await putImage(c.env.DB, found.drawing.id, c.req.param('fileId'), url).run()
  return c.json({ stored: true })
})

// ─── Sharing (owner only) ───

async function setBoardMember(d1: D1Database, drawingId: string, userId: string, role: ShareRole | null) {
  const db = drizzle(d1)
  if (role === null) await db.delete(drawingMembers).where(and(eq(drawingMembers.drawingId, drawingId), eq(drawingMembers.userId, userId)))
  else {
    await db
      .insert(drawingMembers)
      .values({ drawingId, userId, role })
      .onConflictDoUpdate({ target: [drawingMembers.drawingId, drawingMembers.userId], set: { role } })
  }
}

drawingRoutes.get('/:id/access', async (c) => {
  const found = await board(c, 'owner')
  if (!found) return denied(c)
  const db = drizzle(c.env.DB)
  const [[org], people, invited] = await Promise.all([
    db.select({ name: organization.name }).from(organization).limit(1),
    db
      .select({ id: users.id, name: users.name, email: users.email, role: drawingMembers.role })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .leftJoin(drawingMembers, and(eq(drawingMembers.userId, users.id), eq(drawingMembers.drawingId, found.drawing.id)))
      .orderBy(asc(users.name)),
    db
      .select({ email: invites.email, role: inviteBoards.role, expiresAt: invites.expiresAt })
      .from(inviteBoards)
      .innerJoin(invites, eq(invites.id, inviteBoards.inviteId))
      .where(eq(inviteBoards.drawingId, found.drawing.id))
      .orderBy(asc(invites.email)),
  ])
  return c.json({
    canInvite: isAdmin(found.user!.orgRole),
    invited,
    orgName: org?.name ?? '',
    orgRole: found.drawing.orgRole,
    isPublic: !!found.drawing.isPublic,
    people: people.filter((p) => p.id !== found.drawing.userId),
  })
})

/**
 * Share with an email address. A teammate gets access right away. Somebody new gets it when they
 * join, and the answer has the invite link when a new one was made. role null = remove.
 */
drawingRoutes.post('/:id/access', async (c) => {
  const found = await board(c, 'owner')
  if (!found?.user) return denied(c)
  const { drawing, user } = found
  const body = await c.req.json<{ email?: unknown; role?: unknown; newLink?: unknown }>()
  const { role } = body
  if (role !== null && !isShareRole(role)) return c.json({ error: 'Unknown role.' }, 400)
  const email = normalizeEmail(body.email)
  const badEmail = emailError(email, undefined)
  if (badEmail) return c.json({ error: badEmail }, 400)
  const db = drizzle(c.env.DB)

  const [teammate] = await db.select({ id: users.id }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(users.email, email)).limit(1)
  if (teammate) {
    if (teammate.id === drawing.userId) return c.json({ error: 'This board is already yours.' }, 400)
    await setBoardMember(c.env.DB, drawing.id, teammate.id, role)
    return c.json({ added: true })
  }

  const invite = await findInviteByEmail(c.env.DB, email)
  const here = invite && and(eq(inviteBoards.inviteId, invite.id), eq(inviteBoards.drawingId, drawing.id))
  if (role === null) {
    if (here) await db.delete(inviteBoards).where(here)
    return c.json({ removed: true })
  }
  const isWaiting = !!here && (await db.select({ role: inviteBoards.role }).from(inviteBoards).where(here)).length > 0
  const needsLink = !invite?.isValid || body.newLink === true
  // Same rule as the team page: only an admin who is signed in (no API token) brings in new people.
  if ((needsLink || !isWaiting) && !(isAdmin(user.orgRole) && c.get('authMethod') === 'session')) {
    return c.json({ error: 'This person is not in the team yet. Only an admin can invite new people.' }, 403)
  }
  const notAllowed = emailError(email, c.env.ALLOWED_EMAIL_DOMAINS)
  if (notAllowed) return c.json({ error: `${notAllowed} To show this board to other people, use "Anyone with the link".` }, 400)

  const created = needsLink ? await createInvite(c.env.DB, { email, invitedBy: user.id, origin: new URL(c.req.url).origin }) : null
  await db
    .insert(inviteBoards)
    .values({ inviteId: created?.id ?? invite!.id, drawingId: drawing.id, role })
    .onConflictDoUpdate({ target: [inviteBoards.inviteId, inviteBoards.drawingId], set: { role } })
  return c.json({ waiting: true, email, link: created?.link ?? null }, 201)
})

drawingRoutes.patch('/:id/access', async (c) => {
  const found = await board(c, 'owner')
  if (!found) return denied(c)
  const body = await c.req.json<{ orgRole?: unknown; isPublic?: unknown }>()
  if (body.orgRole !== undefined) {
    if (body.orgRole !== null && !isShareRole(body.orgRole)) return c.json({ error: 'Unknown role.' }, 400)
    await drizzle(c.env.DB).update(drawings).set({ orgRole: body.orgRole }).where(eq(drawings.id, found.drawing.id))
  }
  let shareId = found.drawing.isPublic ? found.drawing.shareId : null
  if (typeof body.isPublic === 'boolean') shareId = await setPublic(c.env.DB, found.drawing, body.isPublic)
  return c.json({ updated: true, shareId })
})

drawingRoutes.put('/:id/access/:userId', async (c) => {
  const found = await board(c, 'owner')
  if (!found) return denied(c)
  const userId = c.req.param('userId')
  const { role } = await c.req.json<{ role?: unknown }>()
  if (role !== null && !isShareRole(role)) return c.json({ error: 'Unknown role.' }, 400)
  const [teammate] = await drizzle(c.env.DB).select({ id: members.userId }).from(members).where(eq(members.userId, userId)).limit(1)
  if ((!teammate && role !== null) || userId === found.drawing.userId) return c.json({ error: 'Pick a person from your team.' }, 400)
  await setBoardMember(c.env.DB, found.drawing.id, userId, role)
  return c.json({ updated: true })
})

// ─── Version history (editors) ───

drawingRoutes.get('/:id/versions', async (c) => {
  const found = await board(c, 'editor')
  if (!found) return denied(c)
  return c.json(await listVersions(c.env.DB, found.drawing, c.req.query('before') ? Number(c.req.query('before')) : undefined))
})

drawingRoutes.post('/:id/versions', async (c) => {
  const found = await board(c, 'editor')
  if (!found) return denied(c)
  const { name } = await c.req.json<{ name?: string }>()
  if (typeof name !== 'string' || !name.trim()) return c.json({ error: 'Enter a name.' }, 400)
  const rev = await keepCurrent(c.env.DB, found.drawing.id, name.trim().slice(0, 100))
  return rev === null ? c.json({ error: 'The board is being edited right now. Try again.' }, 409) : c.json({ rev }, 201)
})

drawingRoutes.get('/:id/versions/:rev', async (c) => {
  const found = await board(c, 'editor')
  if (!found) return denied(c)
  const scene = await loadVersion(c.env.DB, found.drawing.id, Number(c.req.param('rev')))
  return scene ? json(JSON.stringify(scene)) : c.json({ error: 'This version does not exist any more.' }, 404)
})

drawingRoutes.post('/:id/versions/:rev/restore', async (c) => {
  const found = await board(c, 'editor')
  if (!found || !found.user) return denied(c)
  const saved = await restoreVersion(c.env.DB, found.drawing.id, Number(c.req.param('rev')), found.user.id)
  return saved ? c.json({ restored: true, rev: saved.rev }) : c.json({ error: 'The version could not be restored. Try again.' }, 409)
})

// ─── Comments (commenters and up) ───

async function commentBoard(c: Ctx) {
  const found = await board(c, 'commenter')
  return found?.user ? { ...found, user: found.user as User } : null
}

const bumpComments = (c: Ctx, drawingId: string) =>
  drizzle(c.env.DB).update(drawings).set({ commentsRev: sql`${drawings.commentsRev} + 1` }).where(eq(drawings.id, drawingId))

drawingRoutes.get('/:id/comments', async (c) => {
  const found = await commentBoard(c)
  if (!found) return denied(c)
  const rows = await drizzle(c.env.DB)
    .select({
      id: comments.id,
      parentId: comments.parentId,
      authorId: comments.authorId,
      authorName: users.name,
      body: comments.body,
      x: comments.x,
      y: comments.y,
      elementId: comments.elementId,
      dx: comments.dx,
      dy: comments.dy,
      resolvedAt: comments.resolvedAt,
      createdAt: comments.createdAt,
    })
    .from(comments)
    .innerJoin(users, eq(users.id, comments.authorId))
    .where(eq(comments.drawingId, found.drawing.id))
    .orderBy(asc(comments.createdAt))
  return c.json({ comments: rows })
})

const finite = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : null)

drawingRoutes.post('/:id/comments', async (c) => {
  const found = await commentBoard(c)
  if (!found) return denied(c)
  const input = await c.req.json<{ body?: string; parentId?: string; x?: number; y?: number; elementId?: string; dx?: number; dy?: number }>()
  const text = typeof input.body === 'string' ? input.body.trim().slice(0, 5000) : ''
  if (!text) return c.json({ error: 'Write a comment first.' }, 400)
  const db = drizzle(c.env.DB)

  if (input.parentId) {
    const [parent] = await db
      .select({ parentId: comments.parentId })
      .from(comments)
      .where(and(eq(comments.id, input.parentId), eq(comments.drawingId, found.drawing.id)))
      .limit(1)
    if (!parent || parent.parentId) return c.json({ error: 'This comment was deleted.' }, 404)
  } else if (finite(input.x) === null || finite(input.y) === null) {
    return c.json({ error: 'A comment needs a place on the board.' }, 400)
  }

  const id = nanoid(12)
  await db.insert(comments).values({
    id,
    drawingId: found.drawing.id,
    authorId: found.user.id,
    body: text,
    createdAt: new Date().toISOString(),
    ...(input.parentId
      ? { parentId: input.parentId }
      : { x: input.x, y: input.y, elementId: typeof input.elementId === 'string' ? input.elementId : null, dx: finite(input.dx), dy: finite(input.dy) }),
  })
  await bumpComments(c, found.drawing.id)
  return c.json({ id }, 201)
})

drawingRoutes.patch('/:id/comments/:commentId', async (c) => {
  const found = await commentBoard(c)
  if (!found) return denied(c)
  const { resolved } = await c.req.json<{ resolved?: boolean }>()
  await drizzle(c.env.DB)
    .update(comments)
    .set({ resolvedAt: resolved ? new Date().toISOString() : null })
    .where(and(eq(comments.id, c.req.param('commentId')), eq(comments.drawingId, found.drawing.id)))
  await bumpComments(c, found.drawing.id)
  return c.json({ updated: true })
})

/** The author can delete their own comment, and the board owner can delete any. Replies go with it. */
drawingRoutes.delete('/:id/comments/:commentId', async (c) => {
  const found = await commentBoard(c)
  if (!found) return denied(c)
  const db = drizzle(c.env.DB)
  const here = and(eq(comments.id, c.req.param('commentId')), eq(comments.drawingId, found.drawing.id))
  const [comment] = await db.select({ authorId: comments.authorId }).from(comments).where(here).limit(1)
  if (!comment) return c.json({ error: 'This comment was already deleted.' }, 404)
  if (comment.authorId !== found.user.id && found.role !== 'owner') return c.json({ error: 'You can only delete your own comments.' }, 403)
  await db.delete(comments).where(here)
  await bumpComments(c, found.drawing.id)
  return c.json({ deleted: true })
})

export { drawingRoutes }
