import { useState, type FormEvent, type ReactNode } from 'react'
import { signIn } from '@/client/lib/auth'
import { errorMessage, errorText, input, muted, primaryButton } from '@/client/lib/ui'

export type Field = { name: string; label: string; type?: string; autoComplete?: string; value?: string; hint?: string; minLength?: number }

/** The centered card used by sign in, first-run setup and invite links. */
export function AccountForm({ title, intro, fields, submitLabel, busyLabel, onSubmit }: {
  title: string
  intro: ReactNode
  fields: Field[]
  submitLabel: string
  busyLabel: string
  onSubmit: (values: Record<string, string>) => Promise<void>
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const values = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
    setBusy(true)
    setError('')
    try {
      await onSubmit(values)
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-zinc-50 p-4 dark:bg-zinc-950">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm space-y-4 rounded-lg border border-zinc-200 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="space-y-1 text-center">
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-100">{title}</h1>
          <p className={`text-sm ${muted}`}>{intro}</p>
        </div>
        {fields.map((f) => (
          <label key={f.name} className="block space-y-1 text-sm text-zinc-700 dark:text-zinc-300">
            <span>{f.label}</span>
            <input
              className={`${input} read-only:bg-zinc-100 dark:read-only:bg-zinc-950`}
              name={f.name}
              type={f.type ?? 'text'}
              autoComplete={f.autoComplete}
              defaultValue={f.value}
              readOnly={f.value !== undefined}
              minLength={f.minLength}
              required
            />
            {f.hint && <span className={`block text-xs ${muted}`}>{f.hint}</span>}
          </label>
        ))}
        {error && <p role="alert" className={errorText}>{error}</p>}
        <button type="submit" disabled={busy} className={`w-full ${primaryButton}`}>{busy ? busyLabel : submitLabel}</button>
      </form>
    </div>
  )
}

export const newPasswordField: Field = {
  name: 'password',
  label: 'Password',
  type: 'password',
  autoComplete: 'new-password',
  minLength: 12,
  hint: 'At least 12 characters',
}

/** Full page load after signing in, so nothing from the signed-out state stays in memory. */
export async function signInAndGo(email: string, password: string, to = '/') {
  const res = await signIn.email({ email, password })
  if (res.error) throw new Error(res.error.status === 429 ? 'Too many tries. Wait a minute and try again.' : 'Wrong email or password.')
  window.location.href = to
}
