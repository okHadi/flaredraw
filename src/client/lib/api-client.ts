const API_BASE = '/api'

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function request(path: string, options?: RequestInit): Promise<Response> {
  return fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  })
}

async function toError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null
  return new ApiError(body?.error || 'Something went wrong. Try again.', res.status)
}

async function fetchAPI<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!res.ok) throw await toError(res)
  return res.json()
}

const boardRev = (res: Response) => Number(res.headers.get('X-Board-Rev'))

// ─── Images ───
// The server keeps each image apart from the board content, so a save never sends it twice.

/** Image address -> file. An image never changes, so it is loaded once per tab. */
const images = new Map<string, BoardImage>()

async function loadImage(address: string, id: string): Promise<BoardImage | null> {
  const known = images.get(address)
  if (known) return known
  const res = await request(address).catch(() => null)
  if (!res?.ok) return null // the board still opens, with an empty frame for this image
  const dataURL = await res.text()
  const image = { id, dataURL, mimeType: dataURL.slice(5, dataURL.search(/[;,]/)), created: Date.now() }
  images.set(address, image)
  return image
}

const imageAddress = (path: string, id: string) => `${path}/files/${encodeURIComponent(id)}`

/** `path` is where the images of this board are: /drawings/<id> or /shares/<id> */
async function withImages(path: string, content: DrawingContent): Promise<DrawingContent> {
  const elements = content.elements as { isDeleted?: boolean; fileId?: string | null }[]
  const ids = [...new Set(elements.flatMap((el) => (!el.isDeleted && el.fileId && !content.files?.[el.fileId] ? [el.fileId] : [])))]
  const loaded = await Promise.all(ids.map((id) => loadImage(imageAddress(path, id), id)))
  return { ...content, files: { ...content.files, ...Object.fromEntries(loaded.flatMap((image) => (image ? [[image.id, image]] : []))) } }
}

async function uploadImages(path: string, files: BoardImage[]) {
  await Promise.all(
    files.map(async (file) => {
      const address = imageAddress(path, file.id)
      const res = await request(address, { method: 'PUT', body: file.dataURL, headers: { 'Content-Type': 'text/plain' } })
      if (!res.ok) throw await toError(res)
      images.set(address, file)
    }),
  )
}

export const api = {
  drawings: {
    list: () => fetchAPI<{ drawings: BoardListItem[] }>('/drawings'),
    create: () => fetchAPI<{ id: string }>('/drawings', 'POST'),
    get: (id: string) => fetchAPI<BoardInfo>(`/drawings/${id}`),
    state: (id: string) => fetchAPI<BoardState>(`/drawings/${id}/state`),
    getContent: async (id: string): Promise<{ content: DrawingContent; rev: number }> => {
      const res = await request(`/drawings/${id}/content`)
      if (!res.ok) throw await toError(res)
      return { content: await withImages(`/drawings/${id}`, await res.json()), rev: boardRev(res) }
    },
    /** Answers with the newer content instead when somebody else saved after `baseRev`. */
    saveContent: async (id: string, content: DrawingContent, baseRev: number): Promise<{ rev: number; size?: number; newer?: DrawingContent }> => {
      const path = `/drawings/${id}`
      const files = Object.values(content.files) as BoardImage[]
      await uploadImages(path, files.filter((file) => !images.has(imageAddress(path, file.id))))
      const res = await request(`${path}/content?baseRev=${baseRev}`, { method: 'PUT', body: JSON.stringify({ ...content, files: {} }) })
      if (res.status === 409) return { rev: boardRev(res), newer: await withImages(path, await res.json()) }
      if (!res.ok) throw await toError(res)
      const saved = (await res.json()) as { rev: number; size: number; missingImages?: string[] }
      // An undo can bring back an image that the server cleaned up long ago.
      if (saved.missingImages) await uploadImages(path, files.filter((file) => saved.missingImages!.includes(file.id)))
      return saved
    },
    updateTitle: (id: string, title: string) => fetchAPI(`/drawings/${id}`, 'PATCH', { title }),
    delete: (id: string) => fetchAPI(`/drawings/${id}`, 'DELETE'),
  },
  access: {
    get: (id: string) => fetchAPI<BoardAccess>(`/drawings/${id}/access`),
    update: (id: string, change: { orgRole?: ShareRole | null; isPublic?: boolean }) =>
      fetchAPI<{ shareId: string | null }>(`/drawings/${id}/access`, 'PATCH', change),
    /** With an email, so it also works for somebody who still has to join the team */
    share: (id: string, email: string, role: ShareRole | null, newLink = false) =>
      fetchAPI<{ waiting?: false } | { waiting: true; email: string; link: string | null }>(`/drawings/${id}/access`, 'POST', { email, role, newLink }),
    setPerson: (id: string, userId: string, role: ShareRole | null) => fetchAPI(`/drawings/${id}/access/${userId}`, 'PUT', { role }),
    uploadPng: (shareId: string, blob: Blob) =>
      request(`/shares/${shareId}/png`, { method: 'PUT', body: blob, headers: { 'Content-Type': 'image/png' } }),
  },
  versions: {
    list: (id: string, before?: number) =>
      fetchAPI<{ versions: BoardVersion[]; hasMore: boolean }>(`/drawings/${id}/versions${before === undefined ? '' : `?before=${before}`}`),
    get: async (id: string, rev: number) => withImages(`/drawings/${id}`, await fetchAPI<DrawingContent>(`/drawings/${id}/versions/${rev}`)),
    save: (id: string, name: string) => fetchAPI(`/drawings/${id}/versions`, 'POST', { name }),
    restore: (id: string, rev: number) => fetchAPI(`/drawings/${id}/versions/${rev}/restore`, 'POST'),
  },
  comments: {
    list: (id: string) => fetchAPI<{ comments: BoardComment[] }>(`/drawings/${id}/comments`),
    add: (id: string, comment: NewComment) => fetchAPI<{ id: string }>(`/drawings/${id}/comments`, 'POST', comment),
    resolve: (id: string, commentId: string, resolved: boolean) => fetchAPI(`/drawings/${id}/comments/${commentId}`, 'PATCH', { resolved }),
    delete: (id: string, commentId: string) => fetchAPI(`/drawings/${id}/comments/${commentId}`, 'DELETE'),
  },
  shares: {
    getContent: async (shareId: string) => withImages(`/shares/${shareId}`, await fetchAPI<DrawingContent>(`/shares/${shareId}`)),
  },
  join: {
    status: () => fetchAPI<{ needsSetup: boolean; signedIn: boolean }>('/join/status'),
    setup: (input: { orgName: string; name: string; email: string; password: string }) => fetchAPI<{ email: string }>('/join/setup', 'POST', input),
    getInvite: (token: string) => fetchAPI<{ email: string; inviterName: string; orgName: string }>(`/join/invites/${token}`),
    acceptInvite: (token: string, input: { name: string; password: string }) => fetchAPI<{ email: string; boardId: string | null }>(`/join/invites/${token}`, 'POST', input),
  },
  connections: {
    list: () => fetchAPI<{ connections: Connection[] }>('/connections'),
    delete: (id: string) => fetchAPI(`/connections/${id}`, 'DELETE'),
    getRequest: (search: string) => fetchAPI<ConnectRequest>(`/connections/request${search}`),
    answer: (request: Record<string, string>, allow: boolean) => fetchAPI<{ redirect: string }>('/connections/request', 'POST', { request, allow }),
  },
  org: {
    get: () => fetchAPI<Org>('/org'),
    rename: (name: string) => fetchAPI('/org', 'PATCH', { name }),
    invite: (email: string, role: 'admin' | 'member') => fetchAPI<{ link: string; email: string }>('/org/invites', 'POST', { email, role }),
    deleteInvite: (id: string) => fetchAPI(`/org/invites/${id}`, 'DELETE'),
    setRole: (userId: string, role: 'admin' | 'member') => fetchAPI(`/org/members/${userId}`, 'PATCH', { role }),
    removeMember: (userId: string) => fetchAPI(`/org/members/${userId}`, 'DELETE'),
  },
}

