import { useState } from 'react'
import { input, primaryButton } from '@/client/lib/ui'

/** A new invite link. The server cannot show it again, so the person has to copy it now. */
export function InviteLink({ link, children }: { link: string; children: React.ReactNode }) {
  const [copied, setCopied] = useState('')
  return (
    <div role="status" className="space-y-2 rounded-lg border border-green-300 bg-green-50 p-4 text-sm text-green-900 dark:border-green-900 dark:bg-green-950 dark:text-green-100">
      <p>{children} Copy it now, because it is shown only once.</p>
      <div className="flex gap-2">
        <input className={`${input} font-mono text-xs`} readOnly value={link} aria-label="Invite link" onFocus={(e) => e.target.select()} />
        <button type="button" className={`shrink-0 ${primaryButton}`} onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(link))}>
          {copied === link ? 'Copied' : 'Copy invite'}
        </button>
      </div>
    </div>
  )
}
