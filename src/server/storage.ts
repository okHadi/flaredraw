/**
 * D1-backed stand-in for the small part of the R2Bucket API this app uses
 * (get / put / delete), so the app runs on a Cloudflare account without R2.
 * D1 caps a single value at 2 MB, so very large drawings with embedded images will not fit.
 */
type PutValue = string | ArrayBuffer | ArrayBufferView | ReadableStream | null

async function toBytes(value: PutValue): Promise<Uint8Array> {
  if (value === null) return new Uint8Array()
  if (typeof value === 'string') return new TextEncoder().encode(value)
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return new Uint8Array(await new Response(value).arrayBuffer())
}

export function d1Storage(db: D1Database) {
  return {
    async get(key: string) {
      const row = await db
        .prepare('SELECT data FROM blobs WHERE key = ?')
        .bind(key)
        .first<{ data: ArrayBuffer | number[] }>()
      if (!row) return null
      const bytes = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : Uint8Array.from(row.data)
      return {
        text: async () => new TextDecoder().decode(bytes),
        arrayBuffer: async () => bytes.slice().buffer,
        get body() {
          return new Response(bytes).body
        },
      }
    },
    async put(key: string, value: PutValue, opts?: { httpMetadata?: { contentType?: string } }) {
      const bytes = await toBytes(value)
      await db
        .prepare(
          "INSERT INTO blobs (key, data, content_type, updated_at) VALUES (?, ?, ?, datetime('now')) " +
            'ON CONFLICT(key) DO UPDATE SET data = excluded.data, content_type = excluded.content_type, updated_at = excluded.updated_at',
        )
        .bind(key, bytes, opts?.httpMetadata?.contentType ?? null)
        .run()
      return { key }
    },
    async delete(key: string) {
      await db.prepare('DELETE FROM blobs WHERE key = ?').bind(key).run()
    },
  }
}
