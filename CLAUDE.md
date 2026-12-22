# FlareDraw: CLAUDE.md

Excalidraw on Cloudflare. Uses `@excalidraw/excalidraw` npm package (not a full fork).

## Commands

```bash
pnpm dev              # Start dev server (Vite + Cloudflare plugin)
pnpm build            # Production build
pnpm deploy           # Build + wrangler deploy
pnpm test             # Build, then unit + API tests against a local Worker
pnpm db:generate      # Generate Drizzle migrations
pnpm db:migrate:local # Apply migrations locally
pnpm db:migrate:remote # Apply migrations to production D1
```

## Architecture

- **Frontend**: React 19 + Excalidraw npm package + React Router + Tailwind v4 + shadcn/ui
- **Backend**: Hono on Cloudflare Workers
- **Database**: D1 for everything. `src/server/storage.ts` stands in for R2 (PNG files); board content goes through `modules/drawings/store.ts`
- **Auth**: better-auth with email and password (D1 binding, NOT drizzleAdapter). Sign-up is off: accounts come only from first-run setup and invite links (`modules/org/join-routes.ts`)

## Key Patterns

- Excalidraw needs `build.target: 'es2022'` in Vite config
- Import Excalidraw CSS before Tailwind to avoid style conflicts
- `window.EXCALIDRAW_ASSET_PATH = '/fonts/'` must be set before component mounts (in index.html)
- Use `getSceneVersion()` to debounce onChange (fires on every cursor move)
- **Access**: every board route must go through `getBoard()` in `modules/drawings/access.ts`. It is the only place that decides roles. Boards are private by default; never make one public unless the caller asked for it.
- **Saving**: never overwrite content directly. The editor saves with `?baseRev=N` (409 on conflict, then it merges). Everything else (API, MCP, restore) uses `replaceContent()`, which raises element versions so open tabs accept the change instead of undoing it.
- **History**: `modules/drawings/history.ts`. Every save adds a `drawing_saves` row in the same transaction, so content must only be written through `saveContent()`; a skipped revision breaks the chain up to the next full copy.
- **Images**: `modules/drawings/images.ts`. Stored once per board as `files/<board>/<fileId>`, never inside the saved content. The web client uploads and loads them in `lib/api-client.ts`. Bind and read large values as text: the D1 driver turns binary into a list of numbers, which goes over the free plan's CPU limit
- Content sent to viewers goes through `visibleScene()`, because saved boards keep deleted elements for a day.
- Migrations after 0002 are written by hand (`drizzle/*.sql` + `meta/_journal.json`), so do not trust a `db:generate` diff.
- Login redirect: `window.location.href`, not `navigate()` (SPA race condition)
- `run_worker_first` in wrangler.jsonc must include ALL non-asset Worker routes, not just `/api/*`. MCP and its sign-in (`/mcp`, `/.well-known/*`, `/oauth/*`) and any future server routes need explicit entries or the SPA fallback serves `index.html`.

## Auth

Only team members (`members` table) count as signed in. Three authentication methods:
- **Web UI**: email + password, better-auth session cookies
- **API tokens**: Bearer token auth with `fd_` prefixed tokens (SHA-256 hashed in D1)
- **Connected AI apps**: OAuth 2.1 with our own sign-in (`modules/mcp/oauth.ts`): discovery, registration, PKCE, the `/connect` page with Allow, rotating tokens stored as hashes in `connections`. These tokens work only on `/mcp`.

Dual-auth middleware in `src/server/middleware/auth.ts` supports all three methods. Token management (Settings page) is session-only: can't manage tokens via tokens.

## API Endpoints

