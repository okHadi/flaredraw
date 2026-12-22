import { Hono } from 'hono'
import type { AuthedEnv } from '../../types'
import { getBoard } from '../drawings/access'
import { createBoard, setPublic } from '../drawings/store'

const diagramRoutes = new Hono<AuthedEnv>()

/**
 * POST /api/v1/diagram
 * Create a drawing in one call. It is private unless the body has "public": true,
 * and only then the response has shareId, shareUrl and pngUrl.
 */
diagramRoutes.post('/diagram', async (c) => {
  const user = c.get('user')
  const body = await c.req.json<{
    title?: string
    elements?: unknown[]
    appState?: Record<string, unknown>
    files?: Record<string, unknown>
    public?: boolean
  }>()
  const origin = new URL(c.req.url).origin
  const { id } = await createBoard(c.env.DB, user.id, body)
  const result = { drawingId: id, editUrl: `${origin}/draw/${id}`, public: body.public === true }
  if (!result.public) return c.json(result, 201)

  const found = await getBoard(c.env.DB, id, user.id, 'owner')
  const shareId = await setPublic(c.env.DB, found!.drawing, true)
  return c.json({ ...result, shareId, shareUrl: `${origin}/s/${shareId}`, pngUrl: `${origin}/api/shares/${shareId}/png` }, 201)
})

export { diagramRoutes }
