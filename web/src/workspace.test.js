import test from 'node:test'
import assert from 'node:assert/strict'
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
  await page.getByRole('button',{name:'Explorer',exact:true}).click()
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
  await page.getByRole('dialog',{name:'Note 1'}).waitFor()
  assert.equal(await page.locator('.workspace-window').getByText(/^(Actions|Search)$/).count(),0)
  assert.equal(await page.getByLabel('Favorite',{exact:true}).count(),0)
  await page.getByLabel('Close window').click()
  await more.click()
  await page.locator('.item-menu').getByText('Delete markdown').click()
  assert.equal(deleted,false)
  page.once('dialog', d => d.accept())
  await more.click()
  await page.locator('.item-menu').getByText('Delete markdown').click()
  await page.locator('.city-tower').waitFor({state:'detached'})
  assert.equal(deleted,true)
  assert.equal(await page.locator('.pinned-tab').count(),0)
  assert.equal(await page.locator('.workspace-window').getByText('Note 1').count(),0)
})

test('Explorer shows document deletion errors and keeps the file available', {skip:!chromium}, async t => {
  const page = await desktop(t)
  const file = {type:'document',id:'pdf/a & b.pdf',title:'a & b.pdf'}
  await page.route('**/api/explorer?universe_id=1', route => route.fulfill({json:[file]}))
  await page.route('**/api/explorer/delete?universe_id=1', route => {
    assert.deepEqual(route.request().postDataJSON(), {kind:'document',item_id:file.id})
    return route.fulfill({status:403,json:{detail:'Permission denied deleting document'}})
  })
  await page.evaluate(()=>window.dispatchEvent(new Event('astro:content-change')))
  const menu = page.getByLabel('Actions for a & b.pdf')
  await menu.click()
  page.once('dialog', d => d.accept())
  await page.locator('.item-menu').getByText('Delete document').click()
  assert.match(await page.getByRole('alert').innerText(), /Permission denied deleting document/)
  await menu.waitFor()
})

test('single workspace toggle with transient dialogs and no restored tabs', {skip:!chromium}, async t => {
  const page = await desktop(t)
  assert.equal(await page.locator('.workspace-tab,.ue-panel,a[href="/mobile"]').count(),0)
  for (const name of ['Python Tasks','Agent Tasks','Agent Skills']) {
    await page.getByText(name,{exact:true}).click()
    await page.getByRole('dialog',{name}).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({state:'detached'})
  }
  await page.getByText('Two',{exact:true}).click()
  await page.getByTitle('Note 2',{exact:true}).first().waitFor()
  assert.equal(await page.getByRole('dialog').count(),0)
  await page.getByText('Dashboard',{exact:true}).click()
  await page.getByText('One',{exact:true}).click()
  assert.equal(await page.getByText('Dashboard',{exact:true}).getAttribute('aria-pressed'),'true')
})
