import { useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { AccountForm, signInAndGo } from '@/client/components/AccountForm'
import { api } from '@/client/lib/api-client'

/** Only paths on this site, so a crafted link cannot send people elsewhere after they sign in. */
function safePath(next: string | null) {
  if (!next) return '/'
  const url = new URL(next, window.location.origin)
  return url.origin === window.location.origin ? url.pathname + url.search : '/'
}

export function LoginPage() {
  const [params] = useSearchParams()
  const [needsSetup, setNeedsSetup] = useState(false)

  useEffect(() => {
    api.join.status().then((s) => setNeedsSetup(s.needsSetup), () => {})
  }, [])

  if (needsSetup) return <Navigate to="/setup" replace />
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
      onSubmit={(v) => signInAndGo(v.email, v.password, safePath(params.get('next')))}
    />
  )
}
