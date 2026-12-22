import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { MessageSquarePlus } from 'lucide-react'
import { api, type BoardComment, type CommentAnchor } from '@/client/lib/api-client'
import { errorMessage, errorText, formatDate, input, muted, primaryButton, secondaryButton, textButton } from '@/client/lib/ui'
import { SidePanel } from './SidePanel'

const NEW = 'new'

const initials = (name: string) => name.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase()

/** A comment on an element moves with it. If the element is gone, the comment stays where it was. */
function scenePoint(anchor: CommentAnchor | BoardComment, excalidraw: ExcalidrawImperativeAPI) {
  const element = anchor.elementId && excalidraw.getSceneElements().find((el) => el.id === anchor.elementId)
  return element ? { x: element.x + (anchor.dx ?? 0), y: element.y + (anchor.dy ?? 0) } : { x: anchor.x ?? 0, y: anchor.y ?? 0 }
}

function Composer({ placeholder, submitLabel, autoFocus, onSubmit, onCancel }: {
  placeholder: string
  submitLabel: string
  autoFocus?: boolean
  onSubmit: (body: string) => Promise<void>
  onCancel?: () => void
}) {
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e?: FormEvent) {
    e?.preventDefault()
    if (!body.trim() || busy) return
    setBusy(true)
    try {
      await onSubmit(body)
      setBody('')
    } catch {
      // The panel shows the error. Keep the text so nothing is lost.
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <textarea
        className={`${input} resize-y`}
        rows={2}
        value={body}
        maxLength={5000}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit()
          if (e.key === 'Escape') onCancel?.()
        }}
      />
      <div className="flex gap-2">
        <button className={primaryButton} disabled={busy || !body.trim()}>{submitLabel}</button>
        {onCancel && <button type="button" className={secondaryButton} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  )
}

