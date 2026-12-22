export const normalizeEmail = (email: unknown) => (typeof email === 'string' ? email.trim().toLowerCase() : '')

/** `allowed` is the ALLOWED_EMAIL_DOMAINS variable, for example "acme.com,acme.io". Empty means any domain. */
export function emailError(email: string, allowed: string | undefined): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Enter a valid email address.'
  const domains = (allowed ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean)
  if (domains.length && !domains.includes(email.split('@')[1])) {
    return `Only ${domains.map((d) => '@' + d).join(' and ')} emails can have an account here.`
  }
  return null
}
