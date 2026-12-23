// Run with Playwright on NODE_PATH: node --test src/GlobalSearch.browser.test.js
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import test from 'node:test'

const require = createRequire(import.meta.url)
let chromium
try { chromium = require('playwright').chromium } catch { /* optional browser */ }
const browserTest = chromium ? test : test.skip

async function mount(t) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(1800)
  await page.route('http://fixture/', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('http://fixture/')
  const bundle = await build({ write: false, bundle: true, jsx: 'automatic', loader: { '.css': 'empty' }, stdin: {
    resolveDir: new URL('.', import.meta.url).pathname, loader: 'jsx', contents: `
    import {createRoot} from 'react-dom/client'
    import GlobalSearch from './GlobalSearch'
    window.events = []
    const record = value => window.events.push(value)
    const commands = ['Dashboard', 'Switch universe: Work', 'Create script', 'Manage categories']
      .map(label => ({label, run: () => record(label)}))
    createRoot(document.querySelector('main')).render(<GlobalSearch open universeId={7}
      commands={commands} onClose={() => record('closed')} onSelectResult={record}
      items={[{type:'document', id:'dir/manual.pdf', title:'Manual.pdf'}]} onOpen={record} />)`
  } })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.waitForSelector('input')
  return page
}

browserTest('arrow navigation keeps the selected command visible in a short list viewport', async t => {
  const page = await mount(t)
  await page.addStyleTag({ content: '.global-search-results{height:50px;overflow:auto}.global-search-result{display:block;height:40px}' })
  const input = page.locator('input')
  await input.press('ArrowDown')
  await input.press('ArrowDown')
  await input.press('ArrowDown')
  assert.equal(await page.locator('.global-search-result.active').evaluate(el =>
    el.getBoundingClientRect().bottom <= el.parentElement.getBoundingClientRect().bottom), true)
})

browserTest('changing scope clears old keyboard targets and preserves global search', async t => {
  const page = await mount(t)
  const input = page.locator('input')
  await page.route('**/api/search?*', route => {
    const global = new URL(route.request().url()).searchParams.get('global_search') === 'true'
    return route.fulfill({ json: { results: [{ title: global ? 'Other' : 'Local', content_type: 'script',
      item_id: 1, universe_id: global ? 8 : 7 }] } })
  })
  await input.fill('needle')
  await page.getByText('Local').waitFor()
  await page.getByText('All universes').click()
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await page.getByText('Other').waitFor()
  await input.press('Enter')
  assert.equal(await page.evaluate(() => window.events[0].universe_id), 8)
})

browserTest('instant title jumps coexist with full-text results without duplicating documents', async t => {
  const page = await mount(t)
  const hit = { content_type: 'script', item_id: 4, title: 'Helper', snippet: 'manual', universe_id: 7 }
  await page.route('**/api/search?*', route => route.fulfill({ json: { results: [
    { content_type: 'document', document_path: 'dir/manual.pdf', title: 'Manual.pdf', universe_id: 7 }, hit,
  ] } }))
  const input = page.locator('input')
  await input.fill('MANU')
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [
    { type: 'document', id: 'dir/manual.pdf', title: 'Manual.pdf' }, 'closed',
  ])
  await page.getByText('Helper').waitFor()
  assert.equal(await page.locator('.global-search-result').count(), 2)
  await input.press('ArrowDown')
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.slice(-2)), [hit, 'closed'])
})

browserTest('commands support mouse, keyboard and filtered command-only mode', async t => {
  const page = await mount(t)
  const requests = []
  page.on('request', req => requests.push(req.url()))
  const input = page.locator('input')
  assert.equal(await page.locator('.global-search-result').count(), 4)
  await input.press('ArrowDown')
  await input.press('Enter')
  await page.getByText('Dashboard').click()
  await input.fill('> SCRIPT')
  await input.press('Enter')
  await input.fill('> manage')
  await page.getByText('Manage categories').click()
  await page.waitForTimeout(320)
  assert.deepEqual(requests, [])
  assert.deepEqual(await page.evaluate(() => window.events), [
    'Switch universe: Work', 'closed', 'Dashboard', 'closed', 'Create script', 'closed', 'Manage categories', 'closed',
  ])
})
