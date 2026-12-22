import '@excalidraw/excalidraw/index.css'
import { useState, useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { Excalidraw } from '@excalidraw/excalidraw'
import { FullPageMessage } from '@/client/components/FullPageMessage'
import { useThemeContext } from '@/client/components/ThemeProvider'
import { api, type DrawingContent } from '@/client/lib/api-client'
import { errorMessage } from '@/client/lib/ui'

/** Short public links (/s/...) from before boards had one link for everybody, and from the API. */
export function SharedDrawingPage() {
  const { shareId = '' } = useParams<{ shareId: string }>()
  const { resolved: theme } = useThemeContext()
  const [content, setContent] = useState<DrawingContent | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api.shares.getContent(shareId).then(setContent, (err) => setError(errorMessage(err)))
  }, [shareId])

  if (error) return <FullPageMessage>{error}</FullPageMessage>
  if (!content) return <FullPageMessage>Loading board...</FullPageMessage>
  return (
    <div className="h-dvh">
      <Excalidraw
        viewModeEnabled
        theme={theme}
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        initialData={{ elements: content.elements, appState: content.appState, files: content.files, scrollToContent: true } as any}
      />
    </div>
  )
}