export function Comments({ drawingId, excalidraw, commentsRev, me, isOwner, open, onOpen, onClose, onCount }: {
  drawingId: string
  excalidraw: ExcalidrawImperativeAPI
  /** Goes up when someone changes a comment */
  commentsRev: number
  me: string
  isOwner: boolean
  open: boolean
  onOpen: () => void
  onClose: () => void
  onCount: (openThreads: number) => void
}) {
  const [comments, setComments] = useState<BoardComment[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [placing, setPlacing] = useState(false)
  const [draft, setDraft] = useState<CommentAnchor | null>(null)
  const [showResolved, setShowResolved] = useState(false)
  const [error, setError] = useState('')
  const [pins, setPins] = useState<Record<string, { left: number; top: number }>>({})
  const overlay = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    const { comments } = await api.comments.list(drawingId)
    setComments(comments)
  }, [drawingId])

  useEffect(() => {
    load().catch((err) => setError(errorMessage(err)))
  }, [load, commentsRev])

  const threads = useMemo(() => comments.filter((c) => !c.parentId), [comments])
  const openThreads = useMemo(() => threads.filter((c) => !c.resolvedAt), [threads])
  const listed = showResolved ? threads.filter((c) => c.resolvedAt) : openThreads
  useEffect(() => onCount(openThreads.length), [openThreads.length, onCount])

  // Keep the pins on their place while the canvas scrolls, zooms or changes
  useEffect(() => {
    const place = () => {
      const { scrollX, scrollY, zoom } = excalidraw.getAppState()
      const next = Object.fromEntries(
        [...openThreads.map((c) => [c.id, c] as const), ...(draft ? [[NEW, draft] as const] : [])].map(([id, anchor]) => {
          const point = scenePoint(anchor, excalidraw)
          return [id, { left: (point.x + scrollX) * zoom.value, top: (point.y + scrollY) * zoom.value }]
        }),
      )
      setPins((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    }
    place()
    return excalidraw.onChange(place)
  }, [excalidraw, openThreads, draft])

  useEffect(() => {
    if (!placing) return
    const cancel = (e: KeyboardEvent) => e.key === 'Escape' && setPlacing(false)
    window.addEventListener('keydown', cancel)
    return () => window.removeEventListener('keydown', cancel)
  }, [placing])

  useEffect(() => {
    if (open) return
    setPlacing(false)
    setDraft(null)
    setSelected(null)
  }, [open])

  function handlePlace(e: React.MouseEvent) {
    const box = overlay.current!.getBoundingClientRect()
    const { scrollX, scrollY, zoom } = excalidraw.getAppState()
    const x = (e.clientX - box.left) / zoom.value - scrollX
    const y = (e.clientY - box.top) / zoom.value - scrollY
    const element = [...excalidraw.getSceneElements()].reverse().find((el) => x >= el.x && x <= el.x + el.width && y >= el.y && y <= el.y + el.height)
    setDraft(element ? { x, y, elementId: element.id, dx: x - element.x, dy: y - element.y } : { x, y })
    setPlacing(false)
    setSelected(null)
  }

  function show(comment: BoardComment) {
    setSelected(comment.id)
    const { width, height, zoom } = excalidraw.getAppState()
    const point = scenePoint(comment, excalidraw)
    excalidraw.updateScene({ appState: { scrollX: width / 2 / zoom.value - point.x, scrollY: height / 2 / zoom.value - point.y } })
  }

  async function run(action: () => Promise<unknown>) {
    setError('')
    try {
      await action()
      await load()
    } catch (err) {
      setError(errorMessage(err))
      throw err
    }
  }
  const quietly = (action: () => Promise<unknown>) => void run(action).catch(() => {})

  const pin = (id: string, label: string, text: string, onClick?: () => void) =>
    pins[id] && (
      <button
        key={id}
        style={pins[id]}
        onClick={onClick}
        aria-label={label}
        title={label}
        className={`pointer-events-auto absolute flex h-7 w-7 -translate-y-full items-center justify-center rounded-full rounded-bl-none border-2 border-white text-[11px] font-semibold text-white shadow outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${selected === id || id === NEW ? 'bg-blue-700' : 'bg-zinc-700'}`}
      >
        {text}
      </button>
    )

  return (
    <>
      <div ref={overlay} className="pointer-events-none absolute inset-0 z-[2] overflow-hidden">
        {openThreads.map((c) => pin(c.id, `Comment by ${c.authorName}: ${c.body.slice(0, 80)}`, initials(c.authorName), () => (setSelected(c.id), setShowResolved(false), onOpen())))}
        {draft && pin(NEW, 'New comment', '+')}
      </div>
      {placing && (
        <div className="absolute inset-0 z-10 cursor-crosshair" onClick={handlePlace}>
          <p className="absolute left-1/2 top-4 -translate-x-1/2 rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white dark:bg-zinc-100 dark:text-zinc-900">
            Click where the comment should go. Press Esc to cancel.
          </p>
        </div>
      )}
      {open && (
        <SidePanel title="Comments" onClose={onClose}>
          <div className="space-y-3 border-b border-zinc-200 p-4 dark:border-zinc-800">
            {draft ? (
              <Composer
                autoFocus
                placeholder="Write a comment"
                submitLabel="Comment"
                onCancel={() => setDraft(null)}
                onSubmit={async (body) => {
                  await run(() => api.comments.add(drawingId, { body, ...draft }))
                  setDraft(null)
                }}
              />
            ) : (
              <div className="flex items-center justify-between">
                <button className={`flex items-center gap-1.5 ${secondaryButton}`} onClick={() => setPlacing(true)}>
                  <MessageSquarePlus size={15} /> Add comment
                </button>
                <button className={textButton} onClick={() => setShowResolved((s) => !s)}>{showResolved ? 'Show open' : 'Show resolved'}</button>
              </div>
            )}
            {error && <p role="alert" className={errorText}>{error}</p>}
          </div>
          {listed.length === 0 && !draft && <p className={`p-4 text-sm ${muted}`}>{showResolved ? 'No resolved comments.' : 'No open comments.'}</p>}
          <ul>
            {listed.map((thread) => (
              <li
                key={thread.id}
                className={`space-y-3 border-b border-zinc-200 p-4 dark:border-zinc-800 ${selected === thread.id ? 'bg-blue-50 dark:bg-blue-950/40' : ''}`}
              >
                {[thread, ...comments.filter((c) => c.parentId === thread.id)].map((c) => (
                  <div key={c.id} className={`text-sm ${c.parentId ? 'border-l-2 border-zinc-200 pl-3 dark:border-zinc-700' : ''}`}>
                    <p className={`text-xs ${muted}`}>
                      <span className="font-medium text-zinc-900 dark:text-zinc-100">{c.authorName}</span> {formatDate(c.createdAt)}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words text-zinc-900 dark:text-zinc-100">{c.body}</p>
                    <div className="mt-1 flex gap-3">
                      {!c.parentId && !c.resolvedAt && <button className={textButton} onClick={() => show(c)}>Show on board</button>}
                      {!c.parentId && (
                        <button className={textButton} onClick={() => quietly(() => api.comments.resolve(drawingId, c.id, !c.resolvedAt))}>
                          {c.resolvedAt ? 'Reopen' : 'Resolve'}
                        </button>
                      )}
                      {(c.authorId === me || isOwner) && (
                        <button
                          className={textButton}
                          onClick={() => confirm(c.parentId ? 'Delete this reply?' : 'Delete this comment and its replies?') && quietly(() => api.comments.delete(drawingId, c.id))}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {selected === thread.id && !thread.resolvedAt ? (
                  <Composer placeholder="Reply" submitLabel="Reply" onSubmit={(body) => run(() => api.comments.add(drawingId, { body, parentId: thread.id }))} />
                ) : (
                  !thread.resolvedAt && <button className={textButton} onClick={() => setSelected(thread.id)}>Reply</button>
                )}
              </li>
            ))}
          </ul>
        </SidePanel>
      )}
    </>
  )
}
