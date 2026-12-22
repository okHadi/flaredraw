import { useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { AccountForm, signInAndGo } from '@/client/components/AccountForm'
import { FullPageMessage } from '@/client/components/FullPageMessage'
import { api } from '@/client/lib/api-client'

/** Only paths on this site, so a crafted link cannot send people elsewhere after they sign in. */
function safePath(next: string | null) {
  if (!next) return '/'
  const url = new URL(next, window.location.origin)
  return url.origin === window.location.origin ? url.pathname + url.search : '/'
}

export function LoginPage() {
  const [params] = useSearchParams()
  const next = safePath(params.get('next'))
  const [page, setPage] = useState<'loading' | 'setup' | 'form'>('loading')

  // Somebody who is signed in already goes straight on. Checked again when they come back to this
  // tab, because they may have signed in in another one.
  useEffect(() => {
    const check = () =>
      api.join.status().then(
        ({ needsSetup, signedIn }) => {
          if (signedIn) window.location.replace(next) // a full page load, like after signing in
          else setPage(needsSetup ? 'setup' : 'form')
        },
        () => setPage('form'),
      )
    const onVisible = () => void (document.hidden || check())
    void check()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [next])

  if (page === 'loading') return <FullPageMessage>Loading...</FullPageMessage>
  if (page === 'setup') return <Navigate to="/setup" replace />
  return (
    <AccountForm
      title="Boards"
      intro="Sign in with your work email"
      fields={[
        { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' },
        { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' },
      ]}
      submitLabel="Sign in"
      busyLabel="Signing in..."
      onSubmit={(v) => signInAndGo(v.email, v.password, next)}
    />
  )
}
