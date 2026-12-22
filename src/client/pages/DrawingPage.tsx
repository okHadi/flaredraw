import { useEffect, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { Board } from '@/client/components/board/Board'
import { FullPageMessage } from '@/client/components/FullPageMessage'
import { api, ApiError, type BoardInfo, type DrawingContent } from '@/client/lib/api-client'
import { errorMessage, secondaryButton } from '@/client/lib/ui'

type Loaded = { info: BoardInfo; content: DrawingContent; rev: number }

export function DrawingPage() {
  const { id = '' } = useParams<{ id: string }>()
  const [board, setBoard] = useState<Loaded | null>(null)
  const [error, setError] = useState<{ message: string; signIn: boolean } | null>(null)

  useEffect(() => {
    let cancelled = false
    setBoard(null)
    setError(null)
    Promise.all([api.drawings.get(id), api.drawings.getContent(id)]).then(
      ([info, loaded]) => !cancelled && setBoard({ info, ...loaded }),
      (err) => !cancelled && setError({ message: errorMessage(err), signIn: err instanceof ApiError && err.status === 401 }),
    )
    return () => {
      cancelled = true
    }
  }, [id])

  if (error?.signIn) return <Navigate to={`/login?next=${encodeURIComponent(`/draw/${id}`)}`} replace />
  if (error) {
    return (
      <FullPageMessage>
        <p>{error.message}</p>
        <Link to="/" className={secondaryButton}>Go to my boards</Link>
      </FullPageMessage>
    )
  }
  if (!board) return <FullPageMessage>Loading board...</FullPageMessage>
  return <Board key={id} {...board} onAccessLost={(message) => setError({ message, signIn: false })} />
}
