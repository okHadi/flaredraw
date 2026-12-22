/**
 * The apps that ask to connect. An app registers itself (RFC 7591) and gets a client id that holds its
 * details. Registration is open to anyone, so a stored row would prove nothing more.
 *
 * The newer way, where the client id is a web address that Boards has to fetch, is left out on purpose:
 * chatgpt.com answers Workers with 403, so Codex and ChatGPT could not connect. Apps that see it is
 * not offered use registration.
 */
export type OAuthClient = { name: string; redirectUris: string[] }

const REGISTERED = 'app.'
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']
/** Schemes a browser runs or opens itself. Any other scheme belongs to an installed app, such as cursor: */
const UNSAFE_SCHEMES = ['http:', 'javascript:', 'data:', 'blob:', 'file:', 'about:', 'vbscript:', 'view-source:', 'filesystem:']

const isLoopback = (url: URL) => url.protocol === 'http:' && LOOPBACK.includes(url.hostname)

export function isSafeRedirect(uri: string): boolean {
  const url = URL.canParse(uri) && new URL(uri)
  return !!url && !url.hash && (isLoopback(url) || !UNSAFE_SCHEMES.includes(url.protocol))
}

/** Exact match, except that an app on the user's computer may listen on any port (RFC 8252, section 7.3). */
export function redirectAllowed(client: OAuthClient, asked: string): boolean {
  if (!isSafeRedirect(asked)) return false
  if (client.redirectUris.includes(asked)) return true
  const url = new URL(asked)
  return isLoopback(url) && client.redirectUris.some((uri) => {
    const known = URL.canParse(uri) && new URL(uri)
    return known && isLoopback(known) && known.hostname === url.hostname && known.pathname === url.pathname && known.search === url.search
  })
}

/** Where the user goes after they decide: a website, or null for an app on their own computer. */
export function redirectHost(uri: string): string | null {
  const url = new URL(uri)
  return url.protocol === 'https:' ? url.host : null
}

function parseClient(value: unknown): OAuthClient | null {
  const { client_name: name, redirect_uris: uris } = (value ?? {}) as Record<string, unknown>
  if (!Array.isArray(uris) || !uris.length || uris.length > 20 || !uris.every((u) => typeof u === 'string')) return null
  return { name: (typeof name === 'string' && name.trim().slice(0, 80)) || 'An app without a name', redirectUris: uris }
}

/** Returns the new client id, or null when the details are not acceptable. */
export function registerClient(body: unknown): string | null {
  const client = parseClient(body)
  if (!client || !client.redirectUris.every(isSafeRedirect)) return null
  const id = REGISTERED + Buffer.from(JSON.stringify({ client_name: client.name, redirect_uris: client.redirectUris })).toString('base64url')
  return id.length <= 4000 ? id : null
}

export function findClient(clientId: string): OAuthClient | null {
  if (!clientId.startsWith(REGISTERED)) return null
  try {
    return parseClient(JSON.parse(Buffer.from(clientId.slice(REGISTERED.length), 'base64url').toString()))
  } catch {
    return null
  }
}
