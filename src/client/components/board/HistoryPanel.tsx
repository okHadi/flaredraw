import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Excalidraw } from '@excalidraw/excalidraw'
import { api, type BoardVersion, type DrawingContent } from '@/client/lib/api-client'
import { errorMessage, errorText, formatDate, input, muted, primaryButton, secondaryButton } from '@/client/lib/ui'
import { SidePanel } from './SidePanel'

export function HistoryPanel({ drawingId, theme, save, refresh, onClose }: {
  drawingId: string
  theme: 'light' | 'dark'
  /** Save open changes, so a new version has them */
  save: () => Promise<void>
  /** Load the board again after a restore */
  refresh: () => Promise<void>
  onClose: () => void
}) {
  const [versions, setVersions] = useState<BoardVersion[] | null>(null)
  const [selected, setSelected] = useState<BoardVersion | null>(null)
  const [preview, setPreview] = useState<DrawingContent | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      setVersions((await api.versions.list(drawingId)).versions)
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [drawingId])

  useEffect(() => void load(), [load])

  useEffect(() => {
    setPreview(null)
    if (!selected) return
    let cancelled = false
    api.versions.get(drawingId, selected.id).then(
      (content) => !cancelled && setPreview(content),
      (err) => !cancelled && (setError(errorMessage(err)), setSelected(null)),
    )
    return () => {
      cancelled = true
    }
  }, [drawingId, selected])

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
      void load()
    }
  }

  function handleSave(e: FormEvent) {
    e.preventDefault()
    void run(async () => {
      await save()
      await api.versions.save(drawingId, name)
      setName('')
    })
  }

  const handleRestore = (version: BoardVersion) =>
    run(async () => {
      await save()
      await api.versions.restore(drawingId, version.id)
      await refresh()
      setSelected(null)
    })

  return (
    <>
      {selected && (
        <div className="absolute inset-0 z-10 flex flex-col bg-white sm:right-80 dark:bg-zinc-900">
          <div className="flex items-center justify-between gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            <span>You are looking at the version from {formatDate(selected.createdAt)}.</span>
            <div className="flex shrink-0 gap-2">
              <button className={secondaryButton} onClick={() => setSelected(null)}>Back to the board</button>
              <button className={primaryButton} disabled={busy || !preview} onClick={() => void handleRestore(selected)}>
                {busy ? 'Restoring...' : 'Restore this version'}
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1">
            {preview && (
              <Excalidraw
                key={selected.id}
                viewModeEnabled
                theme={theme}
                excalidrawAPI={(excalidraw) => {
                  // Once, when the version is on the canvas: zoom so all of it is visible
                  const stop = excalidraw.onChange((elements) => {
                    stop()
                    excalidraw.scrollToContent(elements, { fitToContent: true })
                  })
                }}
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                initialData={{ elements: preview.elements, appState: preview.appState, files: preview.files, scrollToContent: true } as any}
              />
            )}
          </div>
        </div>
      )}
      <SidePanel title="Version history" onClose={onClose}>
        <form onSubmit={handleSave} className="flex gap-2 border-b border-zinc-200 p-4 dark:border-zinc-800">
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this version" aria-label="Version name" maxLength={100} />
          <button className={secondaryButton} disabled={busy || !name.trim()}>Save</button>
        </form>
        {error && <p role="alert" className={`px-4 pt-3 ${errorText}`}>{error}</p>}
        {versions?.length === 0 && (
          <p className={`p-4 text-sm ${muted}`}>No versions yet. While you edit, one is saved about every 10 minutes, and also right before a large deletion.</p>
        )}
        <ul>
          {versions?.map((v) => (
            <li key={v.id}>
              <button
                onClick={() => setSelected(v)}
                aria-pressed={selected?.id === v.id}
                className="block w-full border-b border-zinc-100 px-4 py-3 text-left text-sm outline-none hover:bg-zinc-50 focus-visible:bg-zinc-100 aria-pressed:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-800 dark:focus-visible:bg-zinc-800 dark:aria-pressed:bg-zinc-800"
              >
                <span className="block font-medium text-zinc-900 dark:text-zinc-100">{v.name || formatDate(v.createdAt)}</span>
                <span className={`block text-xs ${muted}`}>
                  {[v.name && formatDate(v.createdAt), v.authorName, v.elementCount !== null && `${v.elementCount} elements`, v.isCurrent && 'same as now']
                    .filter(Boolean)
                    .join(', ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </SidePanel>
    </>
  )
}
