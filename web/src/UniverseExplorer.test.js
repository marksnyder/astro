import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

async function render(name, props) {
  const { outputFiles } = await build({ entryPoints: [new URL('./UniverseExplorer.jsx', import.meta.url).pathname], bundle: true, write: false, jsx: 'automatic', packages: 'external', platform: 'node', loader: { '.css': 'empty' } })
  const module = {}
  new Function('module', 'require', outputFiles[0].text)(module, createRequire(import.meta.url))
  return renderToStaticMarkup(createElement(module.exports[name], props))
}
const categories = [{ id: 1, name: 'Parent' }, { id: 2, name: 'Child', parent_id: 1 }]
const items = [
  { type: 'script', id: 1, title: 'Zulu', category_id: 2, updated_at: '2026-02-01' },
  { type: 'markdown', id: 1, title: 'Alpha', category_id: 2, updated_at: '2026-01-01' },
  { type: 'document', id: 'd', title: 'Loose' },
]
const props = { items, categories, universeId: 7, favorites: ['markdown:1'], recent: ['script:1'] }
test('Explorer nests mixed types under collapsible categories with separate loose items', async () => {
  const html = await render('UniverseExplorer', { ...props, active: items[0] })
  assert.match(html, /aria-expanded="true".*Parent.*aria-expanded="true".*Child.*Alpha.*aria-current="page".*Zulu.*Uncategorized.*Loose/s)
  assert.match(html, /Collapse Explorer/)
})

test('UniverseCanvas resolves favorites and recent by typed key, sorts only dated items newest first', async () => {
  const html = await render('UniverseCanvas', props)
  assert.match(html, /Favorites.*Remove Alpha from favorites.*Recent.*Zulu.*Modified.*Zulu.*Alpha/is)
  assert.match(html, /Parent.*Child.*Zulu.*Alpha.*Uncategorized.*Loose/s)
  assert.match(html, /city-landmark|city-district-landmark/)
})
