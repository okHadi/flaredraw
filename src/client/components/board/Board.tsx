import '@excalidraw/excalidraw/index.css'
import { Excalidraw, exportToBlob } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { useCallback, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, History, MessageSquare } from 'lucide-react'
import { useBoardSync, type SaveStatus } from '@/client/hooks/useBoardSync'
import { api, type BoardInfo, type BoardState, type DrawingContent } from '@/client/lib/api-client'
import { useThemeContext } from '@/client/components/ThemeProvider'
import { iconButton, muted, primaryButton, secondaryButton } from '@/client/lib/ui'
import { BoardSize } from '@/client/components/BoardSize'
import { Comments } from './Comments'
import { HistoryPanel } from './HistoryPanel'
import { ShareDialog } from './ShareDialog'

const STATUS: Record<SaveStatus, { color: string; label: string }> = {
  saved: { color: 'bg-green-600', label: 'Saved' },
  saving: { color: 'bg-yellow-500', label: 'Saving...' },
  unsaved: { color: 'bg-zinc-400', label: 'Unsaved' },
  error: { color: 'bg-red-600', label: 'Not saved' },
}

const ROLE_LABEL = { viewer: 'View only', commenter: 'View and comment', editor: '', owner: '' }

/** Picture of the board for the /api/shares/:id/png address */
async function uploadSharePng(excalidraw: ExcalidrawImperativeAPI, shareId: string) {
  const blob = await exportToBlob({
    elements: excalidraw.getSceneElements(),
    appState: { ...excalidraw.getAppState(), exportWithDarkMode: false },
    files: excalidraw.getFiles(),
    mimeType: 'image/png',
  })
  await api.access.uploadPng(shareId, blob)
}

function TitleInput({ drawingId, title, onChange }: { drawingId: string; title: string; onChange: (title: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  function commit() {
    const next = draft?.trim()
    setDraft(null)
    if (!next || next === title) return
    onChange(next)
    api.drawings.updateTitle(drawingId, next).catch(() => onChange(title))
  }
  return (
    <input
      value={draft ?? title}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      aria-label="Board name"
      maxLength={200}
      className="min-w-0 max-w-md flex-1 truncate rounded border border-transparent bg-transparent px-2 py-1 text-sm font-medium text-zinc-900 outline-none hover:border-zinc-300 focus:border-blue-500 dark:text-zinc-100 dark:hover:border-zinc-700"
    />
  )
}

export function Board({ info, content, rev, onAccessLost }: {
  info: BoardInfo
  content: DrawingContent
  rev: number
  onAccessLost: (message: string) => void
}) {
  const drawingId = info.drawing.id
  const { resolved: theme } = useThemeContext()
  const [excalidraw, setExcalidraw] = useState<ExcalidrawImperativeAPI | null>(null)
  const [role, setRole] = useState(info.role)
  const [title, setTitle] = useState(info.drawing.title || 'Untitled')
  const [commentsRev, setCommentsRev] = useState(0)
  const [commentCount, setCommentCount] = useState(0)
  const [panel, setPanel] = useState<'comments' | 'history' | null>(null)
  const [sharing, setSharing] = useState(false)
  const [copied, setCopied] = useState(false)

  const canEdit = role === 'editor' || role === 'owner'
  const canComment = canEdit || role === 'commenter'

  const onState = useCallback((state: BoardState) => {
    setRole(state.role)
    setTitle(state.title || 'Untitled')
    setCommentsRev(state.commentsRev)
  }, [])
  const { handleChange, save, refresh, status, saveError, size } = useBoardSync({ drawingId, excalidraw, initialRev: rev, initialSize: info.drawing.size ?? 0, canEdit, onState, onAccessLost })

  const initialData = useMemo(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => ({ elements: content.elements, appState: content.appState, files: content.files, scrollToContent: true }) as any,
    [content],
  )

  async function copyLink() {
    await navigator.clipboard.writeText(window.location.href)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const toggle = (name: 'comments' | 'history') => setPanel((p) => (p === name ? null : name))

  return (
    <div className="flex h-dvh flex-col bg-white dark:bg-zinc-900">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-3 dark:border-zinc-800">
        {info.me && (
          <Link to="/" className={iconButton} aria-label="All boards" title="All boards">
            <ArrowLeft size={18} />
          </Link>
        )}
        {canEdit ? (
          <TitleInput drawingId={drawingId} title={title} onChange={setTitle} />
        ) : (
          <h1 className="min-w-0 flex-1 truncate px-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">{title}</h1>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {info.me && <BoardSize bytes={size} className="mr-1 hidden text-xs sm:inline" />}
          {canEdit ? (
            <span className={`flex items-center gap-1.5 text-xs ${muted}`} role="status" title={saveError}>
              <span className={`h-2 w-2 rounded-full ${STATUS[status].color}`} />
              <span className="hidden sm:inline">{status === 'error' && saveError ? saveError : STATUS[status].label}</span>
            </span>
          ) : (
            <span className={`text-xs ${muted}`}>{ROLE_LABEL[role]}</span>
          )}
          {canComment && (
            <button className={`flex items-center gap-1.5 ${secondaryButton}`} onClick={() => toggle('comments')} aria-expanded={panel === 'comments'} aria-label="Comments">
              <MessageSquare size={15} />
              <span className="hidden md:inline">Comments</span>
              {commentCount > 0 && <span className="tabular-nums">{commentCount}</span>}
            </button>
          )}
          {canEdit && (
            <button className={`flex items-center gap-1.5 ${secondaryButton}`} onClick={() => toggle('history')} aria-expanded={panel === 'history'} aria-label="Version history">
              <History size={15} />
              <span className="hidden md:inline">History</span>
            </button>
          )}
          {role === 'owner' ? (
            <button className={primaryButton} onClick={() => setSharing(true)}>Share</button>
          ) : (
            info.me && <button className={secondaryButton} onClick={() => void copyLink()}>{copied ? 'Link copied' : 'Copy link'}</button>
          )}
        </div>
      </header>

      {/* isolate keeps Excalidraw's own z-index values inside */}
      <main className="relative min-h-0 flex-1">
        <div className={`isolate h-full ${panel ? 'sm:mr-80' : ''}`}>
          <Excalidraw excalidrawAPI={setExcalidraw} initialData={initialData} viewModeEnabled={!canEdit} onChange={handleChange} theme={theme} />
        </div>
        {excalidraw && canComment && info.me && (
          <Comments
            drawingId={drawingId}
            excalidraw={excalidraw}
            commentsRev={commentsRev}
            me={info.me.id}
            isOwner={role === 'owner'}
            open={panel === 'comments'}
            onOpen={() => setPanel('comments')}
            onClose={() => setPanel(null)}
            onCount={setCommentCount}
          />
        )}
        {canEdit && panel === 'history' && (
          <HistoryPanel drawingId={drawingId} theme={theme} save={save} refresh={refresh} onClose={() => setPanel(null)} />
        )}
      </main>

      {sharing && (
        <ShareDialog
          drawingId={drawingId}
          title={title}
          onClose={() => setSharing(false)}
          onPublic={(shareId) => {
            // The picture is only for the PNG address, so the link itself works without it
            if (excalidraw) uploadSharePng(excalidraw, shareId).catch(() => {})
          }}
        />
      )}
    </div>
  )
}
