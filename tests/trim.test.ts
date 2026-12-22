/** The hourly clean-up, with a limit so low that it removes everything it may remove. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, before, test } from 'node:test'
import { startWorker } from './worker.ts'

const worker = startWorker(['DATABASE_LIMIT_MB:0.001'])
before(worker.ready)
after(worker.stop)

test('a full database loses the oldest details first, and keeps what matters', async () => {
  const me = new worker.Client()
  await me.call('POST', '/api/join/setup', { orgName: 'Acme', name: 'Olive', email: 'o@acme.test', password: worker.PASSWORD })
  await me.signIn('o@acme.test')
  const { id } = (await me.call('POST', '/api/drawings', { elements: [] })).body
  const path = `/api/drawings/${id}`
  const save = async (rev: number) => {
    const picture = rev < 5 ? { fileId: 'early' } : rev > 115 ? { fileId: 'late' } : {}
    const body = { elements: [{ id: 'a', version: rev + 1, versionNonce: rev, x: rev, ...picture }], appState: {}, files: picture.fileId ? { [picture.fileId]: { id: picture.fileId, dataURL: 'data:image/png;base64,AAAA' } } : {} }
    assert.equal((await me.call('PUT', `${path}/content?baseRev=${rev}`, body)).status, 200)
  }
  for (let rev = 0; rev < 120; rev++) {
    await save(rev)
    if (rev === 29) await me.call('POST', `${path}/versions`, { name: 'First draft' }) // revision 30
  }
  const revs = async () => (await me.call('GET', `${path}/versions`)).body.versions.map((v: any) => v.rev)
  assert.equal((await revs()).length, 120)

  // An image is only removed when it is older than a day
  const sql = (command: string) => JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'boards-db', '--local', '--persist-to', worker.state, '--json', '--command', command]).toString())[0].results
  sql("UPDATE blobs SET updated_at = '2020-01-01 00:00:00'")
  assert.equal(await (await fetch(`${worker.BASE}/cdn-cgi/handler/scheduled`)).text(), 'ok')
  // Full copies were made at 30 (named), 80, and the saves since then are kept
  assert.deepEqual(await revs(), [...Array.from({ length: 40 }, (_, i) => 120 - i), 80, 30])
  for (const rev of await revs()) {
    const { body } = await me.call('GET', `${path}/versions/${rev}`)
    assert.equal(body.elements[0].x, rev - 1, `revision ${rev}`)
    if (rev > 116) assert.equal(body.elements[0].fileId, 'late')
  }
  assert.equal((await me.call('GET', `${path}/versions/50`)).status, 404)
  assert.deepEqual(sql("SELECT key FROM blobs WHERE key LIKE 'files/%'").map((r: any) => r.key), [`files/${id}/late`])

  // The board keeps working afterwards
  await save(120)
  assert.equal((await revs())[0], 121)
})