export type ShareRole = 'viewer' | 'commenter' | 'editor'
export type BoardRole = ShareRole | 'owner'
export type OrgRole = 'owner' | 'admin' | 'member'

export type BoardListItem = {
  id: string
  userId: string
  ownerName: string
  title: string | null
  isPublic: boolean | null
  orgRole: ShareRole | null
  elementCount: number | null
  size: number
  lastModified: string | null
}

export type BoardInfo = {
  drawing: { id: string; title: string | null; isPublic: boolean | null; lastModified: string | null; size?: number }
  role: BoardRole
  /** null for a visitor who opened a public link without an account */
  me: { id: string; name: string } | null
}

export type BoardState = { rev: number; commentsRev: number; role: BoardRole; title: string | null; size: number }

export type BoardAccess = {
  canInvite: boolean
  /** People who get this board when they accept their invite */
  invited: { email: string; role: ShareRole; expiresAt: string }[]
  orgName: string
  orgRole: ShareRole | null
  isPublic: boolean
  people: { id: string; name: string; email: string; role: ShareRole | null }[]
}

export type BoardVersion = {
  rev: number
  name: string | null
  authorName: string | null
  elementCount: number | null
  createdAt: string
  isCurrent: boolean
}

export type BoardComment = {
  id: string
  parentId: string | null
  authorId: string
  authorName: string
  body: string
  x: number | null
  y: number | null
  elementId: string | null
  dx: number | null
  dy: number | null
  resolvedAt: string | null
  createdAt: string
}

export type CommentAnchor = { x: number; y: number; elementId?: string; dx?: number; dy?: number }
export type NewComment = { body: string } & ({ parentId: string } | CommentAnchor)

export type Org = {
  name: string
  me: { id: string; role: OrgRole }
  members: { id: string; name: string; email: string; role: OrgRole }[]
  invites: { id: string; email: string; role: OrgRole; expiresAt: string }[]
}

/** An AI app that may use the boards of the signed-in user */
export type Connection = { id: string; appName: string; createdAt: string; lastUsedAt: string | null }

/** `host` is null when the app runs on the user's own computer */
export type ConnectRequest = { appName: string; host: string | null; email: string }

type BoardImage = { id: string; mimeType: string; dataURL: string; created: number }

export type DrawingContent = {
  type: string
  version: number
  source: string
  elements: unknown[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}
