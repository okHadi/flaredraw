import { and, desc, eq, or, sql, isNotNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { nanoid } from 'nanoid'
import { drawingMembers, drawings, drawingVersions, shares, users } from '../../db/schema'
import type { Drawing } from './access'
import { countElements, makeScene, replaceScene, shouldSnapshot, versionsToDrop, type Scene, type SceneElement } from './scene'

type BlobData = ArrayBuffer | number[]
const toBytes = (data: BlobData) => new Uint8Array(data instanceof ArrayBuffer ? data : Uint8Array.from(data))
const decode = (data: BlobData) => new TextDecoder().decode(toBytes(data))

async function pipe(bytes: Uint8Array | string, through: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Response(bytes as BodyInit).body!.pipeThrough(through as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

const PUT_BLOB =
  "INSERT INTO blobs (key, data, content_type, updated_at) VALUES (?, ?, 'application/json', datetime('now')) ON CONFLICT(key) DO NOTHING"

export class BoardTooLargeError extends Error {}

function encodeScene(json: string): Uint8Array {
  const bytes = new TextEncoder().encode(json)
  // D1 caps a row at 2,000,000 bytes, and the key and dates need some of that.
  if (bytes.byteLength > 1_990_000) throw new BoardTooLargeError('This board is over the 2 MB limit. Remove or shrink some images.')
  return bytes
}

// ─── Boards ───

export async function createBoard(
  d1: D1Database,
  userId: string,
  input: { title?: string; elements?: unknown; appState?: Record<string, unknown>; files?: Record<string, unknown> },
) {
  const id = nanoid(12)
  const r2Key = `drawings/${userId}/${id}.excalidraw`
  const scene = makeScene(input)
  const title = input.title?.trim() || 'Untitled'
  const db = drizzle(d1)
  const bytes = encodeScene(JSON.stringify(scene))
  await d1.prepare(PUT_BLOB).bind(r2Key, bytes).run()
  await db.insert(drawings).values({
    id,
    userId,
    title,
    r2Key,
    size: bytes.byteLength,
    elementCount: countElements(scene.elements),
    lastModified: new Date().toISOString(),
    updatedBy: userId,
  })
  return { id, title }
}

/** Own boards, boards shared by name, and boards open to the whole team. */
export async function listBoards(d1: D1Database, userId: string, limit = 500) {
  const rows = await drizzle(d1)
    .select({
      id: drawings.id,
      userId: drawings.userId,
      ownerName: users.name,
      title: drawings.title,
      isPublic: drawings.isPublic,
      orgRole: drawings.orgRole,
      shareId: drawings.shareId,
      elementCount: drawings.elementCount,
      size: drawings.size,
      lastModified: drawings.lastModified,
      createdAt: drawings.createdAt,
    })
    .from(drawings)
    .innerJoin(users, eq(users.id, drawings.userId))
    .leftJoin(drawingMembers, and(eq(drawingMembers.drawingId, drawings.id), eq(drawingMembers.userId, userId)))
    .where(or(eq(drawings.userId, userId), isNotNull(drawingMembers.userId), isNotNull(drawings.orgRole)))
    .orderBy(desc(drawings.lastModified))
    .limit(limit)
  return rows
}

export async function deleteBoard(d1: D1Database, drawing: Drawing) {
  await d1.batch([
    d1
      .prepare('DELETE FROM blobs WHERE key IN (SELECT blob_key FROM drawing_versions WHERE drawing_id = ?1) OR key = ?2 OR key = ?3 OR substr(key, 1, length(?4)) = ?4')
      .bind(drawing.id, drawing.r2Key, `shares/${drawing.shareId}.png`, `files/${drawing.id}/`),
    d1.prepare('DELETE FROM shares WHERE drawing_id = ?').bind(drawing.id),
    d1.prepare('DELETE FROM comments WHERE drawing_id = ?').bind(drawing.id),
    d1.prepare('DELETE FROM drawings WHERE id = ?').bind(drawing.id), // versions and members cascade
  ])
}

/** Turning the public link on also creates the short id that the PNG endpoint uses. */
export async function setPublic(d1: D1Database, drawing: Drawing, isPublic: boolean): Promise<string | null> {
  const db = drizzle(d1)
  let shareId = drawing.shareId
  if (isPublic && !shareId) {
    shareId = nanoid(10)
    await db.insert(shares).values({ id: shareId, drawingId: drawing.id, r2Key: drawing.r2Key })
  }
  await db.update(drawings).set({ isPublic, shareId }).where(eq(drawings.id, drawing.id))
  return isPublic ? shareId : null
}

// ─── Content ───

/** Raw JSON and its revision, read together so they always match. */
export async function loadContent(d1: D1Database, drawingId: string): Promise<{ rev: number; json: string } | null> {
  const row = await d1
    .prepare('SELECT d.rev, b.data FROM drawings d JOIN blobs b ON b.key = d.r2_key WHERE d.id = ?')
    .bind(drawingId)
    .first<{ rev: number; data: BlobData }>()
  return row && { rev: row.rev, json: decode(row.data) }
}

/**
 * Save only if nobody saved since `baseRev`. The check and both writes are one transaction.
 * Returns the new revision, or null when someone else was faster.
 */
export async function saveContent(
  d1: D1Database,
  drawing: Drawing,
  input: { json: string; elements: SceneElement[]; baseRev: number; userId: string },
): Promise<{ rev: number; elementCount: number; size: number; lastModified: string } | null> {
  const { json, elements, baseRev, userId } = input
  if (drawing.rev !== baseRev) return null
  const bytes = encodeScene(json)
  const elementCount = countElements(elements)
  if (shouldSnapshot({ lastVersionAt: drawing.lastVersionAt, previousCount: drawing.elementCount ?? 0, nextCount: elementCount })) {
    await snapshot(d1, drawing.id)
  }

  const lastModified = new Date().toISOString()
  const [, updated] = await d1.batch([
    d1
      .prepare(
        "INSERT INTO blobs (key, data, content_type, updated_at) SELECT r2_key, ?1, 'application/json', datetime('now') FROM drawings WHERE id = ?2 AND rev = ?3 " +
          'ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
      )
      .bind(bytes, drawing.id, baseRev),
    d1
      .prepare('UPDATE drawings SET rev = rev + 1, element_count = ?1, last_modified = ?2, updated_by = ?3, size = ?6 WHERE id = ?4 AND rev = ?5')
      .bind(elementCount, lastModified, userId, drawing.id, baseRev, bytes.byteLength),
  ])
  return updated.meta.changes ? { rev: baseRev + 1, elementCount, size: bytes.byteLength, lastModified } : null
}

/** Overwrite the whole board (API, MCP, restore) in a way that open tabs accept. */
export async function replaceContent(d1: D1Database, drawingId: string, userId: string, change: (current: Scene) => Scene) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [drawing] = await drizzle(d1).select().from(drawings).where(eq(drawings.id, drawingId)).limit(1)
    const content = await loadContent(d1, drawingId)
    if (!drawing || !content) return null
    const current = makeScene(JSON.parse(content.json))
    const next = replaceScene(current, change(current))
    const saved = await saveContent(d1, drawing, { json: JSON.stringify(next), elements: next.elements, baseRev: content.rev, userId })
    if (saved) return saved
  }
  return null
}

// ─── Version history ───
// A version is the scene JSON without images, gzipped (about a tenth of the size). Images are
// stored once per board under files/<board>/<fileId>, because an Excalidraw fileId is a hash of
// the image and never changes.

/** Keep the current content as a version. Does nothing new if this exact revision is already kept. */
export async function snapshot(d1: D1Database, drawingId: string, name: string | null = null): Promise<string | null> {
  const db = drizzle(d1)
  const row = await d1
    .prepare('SELECT d.rev, d.updated_by, d.element_count, d.last_modified, b.data FROM drawings d JOIN blobs b ON b.key = d.r2_key WHERE d.id = ?')
    .bind(drawingId)
    .first<{ rev: number; updated_by: string | null; element_count: number; last_modified: string | null; data: BlobData }>()
  if (!row) return null

  const [existing] = await db
    .select({ id: drawingVersions.id })
    .from(drawingVersions)
    .where(and(eq(drawingVersions.drawingId, drawingId), eq(drawingVersions.rev, row.rev)))
    .limit(1)
  if (existing) {
    if (name) await db.update(drawingVersions).set({ name }).where(eq(drawingVersions.id, existing.id))
    return existing.id
  }

  const scene = JSON.parse(decode(row.data)) as Scene
  const used = [...new Set(scene.elements.filter((el) => !el.isDeleted && el.fileId).map((el) => el.fileId as string))].filter((id) => scene.files?.[id])
  const id = nanoid(12)
  const blobKey = `versions/${drawingId}/${id}`
  const body = await pipe(JSON.stringify({ ...scene, elements: scene.elements.filter((el) => !el.isDeleted), files: {} }), new CompressionStream('gzip'))
  const now = new Date().toISOString()

  await d1.batch([
    // Two tabs can reach this point with the same revision. The unique index keeps one of them.
    d1
      .prepare(
        'INSERT INTO drawing_versions (id, drawing_id, rev, name, author_id, element_count, blob_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(drawing_id, rev) DO NOTHING',
      )
      .bind(id, drawingId, row.rev, name, row.updated_by, row.element_count, blobKey, row.last_modified ?? now),
    d1
      .prepare("INSERT INTO blobs (key, data, content_type, updated_at) SELECT blob_key, ?, 'application/gzip', datetime('now') FROM drawing_versions WHERE id = ?")
      .bind(body, id),
    ...used.map((fileId) => d1.prepare(PUT_BLOB).bind(`files/${drawingId}/${fileId}`, new TextEncoder().encode(JSON.stringify(scene.files[fileId])))),
    d1.prepare('UPDATE drawings SET last_version_at = ? WHERE id = ?').bind(now, drawingId),
  ])
  await dropOldVersions(d1, drawingId)
  return id
}

async function dropOldVersions(d1: D1Database, drawingId: string) {
  const all = await drizzle(d1)
    .select({ id: drawingVersions.id, name: drawingVersions.name, createdAt: drawingVersions.createdAt, blobKey: drawingVersions.blobKey })
    .from(drawingVersions)
    .where(eq(drawingVersions.drawingId, drawingId))
    .orderBy(desc(drawingVersions.createdAt))
  const drop = versionsToDrop(all)
  if (!drop.length) return
  await d1.batch([
    d1.prepare('DELETE FROM blobs WHERE key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(drop.map((v) => v.blobKey))),
    d1.prepare('DELETE FROM drawing_versions WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(drop.map((v) => v.id))),
  ])
}

export function listVersions(d1: D1Database, drawingId: string) {
  return drizzle(d1)
    .select({
      id: drawingVersions.id,
      name: drawingVersions.name,
      authorName: users.name,
      elementCount: drawingVersions.elementCount,
      createdAt: drawingVersions.createdAt,
      isCurrent: sql<boolean>`${drawingVersions.rev} = ${drawings.rev}`.mapWith(Boolean),
    })
    .from(drawingVersions)
    .innerJoin(drawings, eq(drawings.id, drawingVersions.drawingId))
    .leftJoin(users, eq(users.id, drawingVersions.authorId))
    .where(eq(drawingVersions.drawingId, drawingId))
    .orderBy(desc(drawingVersions.createdAt))
}

export async function loadVersion(d1: D1Database, drawingId: string, versionId: string): Promise<Scene | null> {
  const row = await d1
    .prepare('SELECT b.data FROM drawing_versions v JOIN blobs b ON b.key = v.blob_key WHERE v.id = ? AND v.drawing_id = ?')
    .bind(versionId, drawingId)
    .first<{ data: BlobData }>()
  if (!row) return null

  let bytes = toBytes(row.data)
  // Copies made before version history existed are plain JSON with the images inside.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await pipe(bytes, new DecompressionStream('gzip'))
  const scene = makeScene(JSON.parse(new TextDecoder().decode(bytes)))

  const prefix = `files/${drawingId}/`
  const missing = [...new Set(scene.elements.map((el) => el.fileId).filter((id): id is string => !!id && !scene.files[id]))]
  if (missing.length) {
    const { results } = await d1
      .prepare('SELECT key, data FROM blobs WHERE key IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(missing.map((id) => prefix + id)))
      .all<{ key: string; data: BlobData }>()
    for (const file of results) scene.files[file.key.slice(prefix.length)] = JSON.parse(decode(file.data))
  }
  return scene
}

export async function restoreVersion(d1: D1Database, drawingId: string, versionId: string, userId: string) {
  const version = await loadVersion(d1, drawingId, versionId)
  if (!version) return null
  await snapshot(d1, drawingId) // so a restore can be undone too
  return replaceContent(d1, drawingId, userId, () => version)
}
