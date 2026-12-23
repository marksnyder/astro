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
const props = { categories, items, universeId:7, favorites:[] }
test('Explorer renders root categories, loose items and icons without built-ins', async () => {
  const html = await render('UniverseCanvas', props)
  assert.doesNotMatch(html, /Favorites|Recently|Highlight on canvas|Pin container/)
  assert.match(html, /Parent.*Child.*Uncategorized.*aria-label="Document".*Loose/s)
})
