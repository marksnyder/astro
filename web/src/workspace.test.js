import test from 'node:test'
import assert from 'node:assert/strict'
import * as workspace from './workspace.js'

test('only replace previews; promote on open and never overwrite mounted editor data', () => {
  const a = { id: 'markdown-1', data: { body: 'draft' } }, b = { id: 'script-1' }
  const first = workspace.openTab([], a, true)
  assert.deepEqual(workspace.openTab(first, b, true).map(t=>t.id), [b.id])
  const kept = workspace.openTab(first, {id:a.id}, false)
  assert.equal(kept[0].data.body, 'draft')
  assert.equal(workspace.openTab(kept, b, true).length, 2)
  assert.equal(workspace.openTab(kept, a, true)[0].preview, false)
})

test('persist only content IDs and restore against current Universe, ignoring stale items', () => {
  const note = { type: 'markdown', id: 7, title: 'Note' }
  const state = workspace.snapshot([{type:'dashboard'}, {type:'markdown',id:'markdown-new', data:{...note,body:'secret'}}, {type:'table',id:'table-2',data:{id:2}}], 'markdown-new')
  assert.deepEqual(state, {tabs:['markdown:7','table:2'],active:'markdown:7'})
  const restored = workspace.restore(state,[note])
  assert.equal(restored.tabs.length,1)
  assert.equal(restored.active,'markdown-7')
  assert.equal(workspace.restore(state,[]).active, 'dashboard')
})
