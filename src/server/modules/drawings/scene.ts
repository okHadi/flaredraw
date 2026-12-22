/** Pure helpers for Excalidraw scenes. No imports, so `node --test` can load it. */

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

// ─── What changed between two saves ───

/** Enough of an old element to see that it changed. Excalidraw raises the version on every change. */
export type ElementState = { id: string; version: number | null; nonce: number | null }

/** Deleted elements are left out, so a deletion is just an id. `order` is there only when it changed. */
export type Delta = { set: SceneElement[]; gone: string[]; order?: string[]; appState: Record<string, unknown> }

/** `before` has the elements that were on the board, in order. */
export function makeDelta(before: ElementState[], next: Scene): Delta {
  const old = new Map(before.map((el) => [el.id, el]))
  const elements = next.elements.filter((el) => !el.isDeleted)
  const ids = elements.map((el) => el.id)
  const now = new Set(ids)
  const set = elements.filter((el) => {
    const was = old.get(el.id)
    return !was || was.version === null || was.version !== el.version || was.nonce !== (el.versionNonce ?? null)
  })
  const expected = [...before.map((el) => el.id).filter((id) => now.has(id)), ...set.map((el) => el.id).filter((id) => !old.has(id))]
  const sameOrder = expected.length === ids.length && expected.every((id, i) => id === ids[i])
  return { set, gone: before.map((el) => el.id).filter((id) => !now.has(id)), ...(sameOrder ? {} : { order: ids }), appState: next.appState }
}

export function applyDelta(scene: Scene, { set, gone, order, appState }: Delta): Scene {
  const elements = new Map(scene.elements.map((el) => [el.id, el]))
  for (const id of gone) elements.delete(id)
  for (const el of set) elements.set(el.id, el)
  return { ...scene, elements: order ? order.flatMap((id) => elements.get(id) ?? []) : [...elements.values()], appState }
}
