// PBKDF2 through WebCrypto instead of better-auth's default scrypt, which runs in JS and
// goes past the 10 ms CPU limit of the Workers free plan.
const PBKDF2_ITERATIONS = 20000
export const MIN_PASSWORD_LENGTH = 12
export const MAX_PASSWORD_LENGTH = 128

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u))
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0))

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)
  return new Uint8Array(bits)
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS)
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  const [scheme, iter, salt, expected] = hash.split('$')
  if (scheme !== 'pbkdf2' || !iter || !salt || !expected) return false
  const actual = await pbkdf2(password, unb64(salt), Number(iter))
  const exp = unb64(expected)
  if (actual.length !== exp.length) return false
  let diff = 0
  for (let i = 0; i < exp.length; i++) diff |= actual[i] ^ exp[i]
  return diff === 0
}
