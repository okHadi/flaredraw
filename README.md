# FlareDraw

> **This fork** runs on the Cloudflare **free plan**:
> - Drawings are stored in **D1** (`src/server/storage.ts`), so no R2 bucket or card is needed. One drawing can be up to 2 MB, images included.
> - Login is **email and password** (no Google Cloud setup). Passwords use PBKDF2 through WebCrypto, which fits the free plan's CPU limit.
> - It has a **team**: one organization per deployment, invite links, boards shared by role, comments and version history (see [Team features](#team-features)).
>
> **Deploy:** `npx wrangler d1 create <db-name>`, put the id in `wrangler.jsonc`, set `ALLOWED_EMAIL_DOMAINS` there (or remove it to allow any email), run `npx wrangler d1 migrations apply <db-name> --remote`, set the `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` secrets, then `npx vite build && npx wrangler deploy`. Open the site right away: **the first visitor creates the organization and becomes its owner.**

Excalidraw on Cloudflare. A self-hosted drawing and diagramming tool powered by the [@excalidraw/excalidraw](https://www.npmjs.com/package/@excalidraw/excalidraw) npm package, running entirely on Cloudflare Workers.

## Features

- Full Excalidraw editor (shapes, freehand, text, images, libraries)
- Auto-save (standard `.excalidraw` format)
- Organization with invite links
- Private boards by default, shared by role (viewer, commenter, editor) or with a public link
- Several people can edit one board at the same time
- Comments, and version history with restore
- Dark/light/system theme
- Zero cold starts on Cloudflare Workers

## Team features

**Organization.** The first visitor sets up the organization with their own email and password. The owner and admins invite people on the Team page. The app sends no email: you get a link to pass on. It works once, for that email, for 7 days. Inviting the same email again replaces the link. You can also type an email in the Share box of a board: a teammate gets access right away, and somebody new gets an invite link and finds the board when they join. Removing a person signs them out everywhere and moves their boards to the owner.

**Sharing.** A new board is private. The board's owner can add teammates by name, open it to the whole team, or turn on the public link (view only, no account needed). All of it uses one address, `/draw/<id>`.

| Role | View | Comment | Edit, rename, version history | Share, delete |
|------|------|---------|-------------------------------|---------------|
| Viewer, or anyone with a public link | yes | | | |
| Commenter | yes | yes | | |
| Editor | yes | yes | yes | |
| Owner | yes | yes | yes | yes |

**Editing together.** Open tabs ask for changes every 4 seconds (15 when idle) and merge them per element. A save that is based on an older revision is refused, merged in the browser and sent again, so nobody overwrites a teammate.

**Version history.** Every save can be opened and restored. A save stores only what changed since the one before it, compressed (about 500 bytes for one moved box), and a full copy is kept every 50 saves so any version opens fast. Images are stored once per board. Nothing expires by age: when the database passes 400 MB (`DATABASE_LIMIT_MB`), an hourly job removes the oldest details first. Versions with a name stay until the board is deleted.

## Connect an AI app (MCP)

Claude, Claude Code, ChatGPT, Codex, Cursor, VS Code, OpenCode and other MCP apps can draw and edit boards. The address is `https://<your-domain>/mcp`. The app opens your browser, you press **Allow**, and it is connected: no keys and no extra setup. The **Settings** page has a button or a command for each app, and a list where you can disconnect them.

An app gets the access of the person who connected it, for boards only. The connection ends after 90 days without use, or when the person is removed from the team.

## Tests

`pnpm test` builds the app and runs the API tests against a local Worker with an empty database.

## Stack

| Layer | Tech |
|-------|------|
| Frontend | React 19 + Excalidraw + React Router |
| API | Hono on Cloudflare Workers |
| Database | D1 (SQLite) via Drizzle ORM |
| Storage | D1 (drawing content as `.excalidraw` JSON) |
| Auth | better-auth with email and password |
| Styling | Tailwind v4 + shadcn/ui |
| Build | Vite + @cloudflare/vite-plugin |

## Setup

### Prerequisites

- Node.js 18+
- pnpm
- Cloudflare account

### Install

```bash
git clone https://github.com/okHadi/flaredraw.git
cd flaredraw
pnpm install
```

### Configure

Create `.dev.vars` with your credentials:

```
BETTER_AUTH_SECRET=<random-secret>
BETTER_AUTH_URL=http://localhost:5173
```

Generate a secret: `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`

### Database

```bash
pnpm db:migrate:local    # Set up local D1
```

### Run

```bash
pnpm dev
```

## Deploy to Cloudflare

```bash
# Create D1 database
npx wrangler d1 create flaredraw-db

# Update database_id in wrangler.jsonc

# Run migrations
pnpm db:migrate:remote

# Set secrets
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put BETTER_AUTH_URL

# Deploy
pnpm deploy
```

## How it works

FlareDraw uses the Excalidraw npm package (not a fork) as its drawing engine. The integration surface is small:

- `onChange` with `getSceneVersion()` debouncing for auto-save
- `reconcileElements()` to merge changes from teammates
- `initialData` to load drawings

Drawings are stored as standard Excalidraw JSON, so you can export and import with the official Excalidraw app.

## Licence

[MIT](LICENSE)
