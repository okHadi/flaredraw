import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { AccountForm, newPasswordField, signInAndGo } from '@/client/components/AccountForm'
import { FullPageMessage } from '@/client/components/FullPageMessage'
import { api } from '@/client/lib/api-client'

/** First run: the first person creates the organization and becomes its owner. */
export function SetupPage() {
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null)

  useEffect(() => {
    api.join.status().then((s) => setNeedsSetup(s.needsSetup), () => setNeedsSetup(false))
  }, [])

  if (needsSetup === null) return <FullPageMessage>Loading...</FullPageMessage>
  if (!needsSetup) return <Navigate to="/login" replace />
  return (
    <AccountForm
      title="Set up Boards"
      intro="Create your organization and your own account. You can invite your team after this."
      fields={[
        { name: 'orgName', label: 'Organization name', autoComplete: 'organization' },
        { name: 'name', label: 'Your name', autoComplete: 'name' },
        { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' },
        newPasswordField,
      ]}
      submitLabel="Create organization"
      busyLabel="Creating..."
      onSubmit={async (v) => {
        const { email } = await api.join.setup({ orgName: v.orgName, name: v.name, email: v.email, password: v.password })
        await signInAndGo(email, v.password)
      }}
    />
  )
}
