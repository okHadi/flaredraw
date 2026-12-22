import { and, desc, eq, isNotNull, or } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { nanoid } from 'nanoid'
import { drawingMembers, drawings, shares, users } from '../../db/schema'
import type { Drawing } from './access'
import { loadVersion, recordSave } from './history'
import { takeImages } from './images'
import { countElements, makeScene, replaceScene, type Scene } from './scene'

export class BoardTooLargeError extends Error {}

/** Size of a board with its images. D1 caps a row at 2,000,000 bytes, and the key and dates need some of that. */
export function checkSize(content: string, imageBytes = 0): number {
  const size = Buffer.byteLength(content) + imageBytes
  if (size > 1_990_000) throw new BoardTooLargeError('This board is over the 2 MB limit. Remove or shrink some images.')
  return size
}

// ─── Boards ───

export async function createBoard(
  d1: D1Database,
  userId: string,
  input: { title?: string; elements?: unknown; appState?: Record<string, unknown>; files?: Record<string, unknown> },
) {
  const id = nanoid(12)
  const r2Key = `drawings/${userId}/${id}.excalidraw`
  const { scene, statements, bytes } = await takeImages(d1, id, makeScene(input))
  const title = input.title?.trim() || 'Untitled'
  const db = drizzle(d1)
  const json = JSON.stringify(scene)
  const size = checkSize(json, bytes)
  await d1.batch([
    ...statements,
    d1.prepare("INSERT INTO blobs (key, data, content_type, updated_at) VALUES (?, CAST(? AS BLOB), 'application/json', datetime('now'))").bind(r2Key, json),
  ])
  await db.insert(drawings).values({
    id,
    userId,
    title,
    r2Key,
    size,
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
    .prepare('SELECT d.rev, CAST(b.data AS TEXT) AS json FROM drawings d JOIN blobs b ON b.key = d.r2_key WHERE d.id = ?')
    .bind(drawingId)
    .first<{ rev: number; json: string }>()
  return row
}

/**
 * Save only if nobody saved since `baseRev`. The check and both writes are one transaction.
 * Returns the new revision, or null when someone else was faster.
 */
export async function saveContent(
  d1: D1Database,
  drawing: Drawing,
  input: { scene: Scene; baseRev: number; userId: string },
): Promise<{ rev: number; elementCount: number; size: number; lastModified: string; missingImages?: string[] } | null> {
  const { baseRev, userId } = input
  if (drawing.rev !== baseRev) return null
  const { scene, statements, bytes, missing } = await takeImages(d1, drawing.id, input.scene)
  const json = JSON.stringify(scene)
  const size = checkSize(json, bytes)
  const elementCount = countElements(scene.elements)
  const lastModified = new Date().toISOString()
  const history = await recordSave(d1, drawing, { scene, userId, createdAt: lastModified })

  const results = await d1.batch([
    ...statements,
    ...history.statements,
    d1
      .prepare(
        "INSERT INTO blobs (key, data, content_type, updated_at) SELECT r2_key, CAST(?1 AS BLOB), 'application/json', datetime('now') FROM drawings WHERE id = ?2 AND rev = ?3 " +
          'ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at',
      )
      .bind(json, drawing.id, baseRev),
    d1
      .prepare(
        'UPDATE drawings SET rev = rev + 1, element_count = ?1, last_modified = ?2, updated_by = ?3, size = ?6, saves_since_full = ?7 WHERE id = ?4 AND rev = ?5',
      )
      .bind(elementCount, lastModified, userId, drawing.id, baseRev, size, history.savesSinceFull),
  ])
  if (!results.at(-1)!.meta.changes) return null
  return { rev: baseRev + 1, elementCount, size, lastModified, ...(missing.length ? { missingImages: missing } : {}) }
}

/** Overwrite the whole board (API, MCP, restore) in a way that open tabs accept. */
export async function replaceContent(d1: D1Database, drawingId: string, userId: string, change: (current: Scene) => Scene) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [drawing] = await drizzle(d1).select().from(drawings).where(eq(drawings.id, drawingId)).limit(1)
    const content = await loadContent(d1, drawingId)
    if (!drawing || !content) return null
    const current = makeScene(JSON.parse(content.json))
    const next = replaceScene(current, change(current))
    const saved = await saveContent(d1, drawing, { scene: next, baseRev: content.rev, userId })
    if (saved) return saved
  }
  return null
}

/** Every save is in the history, so a restore can be undone too. */
export async function restoreVersion(d1: D1Database, drawingId: string, rev: number, userId: string) {
  const version = await loadVersion(d1, drawingId, rev)
  return version && replaceContent(d1, drawingId, userId, () => version)
}
