import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Excalidraw } from '@excalidraw/excalidraw'
import { ChevronDown } from 'lucide-react'
import { api, type BoardVersion, type DrawingContent } from '@/client/lib/api-client'
import { errorMessage, errorText, formatDate, input, muted, primaryButton, secondaryButton } from '@/client/lib/ui'
import { SidePanel } from './SidePanel'

const GROUP = 10 * 60 * 1000

type Group = { key: string; versions: BoardVersion[] }

/** Saves from the same 10 minutes become one line that opens. A named version gets its own line. */
function groupVersions(versions: BoardVersion[]): Group[] {
  const groups: Group[] = []
  let last: string | null = null
  for (const v of versions) {
    const slot = v.name ? null : String(Math.floor(Date.parse(v.createdAt) / GROUP))
    if (slot !== null && slot === last) groups.at(-1)!.versions.push(v)
    else groups.push({ key: String(v.rev), versions: [v] })
    last = slot
  }
  return groups
}

const formatTime = (value: string) => new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })

/** "162 elements, 12 removed" compared with the save before it */
function describeCount(version: BoardVersion, before: BoardVersion | undefined) {
  if (version.elementCount === null) return null
  const diff = before?.rev === version.rev - 1 && before.elementCount !== null ? version.elementCount - before.elementCount : 0
  return `${version.elementCount} ${version.elementCount === 1 ? 'element' : 'elements'}${diff ? `, ${Math.abs(diff)} ${diff > 0 ? 'added' : 'removed'}` : ''}`
}

const row =
  'block w-full border-b border-zinc-100 px-4 py-3 text-left text-sm outline-none hover:bg-zinc-50 focus-visible:bg-zinc-100 aria-pressed:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-800 dark:focus-visible:bg-zinc-800 dark:aria-pressed:bg-zinc-800'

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
  const [hasMore, setHasMore] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [selected, setSelected] = useState<BoardVersion | null>(null)
  const [preview, setPreview] = useState<DrawingContent | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async (before?: number) => {
    try {
      const page = await api.versions.list(drawingId, before)
      setVersions((shown) => (before === undefined ? page.versions : [...(shown ?? []), ...page.versions]))
      setHasMore(page.hasMore)
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [drawingId])

  useEffect(() => void load(), [load])

  useEffect(() => {
    setPreview(null)
    if (!selected) return
    let cancelled = false
    api.versions.get(drawingId, selected.rev).then(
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
      await api.versions.restore(drawingId, version.rev)
      await refresh()
      setSelected(null)
    })

  return (
    <>
      {selected && (
        <div className="absolute inset-0 z-10 flex flex-col bg-white sm:right-80 dark:bg-zinc-900">
          <div className="flex items-center justify-between gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            <span>You are looking at the version from {new Date(selected.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, {formatTime(selected.createdAt)}.</span>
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
                key={selected.rev}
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
          <p className={`p-4 text-sm ${muted}`}>No versions yet. Every change you make to this board will be kept here.</p>
        )}
        <ul>
          {versions && groupVersions(versions).map(({ key, versions: group }) => {
            const [newest] = group
            const isOpen = open === key
            const authors = [...new Set(group.map((v) => v.authorName).filter(Boolean))].join(' and ')
            const single = group.length === 1
            return (
              <li key={key}>
                <button
                  className={row}
                  aria-pressed={single ? selected?.rev === newest.rev : undefined}
                  aria-expanded={single ? undefined : isOpen}
                  onClick={() => (single ? setSelected(newest) : setOpen(isOpen ? null : key))}
                >
                  <span className="flex items-center justify-between gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                    {newest.name || formatDate(newest.createdAt)}
                    {!single && <ChevronDown size={14} className={`shrink-0 ${isOpen ? 'rotate-180' : ''}`} />}
                  </span>
                  <span className={`block text-xs ${muted}`}>
                    {[newest.name && formatDate(newest.createdAt), authors, single ? describeCount(newest, versions[versions.indexOf(newest) + 1]) : `${group.length} saves`, single && newest.isCurrent && 'same as now']
                      .filter(Boolean)
                      .join(', ')}
                  </span>
                </button>
                {isOpen && !single && (
                  <ul className="border-b border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950">
                    {group.map((v) => (
                      <li key={v.rev}>
                        <button className={`${row} py-2 pl-8`} aria-pressed={selected?.rev === v.rev} onClick={() => setSelected(v)}>
                          <span className="block tabular-nums text-zinc-900 dark:text-zinc-100">{formatTime(v.createdAt)}</span>
                          <span className={`block text-xs ${muted}`}>
                            {[authors.includes(' and ') && v.authorName, describeCount(v, versions[versions.indexOf(v) + 1]), v.isCurrent && 'same as now'].filter(Boolean).join(', ')}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
        {hasMore && versions && (
          <div className="p-4">
            <button className={`w-full ${secondaryButton}`} onClick={() => void load(versions.at(-1)!.rev)}>Show older versions</button>
          </div>
        )}
      </SidePanel>
    </>
  )
}
