import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeScene, replaceScene, shouldSnapshot, versionsToDrop, visibleScene } from '../src/server/modules/drawings/scene.ts'

const el = (id: string, version: number, extra = {}) => ({ id, version, versionNonce: version * 7, ...extra })

test('a replaced board wins against every open tab', () => {
  const current = makeScene({ elements: [el('same', 3), el('changed', 9), el('added-later', 4), el('gone', 5, { isDeleted: true })] })
  const old = makeScene({ elements: [el('same', 3), el('changed', 2), el('gone', 4)] })
  const next = Object.fromEntries(replaceScene(current, old).elements.map((e) => [e.id, e]))
  assert.equal(next.same.version, 3)
  assert.equal(next.changed.version, 10)
  assert.equal(next.gone.version, 6)
  assert.ok(!next.gone.isDeleted)
  assert.equal(next['added-later'].isDeleted, true)
  assert.equal(next['added-later'].version, 5)
})

test('elements without an id get one', () => {
  assert.ok(makeScene({ elements: [{ type: 'rectangle' }] }).elements[0].id)
})

test('viewers get no deleted elements and none of their images', () => {
  const scene = visibleScene(makeScene({ elements: [el('a', 1, { fileId: 'f1' }), el('b', 1, { fileId: 'f2', isDeleted: true })], files: { f1: 1, f2: 2 } }))
  assert.deepEqual(scene.elements.map((e) => e.id), ['a'])
  assert.deepEqual(scene.files, { f1: 1 })
})

test('a version is kept every 10 minutes, and before a large deletion', () => {
  const now = Date.parse('2026-01-01T12:00:00Z')
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
  const check = (lastVersionAt: string | null, previousCount: number, nextCount: number) => shouldSnapshot({ lastVersionAt, previousCount, nextCount, now })
  assert.equal(check(null, 0, 5), false)
  assert.equal(check(null, 5, 6), true)
  assert.equal(check(ago(2), 100, 99), false)
  assert.equal(check(ago(11), 100, 101), true)
  assert.equal(check(ago(2), 100, 50), true)
  assert.equal(check(ago(2), 2, 0), true)
})

test('old versions thin out, named ones stay', () => {
  const now = Date.parse('2026-06-01T00:00:00Z')
  const versions = []
  for (let minutes = 0; minutes < 120 * 24 * 60; minutes += 10) versions.push({ name: null as string | null, createdAt: new Date(now - minutes * 60_000).toISOString() })
  versions.at(-1)!.name = 'First draft'
  const dropped = new Set(versionsToDrop(versions, now))
  const kept = versions.filter((v) => !dropped.has(v))
  assert.ok(kept.includes(versions.at(-1)!))
  assert.ok(kept.includes(versions[0]))
  assert.ok(kept.length > 350 && kept.length < 400, `kept ${kept.length}`)
})
