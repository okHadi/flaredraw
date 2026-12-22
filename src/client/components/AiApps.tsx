import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { CopyField } from '@/client/components/CopyField'
import { api, type Connection } from '@/client/lib/api-client'
import { errorMessage, errorText, formatDate, heading, muted, primaryButton, textButton } from '@/client/lib/ui'

const list = 'divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900'

/** Connect an AI app (MCP), and the list of apps that are connected. */
export function AiApps() {
  const [connections, setConnections] = useState<Connection[]>([])
  const [error, setError] = useState('')

  const load = useCallback(() => api.connections.list().then((r) => setConnections(r.connections), (err) => setError(errorMessage(err))), [])
  useEffect(() => {
    void load()
    // The user comes back to this tab after connecting an app somewhere else
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [load])

  async function disconnect({ id, appName }: Connection) {
    if (!confirm(`Disconnect ${appName}? It can no longer open or change your boards.`)) return
    await api.connections.delete(id).catch((err) => setError(errorMessage(err)))
    await load()
  }

  const url = `${window.location.origin}/mcp`
  const claude = `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Boards&connectorUrl=${encodeURIComponent(url)}`
  const cursor = `cursor://anysphere.cursor-deeplink/mcp/install?name=boards&config=${encodeURIComponent(btoa(JSON.stringify({ url })))}`
  const vscode = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'boards', type: 'http', url }))}`

  return (
    <section className="space-y-4">
      <div>
        <h2 className={`text-lg ${heading}`}>Connect an AI app</h2>
        <p className={`mt-1 text-sm ${muted}`}>
          Ask Claude or another AI app to draw and edit your boards. Your browser opens, you press Allow, and the app is connected. There is no key to copy.
        </p>
      </div>

      {connections.length > 0 && (
        <ul aria-label="Connected apps" className={list}>
          {connections.map((connection) => (
            <li key={connection.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <p className={`truncate text-sm ${heading}`}>{connection.appName}</p>
                <p className={`text-xs ${muted}`}>
                  Connected {formatDate(connection.createdAt)}
                  {connection.lastUsedAt && `, last used ${formatDate(connection.lastUsedAt)}`}
                </p>
              </div>
              <button type="button" className={`shrink-0 ${textButton}`} onClick={() => disconnect(connection)}>Disconnect</button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className={errorText}>{error}</p>}

      <ul className={list}>
        <App name="Claude" note="Website, desktop and phone app. Press Add, then Connect. On a Claude Team or Enterprise plan, an owner of that plan adds it first.">
          <a className={primaryButton} href={claude} target="_blank" rel="noreferrer">Add to Claude</a>
        </App>
        <App name="Claude Code" note="Run this in a terminal. Your browser opens by itself.">
          <CopyField label="Claude Code command" value={`claude mcp add --scope user --transport http boards ${url} && claude mcp login boards`} />
        </App>
        <App name="OpenCode" note="Run this in a terminal. In the OpenCode app, type /mcps, choose boards and sign in.">
          <CopyField label="OpenCode command" value={`opencode mcp add boards --global --url ${url}`} />
        </App>
        <App name="Codex" note="Run this in a terminal. Your browser opens by itself.">
          <CopyField label="Codex command" value={`codex mcp add boards --url ${url}`} />
        </App>
        <App name="Cursor and VS Code" note="The editor opens and asks you to confirm.">
          <div className="flex flex-wrap gap-2">
            <a className={primaryButton} href={cursor}>Add to Cursor</a>
            <a className={primaryButton} href={vscode}>Add to VS Code</a>
          </div>
        </App>
        <App name="ChatGPT and other apps" note="Paste this address where the app asks for an MCP server address.">
          <CopyField label="Server address" value={url} />
        </App>
      </ul>
    </section>
  )
}

function App({ name, note, children }: { name: string; note: string; children: ReactNode }) {
  return (
    <li className="space-y-2 px-4 py-4">
      <h3 className={`text-sm ${heading}`}>{name}</h3>
      <p className={`text-sm ${muted}`}>{note}</p>
      {children}
    </li>
  )
}
