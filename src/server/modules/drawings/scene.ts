/** Pure helpers for Excalidraw scenes and version retention. No imports, so `node --test` can load it. */

export type SceneElement = {
  id: string
  type?: string
  version?: number
  versionNonce?: number
  updated?: number
  isDeleted?: boolean
  fileId?: string | null
  [key: string]: unknown
}

export type Scene = {
  type: string
  version: number
  source: string
  elements: SceneElement[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}

const nonce = () => Math.floor(Math.random() * 2 ** 31)

export function makeScene(input: { elements?: unknown; appState?: Record<string, unknown>; files?: Record<string, unknown> }): Scene {
  const elements = Array.isArray(input.elements) ? (input.elements as SceneElement[]) : []
  return {
    type: 'excalidraw',
    version: 2,
    source: 'flaredraw',
    // Merging matches elements by id, so elements sent without one (API, MCP) get one here.
    elements: elements.map((el) => (el.id ? el : { ...el, id: crypto.randomUUID() })),
    appState: { viewBackgroundColor: '#ffffff', ...input.appState },
    files: input.files ?? {},
  }
}

/** Images still on the board. Images of deleted elements would keep counting towards the 2 MB limit. */
function usedFiles(elements: SceneElement[], files: Record<string, unknown> = {}) {
  const used = new Set(elements.filter((el) => !el.isDeleted).map((el) => el.fileId))
  return Object.fromEntries(Object.entries(files).filter(([id]) => used.has(id)))
}

export const countElements = (elements: SceneElement[]) => elements.filter((el) => !el.isDeleted).length

/**
 * Turn `next` into a scene that wins against `current` in every open tab.
 * Tabs merge by element version, so a plain overwrite with older elements (a restore, or an
 * API write) would be undone by the first tab that saves. Changed elements get a higher version,
 * and elements missing from `next` stay as deleted markers.
 */
export function replaceScene(current: Scene, next: Scene, now = Date.now()): Scene {
  const before = new Map(current.elements.map((el) => [el.id, el]))
  const elements = next.elements.map((el) => {
    const old = before.get(el.id)
    before.delete(el.id)
    if (old && old.version !== undefined && old.version === el.version && old.versionNonce === el.versionNonce && !old.isDeleted === !el.isDeleted) return el
    return { ...el, version: Math.max(el.version ?? 0, old?.version ?? 0) + 1, versionNonce: nonce(), updated: now }
  })
  for (const old of before.values()) {
    elements.push(old.isDeleted ? old : { ...old, isDeleted: true, version: (old.version ?? 0) + 1, versionNonce: nonce(), updated: now })
  }
  return { ...next, elements, files: usedFiles(elements, next.files) }
}

/** What a viewer may see: no deleted elements, and no images that only deleted elements used. */
export function visibleScene(scene: Scene): Scene {
  const elements = scene.elements.filter((el) => !el.isDeleted)
  return { ...scene, elements, files: usedFiles(elements, scene.files) }
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Save the previous content as a version every 10 minutes, or right before a save that removes a lot. */
export function shouldSnapshot(input: { lastVersionAt: string | null; previousCount: number; nextCount: number; now?: number }): boolean {
  const { lastVersionAt, previousCount, nextCount, now = Date.now() } = input
  if (previousCount === 0) return false
  if (!lastVersionAt || now - Date.parse(lastVersionAt) >= 10 * MINUTE) return true
  return nextCount === 0 || (previousCount - nextCount >= 5 && nextCount < previousCount * 0.7)
}

/**
 * Which versions to drop: keep everything for a day, then the newest per hour for a week, then the
 * newest per day for 90 days. Named versions are always kept. `versions` must be newest first.
 */
export function versionsToDrop<T extends { name: string | null; createdAt: string }>(versions: T[], now = Date.now()): T[] {
  const seen = new Set<string>()
  return versions.filter((v) => {
    if (v.name) return false
    const time = Date.parse(v.createdAt)
    const age = now - time
    if (age < DAY) return false
    if (age > 90 * DAY) return true
    const bucket = age < 7 * DAY ? `h${Math.floor(time / HOUR)}` : `d${Math.floor(time / DAY)}`
    if (seen.has(bucket)) return true
    seen.add(bucket)
    return false
  })
}
