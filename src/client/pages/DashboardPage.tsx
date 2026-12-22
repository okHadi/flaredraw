import { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Globe, Settings, Trash2, Users } from 'lucide-react'
import { api, type BoardListItem } from '@/client/lib/api-client'
import { signOut, useSession } from '@/client/lib/auth'
import { BoardSize } from '@/client/components/BoardSize'
import { useThemeContext } from '@/client/components/ThemeProvider'
import { errorMessage, errorText, formatDate, heading, muted, primaryButton, secondaryButton } from '@/client/lib/ui'

const themeIcons: Record<string, string> = {
  light: '\u2600\uFE0F',  // sun
  dark: '\uD83C\uDF19',    // moon
  system: '\uD83D\uDCBB',  // laptop
}

function BoardCard({ board, mine, onDelete }: { board: BoardListItem; mine: boolean; onDelete: () => void }) {
  const title = board.title || 'Untitled'
  return (
    <li className="group relative rounded-lg border border-zinc-200 bg-white p-4 transition-shadow focus-within:ring-2 focus-within:ring-blue-500 hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-3 flex h-32 items-center justify-center rounded-md bg-zinc-100 text-lg text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
        {board.elementCount ?? 0} elements
      </div>
      <h3 className="truncate font-medium text-zinc-900 dark:text-zinc-100">
        {/* The link covers the card */}
        <Link to={`/draw/${board.id}`} className="outline-none after:absolute after:inset-0">{title}</Link>
      </h3>
      <p className={`mt-1 text-xs ${muted}`}>{formatDate(board.lastModified)}{!mine && `, by ${board.ownerName}`}</p>
      <p className="mt-1 text-xs"><BoardSize bytes={board.size} /></p>
      {mine && (
        <div className={`mt-2 flex h-6 items-center justify-between text-xs ${muted}`}>
          <span className="flex items-center gap-3">
            {board.isPublic && <span className="flex items-center gap-1"><Globe size={13} /> Public link</span>}
            {board.orgRole && <span className="flex items-center gap-1"><Users size={13} /> Whole team</span>}
          </span>
          <button
            onClick={onDelete}
            className="relative z-10 rounded p-1 opacity-0 outline-none transition-opacity hover:text-red-600 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-blue-500 group-hover:opacity-100 pointer-coarse:opacity-100"
            aria-label={`Delete ${title}`}
          >
            <Trash2 size={16} />
          </button>
        </div>
      )}
    </li>
  )
}

export function DashboardPage() {
  const [boards, setBoards] = useState<BoardListItem[] | null>(null)
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const { data: session } = useSession()
  const { theme, cycleTheme } = useThemeContext()

  useEffect(() => {
    api.drawings.list().then((data) => setBoards(data.drawings), (err) => setError(errorMessage(err)))
  }, [])

  async function handleNew() {
    try {
      const { id } = await api.drawings.create()
      navigate(`/draw/${id}`)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  async function handleDelete(board: BoardListItem) {
    if (!confirm(`Delete "${board.title || 'Untitled'}"? Its version history and comments are deleted too.`)) return
    try {
      await api.drawings.delete(board.id)
      setBoards((prev) => prev && prev.filter((d) => d.id !== board.id))
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  function handleLogout() {
    signOut().then(() => {
      window.location.href = '/login'
    })
  }

  const mine = boards?.filter((b) => b.userId === session?.user.id) ?? []
  const shared = boards?.filter((b) => b.userId !== session?.user.id) ?? []
  const section = (title: string, items: BoardListItem[], isMine: boolean) =>
    items.length > 0 && (
      <section className="space-y-4">
        <h2 className={heading}>{title}</h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((b) => <BoardCard key={b.id} board={b} mine={isMine} onDelete={() => void handleDelete(b)} />)}
        </ul>
      </section>
    )

  return (
    <div className="min-h-full bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-6 py-4">
          <h1 className={`text-xl ${heading}`}>Boards</h1>
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => void handleNew()} className={primaryButton}>New board</button>
            <Link to="/team" className={`flex items-center gap-1.5 ${secondaryButton}`}><Users size={15} /> Team</Link>
            <button onClick={cycleTheme} className={secondaryButton} title={`Theme: ${theme}`} aria-label={`Theme: ${theme}`}>{themeIcons[theme]}</button>
            <Link to="/settings" className={secondaryButton} title="Settings" aria-label="Settings"><Settings size={18} /></Link>
            <button onClick={handleLogout} className={secondaryButton}>Sign out</button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-10 px-6 py-8">
        {error && <p role="alert" className={errorText}>{error}</p>}
        {!boards && !error && <p className={`text-center text-sm ${muted}`}>Loading boards...</p>}
        {boards?.length === 0 && <p className={`py-20 text-center ${muted}`}>No boards yet. Press "New board" to start.</p>}
        {section('My boards', mine, true)}
        {section('Shared with me', shared, false)}
      </main>
    </div>
  )
}
