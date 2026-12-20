import test from 'node:test'
import assert from 'node:assert/strict'
import {snapshot, restore} from './workspace.js'

test('Canvas survives workspace restore without adding editor tabs', () => {
  assert.deepEqual(restore(snapshot([], 'canvas'), []), {active:'canvas', tabs:[]})
})
