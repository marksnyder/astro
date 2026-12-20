import test from 'node:test'
import assert from 'node:assert/strict'
import * as workspace from './workspace.js'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

let chromium
try { chromium = createRequire(import.meta.url)('playwright').chromium } catch { /* optional */ }

async function desktop(t) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(3000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    const uid = Number(url.searchParams.get('universe_id'))
    if (url.pathname === '/') return route.fulfill({ contentType:'text/html', body:'<main></main>' })
    const data = {
      '/api/canvas': {widgets:[], positions:{}, initialized:true},
      '/api/universes': [{id:1,name:'One'}, {id:2,name:'Two'}],
      '/api/settings/selected_universe': {value:'1'},
      '/api/explorer': [{type:'markdown',id:uid,title:`Note ${uid}`}],
      '/api/search': {results:url.searchParams.has('global_search') ? [{content_type:'markdown', item_id:1, title:'Jump back', universe_id:1}] : []},
    }
    return route.fulfill({ json:data[url.pathname] ?? [] })
  })
  await page.goto('http://fixture/')
  await page.addStyleTag({path:new URL('./desk.css', import.meta.url).pathname})
  await page.evaluate(() => localStorage.setItem('astro:desk:2', JSON.stringify({tabs:['markdown:2'],active:'markdown:2'})))
  const {outputFiles} = await build({ write:false, bundle:true, jsx:'automatic', loader:{'.css':'empty'},
    stdin:{ resolveDir:new URL('.', import.meta.url).pathname, loader:'jsx', contents:`
      import {createRoot} from 'react-dom/client'
      import App from './App'
      createRoot(document.querySelector('main')).render(<App />)` },
    plugins:[{name:'panels',setup(build) {
      build.onResolve({filter:/^\.\/(.*Panel|Dashboard|BrowseLinks|SlackManifestGenerator)$/}, args => ({path:args.path,namespace:'panels'}))
      build.onLoad({filter:/.*/,namespace:'panels'}, () => ({contents:'module.exports = Object.assign(() => null, {MarkdownEditorView: () => null})'}))
    }}],
  })
  await page.addScriptTag({content:outputFiles[0].text})
  await page.getByTitle('Note 1',{exact:true}).first().waitFor()
  return page
}

test('pin, reopen and delete without leaving the workspace', {skip:!chromium}, async t => {
  const page = await desktop(t)
  let deleted = false, pinned = false
  await page.route('**/api/explorer?universe_id=1', route => route.fulfill({json:deleted ? [] : [{type:'markdown',id:1,title:'Note 1',pinned}]}))
  await page.route('**/api/explorer/pin?universe_id=1', route => {
    pinned = route.request().postDataJSON().pinned
    return route.fulfill({json:{ok:true}})
  })
  await page.route('**/api/explorer/delete?universe_id=1', route => {
    deleted = route.request().method() === 'DELETE'
    return route.fulfill({json:{id:1,title:'Note 1'}})
  })
  const more = page.getByLabel('Actions for Note 1')
  await more.click()
  await page.getByText('Pin to header',{exact:true}).click()
  await page.locator('.pinned-tab').click()
  await page.locator('.workspace-tab.active').getByText('Note 1').waitFor()
  await more.click()
  await page.locator('.item-menu').getByText('Delete markdown').click()
  assert.equal(deleted,false)
  page.once('dialog', d => d.accept())
  await more.click()
  await page.locator('.item-menu').getByText('Delete markdown').click()
  await page.locator('.ue-item').waitFor({state:'detached'})
  assert.equal(deleted,true)
  assert.equal(await page.locator('.pinned-tab').count(),0)
  assert.equal(await page.locator('.workspace-tab').getByText('Note 1').count(),0)
})

test('desktop switches to Canvas over the destination editor', {skip:!chromium}, async t => {
  const page = await desktop(t)
  await page.locator('.workspace-tab').getByText('Canvas').click()
  await page.getByRole('tab',{name:'Two'}).click()
  await page.locator('.workspace-tab').getByText('Note 2').waitFor()
  assert.equal(await page.locator('.workspace-tab.active .workspace-tab-title').innerText(), 'Canvas')
})

test('Dashboard switches keep Explorer controls but not folders or items; global search opens the target', {skip:!chromium}, async t => {
  const page = await desktop(t)
  const filter = page.getByLabel('Filter by type')
  await filter.selectOption('markdown')
  await page.locator('.ue-folder').click()
  await page.getByLabel('Collapse Explorer').click()
  await page.getByRole('tab',{name:'Two'}).click()
  await page.locator('.workspace-tab').getByText('Note 2').waitFor()
  assert.equal(await page.locator('.workspace-tab.active .workspace-tab-title').innerText(), 'Dashboard')
  assert.deepEqual([await page.locator('.ue-panel').getAttribute('data-collapsed'), await filter.inputValue()], ['true','markdown'])
  await page.getByLabel('Expand Explorer').click()
  assert.equal(await page.locator('.ue-panel').evaluate(el => getComputedStyle(el).zIndex), '3')
  await page.locator('.ue-item span').waitFor()
  assert.deepEqual(await page.locator('.ue-item span').allTextContents(), ['Note 2'])
  await page.locator('.global-search-trigger').click()
  await page.getByText('All universes').click()
  await page.locator('.global-search-input').fill('Jump')
  await page.getByText('Jump back').click()
  await page.locator('.workspace-tab.active').getByText('Note 1').waitFor()
  assert.equal(await filter.inputValue(), 'markdown')
})

test('a Dashboard click during a slow Canvas switch beats late restore', {skip:!chromium}, async t => {
  const page = await desktop(t)
  const pending = new Promise(resolve => page.route('**/explorer?universe_id=2', route => resolve(route)))
  await page.locator('.workspace-tab').getByText('Canvas').click()
  await page.getByRole('tab',{name:'Two'}).click()
  await page.locator('.workspace-tab').getByText('Dashboard').click()
  await (await pending).fallback()
  await page.locator('.workspace-tab').getByText('Note 2').waitFor()
  assert.equal(await page.locator('.workspace-tab.active .workspace-tab-title').innerText(), 'Dashboard')
})

test('only replace previews; promote on open and never overwrite mounted editor data', () => {
  const a = { id: 'markdown-1', data: { body: 'draft' } }, b = { id: 'script-1' }
  const first = workspace.openTab([], a, true)
  assert.deepEqual(workspace.openTab(first, b, true).map(t=>t.id), [b.id])
  const kept = workspace.openTab(first, {id:a.id}, false)
  assert.equal(kept[0].data.body, 'draft')
  assert.equal(workspace.openTab(kept, b, true).length, 2)
  assert.equal(workspace.openTab(kept, a, true)[0].preview, false)
})

test('switching from a fixed view keeps it selected over a saved editor without losing destination tabs', () => {
  const saved = { tabs: ['markdown:7', 'script:3'], active: 'markdown:7' }
  const items = [{ type: 'markdown', id: 7, title: 'Destination' }]
  for (const view of ['dashboard', 'canvas']) {
    const restored = workspace.restore(saved, items, view)
    assert.equal(restored.active, view)
    assert.deepEqual(restored.tabs.map(t => t.id), ['markdown-7'])
  }
  assert.equal(workspace.restore(saved, items, 'script-3').active, 'markdown-7')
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
