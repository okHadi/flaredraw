/**
 * Images are stored once per board, next to the board content: files/<board>/<fileId>. A fileId is a
 * hash of the image, so an image never changes, and a save does not have to send it again.
 *
 * They are kept as data URL text on purpose. The D1 driver turns binary values into a list of
 * numbers, which costs far more CPU time than the free plan allows for a large image.
 */
import type { Scene, SceneElement } from './scene'

const imageKey = (drawingId: string, fileId: string) => `files/${drawingId}/${fileId}`

export const isDataUrl = (value: unknown): value is string => typeof value === 'string' && value.startsWith('data:')

/** Images that shown elements use. */
export const imageIds = (elements: SceneElement[]) => [
  ...new Set(elements.flatMap((el) => (!el.isDeleted && typeof el.fileId === 'string' ? [el.fileId] : []))),
]

export const putImage = (d1: D1Database, drawingId: string, fileId: string, dataUrl: string) =>
  d1
    .prepare("INSERT INTO blobs (key, data, content_type, updated_at) VALUES (?, ?, 'text/plain', datetime('now')) ON CONFLICT(key) DO NOTHING")
    .bind(imageKey(drawingId, fileId), dataUrl)

export async function loadImage(d1: D1Database, drawingId: string, fileId: string): Promise<Response> {
  const image = await d1.prepare('SELECT CAST(data AS TEXT) AS url FROM blobs WHERE key = ?').bind(imageKey(drawingId, fileId)).first<{ url: string }>()
  if (!image) return Response.json({ error: 'This image does not exist.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  return new Response(image.url, {
    headers: { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable' },
  })
}

/**
 * Takes the images out of a scene. The web editor uploads them before it saves, but scripts send
 * them inside the scene, like an .excalidraw file does.
 * `missing` = used by the scene, but neither stored nor sent.
 */
export async function takeImages(d1: D1Database, drawingId: string, scene: Scene) {
  const ids = imageIds(scene.elements)
  const statements: D1PreparedStatement[] = []
  const missing: string[] = []
  let bytes = 0
  if (ids.length) {
    const { results } = await d1
      .prepare('SELECT b.key, length(b.data) AS size FROM json_each(?) k JOIN blobs b ON b.key = k.value')
      .bind(JSON.stringify(ids.map((id) => imageKey(drawingId, id))))
      .all<{ key: string; size: number }>()
    const stored = new Map(results.map((r) => [r.key, r.size]))
    for (const id of ids) {
      const size = stored.get(imageKey(drawingId, id))
      const url = (scene.files?.[id] as { dataURL?: unknown } | undefined)?.dataURL
      if (size !== undefined) bytes += size
      else if (isDataUrl(url)) {
        bytes += url.length
        statements.push(putImage(d1, drawingId, id, url))
      } else missing.push(id)
    }
  }
  return { scene: { ...scene, files: {} } as Scene, statements, bytes, missing }
}
