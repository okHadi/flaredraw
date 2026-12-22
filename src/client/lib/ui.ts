/** Class names shared by the pages and panels. */
const focus = 'outline-none focus-visible:ring-2 focus-visible:ring-blue-500'

export const primaryButton = `rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300 ${focus}`
export const secondaryButton = `rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 ${focus}`
export const textButton = `rounded text-xs font-medium text-zinc-600 underline-offset-2 hover:underline disabled:opacity-50 dark:text-zinc-400 ${focus}`
export const iconButton = `rounded p-1.5 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 ${focus}`
export const input = `w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder-zinc-500 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-400 ${focus}`
export const select = `rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm text-zinc-900 disabled:opacity-60 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100 ${focus}`
export const heading = 'font-semibold text-zinc-900 dark:text-zinc-100'
export const muted = 'text-zinc-600 dark:text-zinc-400'
export const errorText = 'text-sm text-red-600 dark:text-red-400'

export function formatDate(value: string | null) {
  if (!value) return 'Never'
  return new Date(value).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Try again.')
