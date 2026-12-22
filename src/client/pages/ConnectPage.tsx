import { useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { FullPageMessage } from '@/client/components/FullPageMessage'
import { api, type ConnectRequest } from '@/client/lib/api-client'
import { signOut, useSession } from '@/client/lib/auth'
import { errorMessage, errorText, heading, muted, primaryButton, secondaryButton, textButton } from '@/client/lib/ui'

/** Where an AI app sends the user to ask for access to their boards. */
export function ConnectPage() {
  const { pathname, search } = useLocation()
  const { data: session, isPending } = useSession()
  const [request, setRequest] = useState<ConnectRequest | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')

  const userId = session?.user.id
  useEffect(() => {
    if (userId) api.connections.getRequest(search).then(setRequest, (err) => setError(errorMessage(err)))
  }, [userId, search])

  if (isPending) return <FullPageMessage>Loading...</FullPageMessage>
  if (!session) return <Navigate to={`/login?next=${encodeURIComponent(pathname + search)}`} replace />
  if (done) return <FullPageMessage><p role="status">{done}</p></FullPageMessage>
  if (!request) return <FullPageMessage>{error ? <p role="alert" className={errorText}>{error}</p> : 'Loading...'}</FullPageMessage>

  const { appName, host, email } = request

  async function answer(allow: boolean) {
    setBusy(true)
    setError('')
    try {
      const { redirect } = await api.connections.answer(Object.fromEntries(new URLSearchParams(search)), allow)
      window.location.href = redirect
      // A website replaces this page. An app on the computer may leave it open.
      setDone(allow ? `Boards is handing over to ${appName}. You can close this tab.` : `${appName} was not connected. You can close this tab.`)
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-zinc-50 p-4 dark:bg-zinc-950">
      <main className={`w-full max-w-md space-y-5 rounded-lg border border-zinc-200 bg-white p-8 text-sm shadow-sm dark:border-zinc-800 dark:bg-zinc-900 ${muted}`}>
        <h1 className={`break-words text-xl ${heading}`}>Connect {appName} to Boards?</h1>
        <div className="space-y-2">
          <p>{appName} will be able to do what you can do with boards:</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>see your boards and the ones shared with you</li>
            <li>create, change and delete boards</li>
            <li>make your boards public</li>
          </ul>
          <p>It cannot manage the team or see your password.</p>
        </div>
        <p className="rounded-md bg-zinc-100 px-3 py-2 dark:bg-zinc-800">
          {host
            ? <>After this you go to <strong className={`break-all ${heading}`}>{host}</strong>. Press Allow only if you know this website and you started this yourself.</>
            : <>The request comes from <strong className={heading}>an app on this computer</strong>. Press Allow only if you started this yourself.</>}
        </p>
        {error && <p role="alert" className={errorText}>{error}</p>}
        <div className="flex gap-2">
          <button type="button" className={`flex-1 ${secondaryButton}`} disabled={busy} onClick={() => answer(false)}>Cancel</button>
          <button type="button" className={`flex-1 ${primaryButton}`} disabled={busy} onClick={() => answer(true)}>Allow</button>
        </div>
        <p className="text-xs">
          Signed in as {email}.{' '}
          <button type="button" className={textButton} onClick={() => signOut()}>Use another account</button>
        </p>
      </main>
    </div>
  )
}
