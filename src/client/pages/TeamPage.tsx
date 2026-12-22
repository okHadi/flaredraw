import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { api, type Org } from '@/client/lib/api-client'
import { errorMessage, errorText, formatDate, heading, iconButton, input, muted, primaryButton, secondaryButton, select, textButton } from '@/client/lib/ui'

const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', member: 'Member' }
const list = 'divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900'

export function TeamPage() {
  const [org, setOrg] = useState<Org | null>(null)
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'admin' | 'member'>('member')
  const [invite, setInvite] = useState<{ link: string; email: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [name, setName] = useState<string | null>(null)

  const load = useCallback(() => api.org.get().then(setOrg, (err) => setError(errorMessage(err))), [])
  useEffect(() => void load(), [load])

  async function run(action: () => Promise<unknown>) {
    setError('')
    try {
      await action()
    } catch (err) {
      setError(errorMessage(err))
    }
    await load()
  }

  const createInvite = (toEmail: string, toRole: 'admin' | 'member') =>
    run(async () => {
      setInvite(await api.org.invite(toEmail, toRole))
      setCopied(false)
      setEmail('')
    })

  const isOwner = org?.me.role === 'owner'
  const isAdmin = isOwner || org?.me.role === 'admin'

  return (
    <div className="min-h-full bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-6 py-4">
          <Link to="/" className={iconButton} aria-label="All boards"><ArrowLeft size={20} /></Link>
          <h1 className={`text-xl ${heading}`}>{org ? org.name : 'Team'}</h1>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-8 px-6 py-8">
        {error && <p role="alert" className={errorText}>{error}</p>}
        {!org && !error && <p className={`text-sm ${muted}`}>Loading...</p>}

        {org && isAdmin && (
          <section className="space-y-3">
            <h2 className={heading}>Invite a person</h2>
            <p className={`text-sm ${muted}`}>You get a link to send them yourself. It works once, for that email, for 7 days.</p>
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e: FormEvent) => {
                e.preventDefault()
                void createInvite(email, role)
              }}
            >
              <div className="min-w-56 flex-1">
                <input className={input} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" aria-label="Email" />
              </div>
              {isOwner && (
                <select className={select} value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'member')} aria-label="Role">
                  <option value="member">Member</option>
                  <option value="admin">Admin (can invite and remove people)</option>
                </select>
              )}
              <button className={primaryButton}>Create invite link</button>
            </form>
            {invite && (
              <div className="space-y-2 rounded-lg border border-green-300 bg-green-50 p-4 text-sm text-green-900 dark:border-green-900 dark:bg-green-950 dark:text-green-100">
                <p>Send this link to {invite.email}. Copy it now, because it is shown only once.</p>
                <div className="flex gap-2">
                  <input className={`${input} font-mono text-xs`} readOnly value={invite.link} aria-label="Invite link" onFocus={(e) => e.target.select()} />
                  <button className={primaryButton} onClick={() => void navigator.clipboard.writeText(invite.link).then(() => setCopied(true))}>
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {org && org.invites.length > 0 && (
          <section className="space-y-3">
            <h2 className={heading}>Waiting to join</h2>
            <ul className={list}>
              {org.invites.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate text-zinc-900 dark:text-zinc-100">{i.email}</p>
                    <p className={`text-xs ${muted}`}>
                      {Date.parse(i.expiresAt) < Date.now() ? 'Link expired' : `Link works until ${formatDate(i.expiresAt)}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-4">
                    {(isOwner || i.role === 'member') && (
                      <button className={textButton} onClick={() => void createInvite(i.email, i.role === 'admin' ? 'admin' : 'member')}>New link</button>
                    )}
                    <button className={textButton} onClick={() => void run(() => api.org.deleteInvite(i.id))}>Cancel invite</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {org && (
          <section className="space-y-3">
            <h2 className={heading}>People</h2>
            <ul className={list}>
              {org.members.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-zinc-900 dark:text-zinc-100">{m.name}{m.id === org.me.id && ' (you)'}</p>
                    <p className={`truncate text-xs ${muted}`}>{m.email}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-4">
                    {isOwner && m.role !== 'owner' ? (
                      <select className={select} value={m.role} aria-label={`Role of ${m.name}`} onChange={(e) => void run(() => api.org.setRole(m.id, e.target.value as 'admin' | 'member'))}>
                        <option value="member">Member</option>
                        <option value="admin">Admin</option>
                      </select>
                    ) : (
                      <span className={muted}>{ROLE_LABEL[m.role]}</span>
                    )}
                    {m.role !== 'owner' && m.id !== org.me.id && (isOwner || (isAdmin && m.role === 'member')) && (
                      <button
                        className={textButton}
                        onClick={() =>
                          confirm(`Remove ${m.name}? They are signed out right away. The owner of ${org.name} takes over their boards, including private ones.`) &&
                          void run(() => api.org.removeMember(m.id))
                        }
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {org && isAdmin && (
          <section className="space-y-3">
            <h2 className={heading}>Organization name</h2>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (name) void run(() => api.org.rename(name)).then(() => setName(null))
              }}
            >
              <input className={input} value={name ?? org.name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-label="Organization name" />
              <button className={secondaryButton} disabled={!name?.trim() || name === org.name}>Save</button>
            </form>
          </section>
        )}
      </main>
    </div>
  )
}
