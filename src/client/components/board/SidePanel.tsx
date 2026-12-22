import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { heading, iconButton } from '@/client/lib/ui'

export function SidePanel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <aside
      aria-label={title}
      className="absolute inset-y-0 right-0 z-20 flex w-80 max-w-full flex-col border-l border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
        <h2 className={`text-sm ${heading}`}>{title}</h2>
        <button onClick={onClose} className={iconButton} aria-label={`Close ${title.toLowerCase()}`}>
          <X size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  )
}
