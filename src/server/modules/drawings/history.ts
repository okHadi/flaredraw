/**
 * Version history: every save can be opened and restored.
 *
 * - A save stores only what changed since the save before it, gzipped (`drawing_saves`). Moving one
 *   box is about 500 bytes.
 * - Every 50 saves, and for a named version, the whole board is kept too (`drawing_versions` plus a
 *   gzipped blob). To open revision N, take the last full copy up to N and apply the saves after it.
 * - Images are stored once per board under files/<board>/<fileId>, because an Excalidraw fileId is a
 *   hash of the image and never changes.
 * - Nothing expires by age. trimHistory() removes the oldest details when the database gets too big.
 */
import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { nanoid } from 'nanoid'
import { drawingVersions } from '../../db/schema'
import type { Drawing } from './access'
import { applyDelta, countElements, makeDelta, makeScene, type Delta, type ElementState, type Scene } from './scene'

const FULL_COPY_EVERY = 50
const PAGE = 500

type BlobData = ArrayBuffer | number[]
const toBytes = (data: BlobData) => new Uint8Array(data instanceof ArrayBuffer ? data : Uint8Array.from(data))

async function pipe(bytes: Uint8Array | string, through: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Response(bytes as BodyInit).body!.pipeThrough(through as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

const gzip = (value: unknown) => pipe(JSON.stringify(value), new CompressionStream('gzip'))

async function readJson(data: BlobData): Promise<unknown> {
  let bytes = toBytes(data)
  // Copies made before version history existed are plain JSON.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await pipe(bytes, new DecompressionStream('gzip'))
  return JSON.parse(new TextDecoder().decode(bytes))
}

// ─── Images ───

/** Images that shown elements use and that are part of the scene. */
const usedFiles = (scene: Scene) =>
  [...new Set(scene.elements.flatMap((el) => (!el.isDeleted && el.fileId ? [el.fileId] : [])))].filter((id) => scene.files?.[id])

/** Stored as the image itself: a quarter smaller than the base64 text Excalidraw uses. */
function putFile(d1: D1Database, drawingId: string, fileId: string, file: unknown) {
  const url = (file as { dataURL?: unknown }).dataURL
  const [head, type] = (typeof url === 'string' && url.slice(0, 100).match(/^data:([\w.+/-]+);base64,/)) || []
  const [data, contentType] = type ? [Buffer.from((url as string).slice(head!.length), 'base64'), type] : [new TextEncoder().encode(JSON.stringify(file)), 'application/json']
  return d1
    .prepare("INSERT INTO blobs (key, data, content_type, updated_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(key) DO NOTHING")
    .bind(`files/${drawingId}/${fileId}`, data, contentType)
}

function readFile(id: string, data: BlobData, contentType: string): unknown {
  if (contentType === 'application/json') return JSON.parse(new TextDecoder().decode(toBytes(data)))
  return { id, mimeType: contentType, dataURL: `data:${contentType};base64,${Buffer.from(toBytes(data)).toString('base64')}`, created: Date.now() }
}

// ─── Writing ───

/** Rows for a full copy. They are written only while the board is still at `rev`. */
async function fullCopy(d1: D1Database, input: { drawingId: string; ifRev: number; rev: number; scene: Scene; name: string | null; authorId: string | null; createdAt: string }) {
  const { drawingId, ifRev, rev, scene, name, authorId, createdAt } = input
  const id = nanoid(12)
  const body = await gzip({ ...scene, elements: scene.elements.filter((el) => !el.isDeleted), files: {} })
  return [
    // Two tabs can get here with the same revision. The unique index keeps one of them.
    d1
      .prepare(
        'INSERT INTO drawing_versions (id, drawing_id, rev, name, author_id, element_count, blob_key, created_at, files) ' +
          'SELECT ?1, id, ?2, ?3, ?4, ?5, ?6, ?7, ?8 FROM drawings WHERE id = ?9 AND rev = ?10 ON CONFLICT(drawing_id, rev) DO NOTHING',
      )
      .bind(id, rev, name, authorId, countElements(scene.elements), `versions/${drawingId}/${id}`, createdAt, JSON.stringify(usedFiles(scene)), drawingId, ifRev),
    d1
      .prepare("INSERT INTO blobs (key, data, content_type, updated_at) SELECT blob_key, ?, 'application/gzip', datetime('now') FROM drawing_versions WHERE id = ?")
      .bind(body, id),
  ]
}

/** Keep the whole current board, optionally with a name. Returns its revision. */
export async function keepCurrent(d1: D1Database, drawingId: string, name: string | null = null): Promise<number | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await d1
      .prepare('SELECT d.rev, d.updated_by, d.last_modified, CAST(b.data AS TEXT) AS json FROM drawings d JOIN blobs b ON b.key = d.r2_key WHERE d.id = ?')
      .bind(drawingId)
      .first<{ rev: number; updated_by: string | null; last_modified: string | null; json: string }>()
    if (!row) return null
    const { rev } = row
    const here = and(eq(drawingVersions.drawingId, drawingId), eq(drawingVersions.rev, rev))
    const [existing] = await drizzle(d1).select({ id: drawingVersions.id }).from(drawingVersions).where(here)
    if (existing) {
      if (name) await drizzle(d1).update(drawingVersions).set({ name }).where(here)
      return rev
    }
    const scene = makeScene(JSON.parse(row.json))
    const createdAt = row.last_modified ?? new Date().toISOString()
    const results = await d1.batch([
      ...usedFiles(scene).map((id) => putFile(d1, drawingId, id, scene.files[id])),
      ...(await fullCopy(d1, { drawingId, ifRev: rev, rev, scene, name, authorId: row.updated_by, createdAt })),
      d1.prepare('UPDATE drawings SET saves_since_full = 0 WHERE id = ? AND rev = ?').bind(drawingId, rev),
    ])
    if (results.at(-1)!.meta.changes) return rev
  }
  return null
}

