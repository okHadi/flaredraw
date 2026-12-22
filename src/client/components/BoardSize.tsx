import { muted } from '@/client/lib/ui'

const LIMIT = 2_000_000 // D1 stores at most 2 MB per board

/** How much of the 2 MB a board uses, for example "0.5 / 2.0 MB used". */
export function BoardSize({ bytes, className = '' }: { bytes: number; className?: string }) {
  const mb = bytes / 1_000_000
  const share = bytes / LIMIT
  const color = share >= 0.95 ? 'font-medium text-red-600 dark:text-red-400' : share >= 0.8 ? 'font-medium text-amber-700 dark:text-amber-400' : muted
  return (
    <span className={`whitespace-nowrap tabular-nums ${color} ${className}`} title="Images take the most space. At 2 MB the board stops saving new changes.">
      {mb > 0 && mb < 0.1 ? 'under 0.1' : mb.toFixed(1)} / 2.0 MB used
    </span>
  )
}
