import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyDelta, makeDelta, makeScene, replaceScene, visibleScene } from '../src/server/modules/drawings/scene.ts'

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

test('a save stores only what changed', () => {
  const before = [el('a', 1), el('b', 1), el('c', 1)]
  const states = before.map((e) => ({ id: e.id, version: e.version, nonce: e.versionNonce }))
  const moved = makeScene({ elements: [el('a', 1), el('b', 2), el('c', 2, { isDeleted: true }), el('d', 1)] })
  const delta = makeDelta(states, moved)
  assert.deepEqual([delta.set.map((e) => e.id), delta.gone, delta.order], [['b', 'd'], ['c'], undefined])
  assert.deepEqual(applyDelta(makeScene({ elements: before }), delta).elements, [el('a', 1), el('b', 2), el('d', 1)])
  assert.deepEqual(makeDelta(states, makeScene({ elements: [before[2], before[0], before[1]] })), {
    set: [], gone: [], order: ['c', 'a', 'b'], appState: { viewBackgroundColor: '#ffffff' },
  })
})
