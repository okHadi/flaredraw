import { Hono, type Context } from 'hono'
import { and, eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { drawings, shares } from '../../db/schema'
import type { MaybeAuthedEnv } from '../../types'
import { getBoard } from '../drawings/access'
import { loadImage } from '../drawings/images'
import { visibleScene } from '../drawings/scene'
import { loadContent, setPublic } from '../drawings/store'
import { generatePng } from '../export/png'

/** Public links by short id (/s/:shareId). They work only while the board's public link is on. */
const shareRoutes = new Hono<MaybeAuthedEnv>()

// Turn the public link on (owner only)
shareRoutes.post('/', async (c) => {
  const { drawingId } = await c.req.json<{ drawingId: string }>()
  const found = await getBoard(c.env.DB, drawingId, c.get('user')?.id ?? null, 'owner')
  if (!found) return c.json({ error: 'Not found' }, 404)
  const created = !found.drawing.isPublic
  const shareId = await setPublic(c.env.DB, found.drawing, true)
  return c.json({ shareId }, created ? 201 : 200)
})

async function publicShare(d1: D1Database, shareId: string) {
  const [share] = await drizzle(d1)
    .select({ drawingId: drawings.id, expiresAt: shares.expiresAt })
    .from(shares)
    .innerJoin(drawings, eq(drawings.id, shares.drawingId))
    .where(and(eq(shares.id, shareId), eq(drawings.isPublic, true)))
    .limit(1)
  return share && !(share.expiresAt && new Date(share.expiresAt) < new Date()) ? share : null
}

// Get the live content (no sign-in needed)
shareRoutes.get('/:shareId', async (c) => {
  const share = await publicShare(c.env.DB, c.req.param('shareId'))
  const content = share && (await loadContent(c.env.DB, share.drawingId))
  if (!content) return c.json({ error: 'This link is turned off or does not exist.' }, 404)
  c.executionCtx.waitUntil(
    drizzle(c.env.DB).update(shares).set({ viewCount: sql`${shares.viewCount} + 1` }).where(eq(shares.id, c.req.param('shareId'))),
  )
  c.header('Cache-Control', 'no-store')
  return c.json(visibleScene(JSON.parse(content.json)))
})

shareRoutes.get('/:shareId/files/:fileId', async (c) => {
  const share = await publicShare(c.env.DB, c.req.param('shareId'))
  return share ? loadImage(c.env.DB, share.drawingId, c.req.param('fileId')) : c.json({ error: 'This link is turned off or does not exist.' }, 404)
})

// Get PNG for a shared drawing (no sign-in needed)
shareRoutes.get('/:shareId/png', async (c) => {
  const shareId = c.req.param('shareId')
  const object = (await publicShare(c.env.DB, shareId)) && (await c.env.STORAGE.get(`shares/${shareId}.png`))
  if (!object) return c.json({ error: 'There is no public PNG for this link.' }, 404)
  // Must be re-checked every time, or a cached copy stays public after the link is turned off.
  return new Response(object.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } })
})

async function editableShare(c: Context<MaybeAuthedEnv>) {
  const share = await publicShare(c.env.DB, c.req.param('shareId')!)
  return share && getBoard(c.env.DB, share.drawingId, c.get('user')?.id ?? null, 'editor')
}

// Upload PNG from client (PUT with image/png body)
shareRoutes.put('/:shareId/png', async (c) => {
  if (!(await editableShare(c))) return c.json({ error: 'Not found' }, 404)
  await c.env.STORAGE.put(`shares/${c.req.param('shareId')}.png`, await c.req.arrayBuffer(), { httpMetadata: { contentType: 'image/png' } })
  return c.json({ uploaded: true })
})

// Trigger server-side PNG generation via Browser Rendering
shareRoutes.post('/:shareId/png', async (c) => {
  if (!(await editableShare(c))) return c.json({ error: 'Not found' }, 404)
  const shareId = c.req.param('shareId')
  try {
    const origin = new URL(c.req.url).origin
    const png = await generatePng(c.env.BROWSER, `${origin}/s/${shareId}`)
    await c.env.STORAGE.put(`shares/${shareId}.png`, png, { httpMetadata: { contentType: 'image/png' } })
    return c.json({ generated: true, pngUrl: `${origin}/api/shares/${shareId}/png` })
  } catch (err) {
    console.error(JSON.stringify({ event: 'png_generation_error', shareId, error: String(err) }))
    return c.json({ error: 'PNG generation failed' }, 500)
  }
})

export { shareRoutes }