/** The rows that make this save part of the history. The caller writes them together with the save itself. */
export async function recordSave(d1: D1Database, drawing: Drawing, input: { scene: Scene; userId: string; createdAt: string }) {
  const { scene, userId, createdAt } = input
  const { id: drawingId, rev: ifRev } = drawing
  if (drawing.savesSinceFull === null) await keepCurrent(d1, drawingId)

  // The database reads the old board, because taking 2 MB apart here would cost too much CPU time.
  const old = 'FROM drawings d JOIN blobs b ON b.key = d.r2_key, json_each(CAST(b.data AS TEXT), ?) e WHERE d.id = ? AND d.rev = ?'
  const [elements, files] = await d1.batch<Record<string, unknown>>([
    d1
      .prepare(
        "SELECT json_extract(e.value, '$.id') AS id, json_extract(e.value, '$.version') AS version, json_extract(e.value, '$.versionNonce') AS nonce " +
          `${old} AND json_extract(e.value, '$.isDeleted') IS NOT 1 ORDER BY e.key`,
      )
      .bind('$.elements', drawingId, ifRev),
    d1.prepare(`SELECT e.key AS id ${old}`).bind('$.files', drawingId, ifRev),
  ])
  const known = new Set(files.results.map((f) => f.id))
  const added = usedFiles(scene).filter((id) => !known.has(id))
  const full = (drawing.savesSinceFull ?? 0) + 1 >= FULL_COPY_EVERY
  const rev = ifRev + 1

  return {
    savesSinceFull: full ? 0 : (drawing.savesSinceFull ?? 0) + 1,
    statements: [
      ...added.map((id) => putFile(d1, drawingId, id, scene.files[id])),
      d1
        .prepare(
          'INSERT INTO drawing_saves (drawing_id, rev, author_id, element_count, files, data, created_at) SELECT id, ?, ?, ?, ?, ?, ? FROM drawings WHERE id = ? AND rev = ?',
        )
        .bind(rev, userId, countElements(scene.elements), JSON.stringify(added), await gzip(makeDelta(elements.results as ElementState[], scene)), createdAt, drawingId, ifRev),
      ...(full ? await fullCopy(d1, { drawingId, ifRev, rev, scene, name: null, authorId: userId, createdAt }) : []),
    ],
  }
}

// ─── Reading ───

/** Newest first, a page at a time. `before` is the last revision of the page before this one. */
export async function listVersions(d1: D1Database, drawing: Drawing, before = Number.MAX_SAFE_INTEGER) {
  const { results } = await d1
    .prepare(
      `SELECT x.rev, x.created_at AS createdAt, x.element_count AS elementCount, v.name, u.name AS authorName
       FROM (
         SELECT * FROM (SELECT rev, created_at, element_count, author_id FROM drawing_saves WHERE drawing_id = ?1 AND rev < ?2 ORDER BY rev DESC LIMIT ?3)
         UNION ALL
         SELECT * FROM (
           SELECT rev, created_at, element_count, author_id FROM drawing_versions o
           WHERE drawing_id = ?1 AND rev < ?2 AND (name IS NOT NULL OR element_count IS NOT 0)
             AND NOT EXISTS (SELECT 1 FROM drawing_saves s WHERE s.drawing_id = ?1 AND s.rev = o.rev)
           ORDER BY rev DESC LIMIT ?3)
       ) x
       LEFT JOIN drawing_versions v ON v.drawing_id = ?1 AND v.rev = x.rev
       LEFT JOIN user u ON u.id = x.author_id
       ORDER BY x.rev DESC LIMIT ?3`,
    )
    .bind(drawing.id, before, PAGE)
    .all<{ rev: number; createdAt: string; elementCount: number | null; name: string | null; authorName: string | null }>()
  return { versions: results.map((v) => ({ ...v, isCurrent: v.rev === drawing.rev })), hasMore: results.length === PAGE }
}