| Endpoint | Auth | Description |
|----------|------|-------------|
| `GET /api/health` | None | Health check |
| `POST /mcp` | API token or connected app | MCP Streamable HTTP (JSON-RPC) |
| `/api/connections` | Session only | Connected apps: list, disconnect, and answer a request (`/request`) |
| `GET /api/join/status`, `POST /api/join/setup` | None | First-run setup |
| `GET/POST /api/join/invites/:token` | None | Open / accept an invite |
| `/api/org`, `/api/org/invites`, `/api/org/members` | Session only | Team management (owner, admins) |
| `GET /api/drawings` | Bearer/Session | Own boards and boards shared with the user |
| `GET /api/drawings/:id`, `/content`, `/state` | Viewer, or none if public | Board, content, revision |
| `PUT /api/drawings/:id/content[?baseRev=N]` | Editor | Save (with baseRev) or replace the board |
| `/api/drawings/:id/access` | Owner | Sharing |
| `/api/drawings/:id/versions` | Editor | Version history |
| `/api/drawings/:id/comments` | Commenter | Comments |
| `POST /api/drawings` | Bearer/Session | Create drawing (accepts optional elements/title) |
| `POST /api/v1/diagram` | Bearer/Session | Create in one step. Private unless `"public": true` |
| `GET /api/shares/:id`, `/png` | None | Content and PNG of a public board |
| `PUT /api/shares/:id/png` | Bearer/Session | Upload client-generated PNG |
| `POST /api/shares/:id/png` | Bearer/Session | Trigger server-side PNG via Browser Rendering |
| `GET /api/api-tokens` | Session only | List tokens |
| `POST /api/api-tokens` | Session only | Create token (returns raw once) |
| `DELETE /api/api-tokens/:id` | Session only | Revoke token |

### OAuth Endpoints

| Endpoint | Description |
|----------|-------------|
| `GET /.well-known/oauth-protected-resource` | MCP OAuth discovery |
| `GET /.well-known/oauth-authorization-server` | OAuth server metadata |
| `POST /oauth/register` | Registration. The client id holds the app's details, so nothing is stored |
| `/connect` | The page where the user presses Allow (React, `ConnectPage.tsx`) |
| `POST /oauth/token` | Token exchange (PKCE verified) + refresh |

## MCP Server

Streamable HTTP at `/mcp`. Stateless mode (fresh server per request, no session persistence). Uses `WebStandardStreamableHTTPServerTransport` for Workers compatibility.

**Tools**: read_guide, list_drawings, get_drawing, create_drawing, update_drawing, delete_drawing, share_drawing, create_diagram

**Resources**: `excalidraw://guide/elements`: element sizing guide (also available as `read_guide` tool since not all MCP clients support resources)

**Connecting**: only the address `https://<your-domain>/mcp` is needed. The app opens the browser, and the user presses Allow. Ready-made buttons and commands are on the Settings page (`AiApps.tsx`). Scripts can send an API token instead: `Authorization: Bearer fd_...`.

Do not advertise Client ID Metadata Documents: chatgpt.com answers Workers with 403, so Codex and ChatGPT could not connect (checked December 2026). `clients.ts` explains it.

## PNG Export

Two paths for PNG generation:
1. **Client-side (fast)**: `exportToBlob()` from Excalidraw, uploaded via `PUT /api/shares/:id/png` on share
2. **Server-side (Browser Rendering)**: `POST /api/shares/:id/png` screenshots the share page via `@cloudflare/puppeteer`

## Project Structure

```
src/
  client/          # React SPA
    components/    # UI components
    hooks/         # Custom hooks (useBoardSync: save, poll, merge)
    pages/         # Route pages (Dashboard, Drawing, Team, Settings, Login, Setup, Invite, SharedDrawing)
    layouts/       # Dashboard + Editor layouts
    lib/           # API client, auth client, utils
  server/          # Hono Worker
    modules/       # Feature modules (auth, org, drawings, shares, api-tokens, api, mcp, export)
    db/            # Drizzle schema
    middleware/    # Auth (session or API token)
```

## Build Journal

Documenting the build experience at `.jez/artifacts/build-journal.md` for future blog/newsletter.
Screenshots go to `.jez/screenshots/`.
