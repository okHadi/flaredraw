import type { ReactNode } from 'react'

export function FullPageMessage({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4 bg-zinc-50 p-6 text-center text-sm text-zinc-600 dark:bg-zinc-950 dark:text-zinc-400">
      {children}
    </div>
  )
}