export async function loadVersion(d1: D1Database, drawingId: string, rev: number): Promise<Scene | null> {
  const base = await d1
    .prepare('SELECT v.rev, b.data FROM drawing_versions v JOIN blobs b ON b.key = v.blob_key WHERE v.drawing_id = ? AND v.rev <= ? ORDER BY v.rev DESC LIMIT 1')
    .bind(drawingId, rev)
    .first<{ rev: number; data: BlobData }>()
  if (!base) return null
  let scene = makeScene((await readJson(base.data)) as Scene)

  if (base.rev < rev) {
    const { results } = await d1
      .prepare('SELECT data FROM drawing_saves WHERE drawing_id = ? AND rev > ? AND rev <= ? ORDER BY rev')
      .bind(drawingId, base.rev, rev)
      .all<{ data: BlobData }>()
    if (results.length !== rev - base.rev) return null
    for (const save of results) scene = applyDelta(scene, (await readJson(save.data)) as Delta)
  }

  const prefix = `files/${drawingId}/`
  const missing = [...new Set(scene.elements.map((el) => el.fileId).filter((id): id is string => !!id && !scene.files[id]))]
  if (missing.length) {
    const { results } = await d1
      .prepare('SELECT key, data, content_type FROM blobs WHERE key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(missing.map((id) => prefix + id)))
      .all<{ key: string; data: BlobData; content_type: string }>()
    for (const file of results) {
      const id = file.key.slice(prefix.length)
      scene.files[id] = readFile(id, file.data, file.content_type)
    }
  }
  return scene
}

// ─── Keeping the database under its limit ───

/**
 * Runs every hour. While the database is over `limit` bytes it removes, oldest first:
 * 1. single saves between two full copies, so old times keep one version per 50 saves
 * 2. old full copies without a name
 * The newest full copy of a board, the saves after it, and named versions always stay.
 */
export async function trimHistory(d1: D1Database, limit: number): Promise<{ size: number; rounds: number }> {
  const size = async () => (await d1.prepare('SELECT 1').run()).meta.size_after ?? 0
  const newer = '(SELECT min(n.rev) FROM drawing_versions n WHERE n.drawing_id = v.drawing_id AND n.rev > v.rev)'
  let now = await size()
  let rounds = 0
  for (; now > limit && rounds < 20; rounds++) {
    const { meta } = await d1
      .prepare(
        `DELETE FROM drawing_saves WHERE (drawing_id, rev) IN (
           SELECT s.drawing_id, s.rev
           FROM (
             SELECT v.drawing_id, v.rev AS start, ${newer} AS stop FROM drawing_versions v
             WHERE EXISTS (SELECT 1 FROM drawing_saves s WHERE s.drawing_id = v.drawing_id AND s.rev > v.rev AND s.rev <= ${newer})
             ORDER BY v.created_at LIMIT 20
           ) o JOIN drawing_saves s ON s.drawing_id = o.drawing_id AND s.rev > o.start AND s.rev <= o.stop)`,
      )
      .run()
    if (!meta.changes) {
      const oldest = `SELECT v.id FROM drawing_versions v WHERE v.name IS NULL AND ${newer} IS NOT NULL ORDER BY v.created_at LIMIT 20`
      const [, removed] = await d1.batch([
        d1.prepare(`DELETE FROM blobs WHERE key IN (SELECT blob_key FROM drawing_versions WHERE id IN (${oldest}))`),
        d1.prepare(`DELETE FROM drawing_versions WHERE id IN (${oldest})`),
      ])
      if (!removed.meta.changes) break
    }
    // Images that no save and no full copy needs any more
    await d1
      .prepare(
        `DELETE FROM blobs WHERE key >= 'files/' AND key < 'files0' AND key NOT IN (
           SELECT 'files/' || v.drawing_id || '/' || f.value FROM drawing_versions v, json_each(v.files) f
           UNION SELECT 'files/' || s.drawing_id || '/' || f.value FROM drawing_saves s, json_each(s.files) f)`,
      )
      .run()
    now = await size()
  }
  return { size: now, rounds }
}
