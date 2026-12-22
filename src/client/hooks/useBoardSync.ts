import { useCallback, useEffect, useRef, useState } from 'react'
import { CaptureUpdateAction, getSceneVersion, reconcileElements, restoreElements } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { api, ApiError, type BoardState, type DrawingContent } from '@/client/lib/api-client'

export type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'error'

const SAVE_DELAY = 1500
const RETRY_DELAY = 5000
const POLL_ACTIVE = 4000 // while someone is editing
const POLL_IDLE = 15000
const DAY = 24 * 60 * 60 * 1000

type Elements = ReturnType<ExcalidrawImperativeAPI['getSceneElementsIncludingDeleted']>

const sceneKey = (elements: Elements, background: unknown) => `${getSceneVersion(elements)}:${background}`

/** Deleted elements stay for a day as markers, so a tab with an older copy does not bring them back. */
const withoutOldDeleted = (elements: Elements) => elements.filter((el) => !el.isDeleted || el.updated > Date.now() - DAY)

/**
 * Keeps an open board and the server equal. Local changes are saved after a short pause. Changes
 * from teammates are polled and merged per element, the same way Excalidraw's own live
 * collaboration merges, so two people can edit one board without overwriting each other.
 */
export function useBoardSync(options: {
  drawingId: string
  excalidraw: ExcalidrawImperativeAPI | null
  initialRev: number
  initialSize: number
  canEdit: boolean
  onState: (state: BoardState) => void
  onAccessLost: (message: string) => void
}) {
  const { drawingId, excalidraw, canEdit } = options
  const [status, setStatus] = useState<SaveStatus>('saved')
  const [saveError, setSaveError] = useState('')
  const [size, setSize] = useState(options.initialSize)

  const latest = useRef(options)
  latest.current = options
  const rev = useRef(options.initialRev)
  const syncedKey = useRef<string | null>(null)
  const syncedBackground = useRef<unknown>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const running = useRef<Promise<void> | null>(null)
  const lastActivity = useRef(Date.now())

  const currentKey = useCallback(
    () => excalidraw && sceneKey(excalidraw.getSceneElementsIncludingDeleted(), excalidraw.getAppState().viewBackgroundColor),
    [excalidraw],
  )

  /** Put newer server content on the canvas. Returns true when local changes still need saving. */
  const applyRemote = useCallback(
    (content: DrawingContent, newRev: number): boolean => {
      if (!excalidraw) return false
      const remote = restoreElements(content.elements as Elements, null) as Elements
      const appState = excalidraw.getAppState()
      const local = excalidraw.getSceneElementsIncludingDeleted()
      const editable = latest.current.canEdit
      // A viewer has no local changes, and is not told about deleted elements, so just show the new scene.
      const merged = editable ? (reconcileElements(local as never, remote as never, appState) as unknown as Elements) : remote

      const keepBackground = editable && appState.viewBackgroundColor !== syncedBackground.current
      const background = keepBackground ? appState.viewBackgroundColor : (content.appState?.viewBackgroundColor as string) ?? '#ffffff'
      excalidraw.addFiles(Object.values(content.files ?? {}) as Parameters<ExcalidrawImperativeAPI['addFiles']>[0])
      excalidraw.updateScene({ elements: merged, appState: { viewBackgroundColor: background }, captureUpdate: CaptureUpdateAction.NEVER })

      rev.current = newRev
      lastActivity.current = Date.now()
      const known = new Map(remote.map((el) => [el.id, el]))
      const unsaved =
        editable &&
        (keepBackground ||
          withoutOldDeleted(merged).some((el) => {
            const theirs = known.get(el.id)
            return !theirs || theirs.version !== el.version || theirs.versionNonce !== el.versionNonce
          }))
      syncedBackground.current = content.appState?.viewBackgroundColor ?? '#ffffff'
      syncedKey.current = unsaved ? '' : sceneKey(excalidraw.getSceneElementsIncludingDeleted(), background)
      return unsaved
    },
    [excalidraw],
  )

  const fail = useCallback((err: unknown) => {
    if (err instanceof ApiError && [401, 403, 404].includes(err.status)) latest.current.onAccessLost(err.message)
  }, [])

  const save = useCallback((): Promise<void> => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (running.current) return running.current
    if (!excalidraw || !latest.current.canEdit || syncedKey.current === null) return Promise.resolve()

    const later = (delay: number) => {
      if (!timer.current) timer.current = setTimeout(() => void save(), delay)
    }
    const run = async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const key = currentKey()!
        if (key === syncedKey.current) return setStatus('saved')
        setStatus('saving')
        const appState = excalidraw.getAppState()
        const elements = withoutOldDeleted(excalidraw.getSceneElementsIncludingDeleted())
        const files = excalidraw.getFiles()
        const used = elements.flatMap((el) => (!el.isDeleted && 'fileId' in el && el.fileId && files[el.fileId] ? [el.fileId] : []))
        const result = await api.drawings.saveContent(
          drawingId,
          {
            type: 'excalidraw',
            version: 2,
            source: 'flaredraw',
            elements,
            appState: { viewBackgroundColor: appState.viewBackgroundColor, gridSize: appState.gridSize },
            files: Object.fromEntries(used.map((id) => [id, files[id]])),
          },
          rev.current,
        )
        if (result.newer) {
          applyRemote(result.newer, result.rev)
          continue
        }
        rev.current = result.rev
        if (result.size !== undefined) setSize(result.size)
        syncedKey.current = key
        syncedBackground.current = appState.viewBackgroundColor
        setSaveError('')
        if (currentKey() === key) return setStatus('saved')
        setStatus('unsaved')
        return later(SAVE_DELAY)
      }
      later(SAVE_DELAY) // teammates kept saving first
    }
    running.current = run()
      .catch((err) => {
        setStatus('error')
        setSaveError(err instanceof ApiError ? err.message : 'No connection. Trying again.')
        fail(err)
        if (!(err instanceof ApiError) || err.status >= 500) later(RETRY_DELAY)
      })
      .finally(() => {
        running.current = null
      })
    return running.current
  }, [excalidraw, drawingId, applyRemote, currentKey, fail])

  /** Save, then make sure the newest server content is on the canvas. */
  const refresh = useCallback(async () => {
    await save()
    const { content, rev: newRev } = await api.drawings.getContent(drawingId)
    if (newRev > rev.current && applyRemote(content, newRev)) await save()
  }, [save, applyRemote, drawingId])

  const handleChange = useCallback(
    (elements: Elements, appState: { viewBackgroundColor: string }) => {
      if (!latest.current.canEdit) return
      const key = sceneKey(elements, appState.viewBackgroundColor)
      if (syncedKey.current === null) {
        // The first call is Excalidraw reporting the board it just loaded.
        syncedKey.current = key
        syncedBackground.current = appState.viewBackgroundColor
        return
      }
      if (key === syncedKey.current) return
      lastActivity.current = Date.now()
      setStatus((s) => (s === 'saving' ? s : 'unsaved'))
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => void save(), SAVE_DELAY)
    },
    [save],
  )

  // Ask the server what changed. Paused while the tab is hidden.
  useEffect(() => {
    if (!excalidraw) return
    let stopped = false
    let next: ReturnType<typeof setTimeout>
    const poll = async () => {
      clearTimeout(next)
      if (stopped || document.hidden) return
      try {
        const state = await api.drawings.state(drawingId)
        if (stopped) return
        latest.current.onState(state)
        if (state.rev >= rev.current) setSize(state.size)
        if (state.rev > rev.current && !running.current) {
          const { content, rev: newRev } = await api.drawings.getContent(drawingId)
          if (!stopped && !running.current && newRev > rev.current && applyRemote(content, newRev)) void save()
        }
      } catch (err) {
        if (!stopped) fail(err)
      }
      clearTimeout(next)
      if (!stopped) next = setTimeout(poll, Date.now() - lastActivity.current < 60_000 ? POLL_ACTIVE : POLL_IDLE)
    }
    const onVisibility = () => (document.hidden ? void save() : void poll())
    next = setTimeout(poll, POLL_ACTIVE)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stopped = true
      clearTimeout(next)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [excalidraw, drawingId, applyRemote, save, fail])

  // Leaving with unsaved work: the browser asks first
  useEffect(() => {
    if (!canEdit || status === 'saved') return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [canEdit, status])

  return { handleChange, save, refresh, status, saveError, size }
}
