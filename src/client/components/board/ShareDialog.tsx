import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Globe, Users, X } from 'lucide-react'
import { api, type BoardAccess, type ShareRole } from '@/client/lib/api-client'
import { errorMessage, errorText, heading, iconButton, muted, primaryButton, secondaryButton, select } from '@/client/lib/ui'

function RoleOptions() {
  return (
    <>
      <option value="viewer">Can view</option>
      <option value="commenter">Can comment</option>
      <option value="editor">Can edit</option>
    </>
  )
}

export function ShareDialog({ drawingId, title, onClose, onPublic }: {
  drawingId: string
  title: string
  onClose: () => void
  /** Called after the public link is turned on, with the short link id */
  onPublic: (shareId: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [access, setAccess] = useState<BoardAccess | null>(null)
  const [error, setError] = useState('')
  const [person, setPerson] = useState('')
  const [role, setRole] = useState<ShareRole>('editor')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    api.access.get(drawingId).then(setAccess, (err) => setError(errorMessage(err)))
  }, [drawingId])

  async function change(action: () => Promise<unknown>) {
    setError('')
    try {
      await action()
    } catch (err) {
      setError(errorMessage(err))
    }
    // Show what the server has now, also when the change failed
    await api.access.get(drawingId).then(setAccess, () => {})
  }

  async function copyLink() {
    await navigator.clipboard.writeText(`${window.location.origin}/draw/${drawingId}`)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const added = access?.people.filter((p) => p.role) ?? []
  const others = access?.people.filter((p) => !p.role) ?? []

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && dialog.current.close()}
      aria-labelledby="share-title"
      className="m-auto w-full max-w-lg rounded-lg border border-zinc-200 bg-white p-0 shadow-lg backdrop:bg-black/40 dark:border-zinc-700 dark:bg-zinc-900"
    >
      <div className="space-y-5 p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id="share-title" className={`min-w-0 truncate text-lg ${heading}`}>Share "{title}"</h2>
          <button onClick={() => dialog.current?.close()} className={iconButton} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {error && <p role="alert" className={errorText}>{error}</p>}
        {!access && !error && <p className={`text-sm ${muted}`}>Loading...</p>}

        {access && (
          <>
            <section className="space-y-3">
              <h3 className={`text-sm ${heading}`}>People</h3>
              {access.people.length === 0 ? (
                <p className={`text-sm ${muted}`}>
                  You are the only person in {access.orgName}. <Link to="/team" className="underline">Invite your team</Link>
                </p>
              ) : (
                others.length > 0 && (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void change(() => api.access.setPerson(drawingId, person, role)).then(() => setPerson(''))
                    }}
                  >
                    <select className={`min-w-0 flex-1 ${select}`} value={person} onChange={(e) => setPerson(e.target.value)} aria-label="Teammate">
                      <option value="">Pick a teammate</option>
                      {others.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.email})</option>)}
                    </select>
                    <select className={select} value={role} onChange={(e) => setRole(e.target.value as ShareRole)} aria-label="Access for this teammate">
                      <RoleOptions />
                    </select>
                    <button className={primaryButton} disabled={!person}>Add</button>
                  </form>
                )
              )}
              <ul className="space-y-2">
                {added.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3">
                    <div className="min-w-0 text-sm">
                      <p className="truncate text-zinc-900 dark:text-zinc-100">{p.name}</p>
                      <p className={`truncate text-xs ${muted}`}>{p.email}</p>
                    </div>
                    <select
                      className={select}
                      value={p.role!}
                      aria-label={`Access for ${p.name}`}
                      onChange={(e) => void change(() => api.access.setPerson(drawingId, p.id, e.target.value === 'remove' ? null : (e.target.value as ShareRole)))}
                    >
                      <RoleOptions />
                      <option value="remove">Remove access</option>
                    </select>
                  </li>
                ))}
              </ul>
            </section>

            <section className="space-y-3">
              <h3 className={`text-sm ${heading}`}>Link access</h3>
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2 text-sm">
                  <Users size={16} className={`mt-0.5 shrink-0 ${muted}`} />
                  <div className="min-w-0">
                    <p className="truncate text-zinc-900 dark:text-zinc-100">Everyone in {access.orgName}</p>
                    <p className={`text-xs ${muted}`}>
                      {access.orgRole ? 'They also see this board in their list.' : 'Only the people added above can open it.'}
                    </p>
                  </div>
                </div>
                <select
                  className={select}
                  value={access.orgRole ?? ''}
                  aria-label={`Access for everyone in ${access.orgName}`}
                  onChange={(e) => void change(() => api.access.update(drawingId, { orgRole: (e.target.value || null) as ShareRole | null }))}
                >
                  <option value="">No access</option>
                  <RoleOptions />
                </select>
              </div>
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2 text-sm">
                  <Globe size={16} className={`mt-0.5 shrink-0 ${muted}`} />
                  <div>
                    <p className="text-zinc-900 dark:text-zinc-100">Anyone with the link</p>
                    <p className={`text-xs ${muted}`}>
                      {access.isPublic ? 'Public. People outside your team can view it without an account.' : 'Off. The link does not work for people outside your team.'}
                    </p>
                  </div>
                </div>
                <select
                  className={select}
                  value={access.isPublic ? 'viewer' : ''}
                  aria-label="Access for anyone with the link"
                  onChange={(e) =>
                    void change(async () => {
                      const { shareId } = await api.access.update(drawingId, { isPublic: !!e.target.value })
                      if (shareId) onPublic(shareId)
                    })
                  }
                >
                  <option value="">No access</option>
                  <option value="viewer">Can view</option>
                </select>
              </div>
            </section>
          </>
        )}

        <div className="flex justify-between">
          <button onClick={() => void copyLink()} className={secondaryButton}>{copied ? 'Link copied' : 'Copy link'}</button>
          <button onClick={() => dialog.current?.close()} className={primaryButton}>Done</button>
        </div>
      </div>
    </dialog>
  )
}
