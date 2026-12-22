import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AccountForm, newPasswordField, signInAndGo } from '@/client/components/AccountForm'
import { FullPageMessage } from '@/client/components/FullPageMessage'
import { api } from '@/client/lib/api-client'
import { errorMessage, secondaryButton } from '@/client/lib/ui'

export function InvitePage() {
  const { token = '' } = useParams<{ token: string }>()
  const [invite, setInvite] = useState<{ email: string; inviterName: string; orgName: string } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api.join.getInvite(token).then(setInvite, (err) => setError(errorMessage(err)))
  }, [token])

  if (error) {
    return (
      <FullPageMessage>
        <p>{error}</p>
        <Link to="/login" className={secondaryButton}>Go to sign in</Link>
      </FullPageMessage>
    )
  }
  if (!invite) return <FullPageMessage>Loading...</FullPageMessage>
  return (
    <AccountForm
      title={`Join ${invite.orgName}`}
      intro={`${invite.inviterName} invited you. Enter your name and choose a password.`}
      fields={[
        { name: 'email', label: 'Email', type: 'email', autoComplete: 'username', value: invite.email },
        { name: 'name', label: 'Your name', autoComplete: 'name' },
        newPasswordField,
      ]}
      submitLabel="Join"
      busyLabel="Joining..."
      onSubmit={async (v) => {
        const { email, boardId } = await api.join.acceptInvite(token, { name: v.name, password: v.password })
        await signInAndGo(email, v.password, boardId ? `/draw/${boardId}` : '/')
      }}
    />
  )
}
