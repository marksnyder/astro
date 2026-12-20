// Run with Playwright on NODE_PATH; uses an isolated browser and in-memory bundle.
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Buffer } from 'node:buffer'

const require = createRequire(import.meta.url)
let chromium
try { chromium = require('playwright').chromium } catch { /* optional browser */ }
async function mount(t) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(1500)
  await page.route('http://fixture/', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('http://fixture/')
  const result = await build({ write: false, bundle: true, jsx: 'automatic', outdir: 'out', stdin: {
    resolveDir: new URL('.', import.meta.url).pathname, loader: 'jsx', contents: `
    import {createRoot} from 'react-dom/client'
    import {useState} from 'react'
    import {UniverseExplorer} from './UniverseExplorer'
    window.events = []
    function Fixture() {
      const [type, create] = useState(null)
      const [category, select] = useState(null)
      return <UniverseExplorer items={['markdown','script','document','diagram','table','link'].map(type => ({type,id:1,title:type+' title',category_id:2}))}
        categories={[{name:'Parent',id:1},{name:'Child',id:2,parent_id:1}]} universeId={7}
        createType={type} onCreate={create} categoryId={category} onCategory={select}
        favorites={[]} onFavorite={item => events.push(item.type)} onRefresh={() => events.push('refresh')}
        onBrowse={type => events.push(type)} onOpen={(item, preview=false) => events.push([item.type,item.id,preview])} />
    }
    createRoot(document.querySelector('main')).render(<Fixture/>)` } })
  for (const file of result.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({content:file.text})
    else await page.addScriptTag({content:file.text})
  }
  return page
}

test('filter by type, collapse folders, preview then pin and browse manager', {skip: !chromium}, async t => {
  const page = await mount(t)
  const filter = page.getByLabel('Filter by type')
  await filter.selectOption('script')
  assert.equal(await page.getByText('markdown title').count(), 0)
  const child = page.getByText(/Child/)
  await child.click()
  const script = page.getByText('script title')
  assert.equal(await script.isVisible(), false)
  await child.click()
  await script.dblclick()
  await page.getByLabel('Add script title to favorites').click()
  await page.getByText('Browse Scripts').click()
  await page.getByLabel('Collapse Explorer').click()
  assert.equal(await script.isVisible(), false)
  await page.getByLabel('Expand Explorer').click()
  assert.deepEqual(await page.evaluate(() => window.events), [['script',1,true],['script',1,false],'script','script'])
})

test('category failure after upload reports partial success without inviting duplicate uploads', {skip: !chromium}, async t => {
  const page = await mount(t)
  await page.route('**/api/documents/upload*', route => route.fulfill({json:{path:'txt/a.txt',name:'a.txt'}}))
  await page.route('**/api/documents/category*', route => route.fulfill({status:400,json:{detail:'Bad category'}}))
  await page.getByText(/Child/).click()
  await page.getByText('+ New').click()
  await page.getByRole('button',{name:'Document',exact:true}).click()
  const modal = page.getByRole('dialog')
  await modal.getByLabel('File').setInputFiles({name:'a.txt',mimeType:'text/plain',buffer:Buffer.from('hello')})
  await modal.getByText('Create').click()
  assert.match(await modal.getByRole('alert').innerText(), /uploaded.*Bad category/i)
  assert.equal(await modal.getByText('Create').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), ['refresh'])
})

test('one New menu creates all six types in the selected category, refreshes and opens permanently', {skip: !chromium}, async t => {
  const page = await mount(t)
  const requests = []
  await page.route('**/api/**', route => {
    const req = route.request()
    const upload = req.url().includes('/upload')
    requests.push([req.method(), req.url().replace('http://fixture', ''), upload ? req.postData() : req.postDataJSON()])
    return route.fulfill({ json: upload ? { name:'file.txt',path:'txt/file 1.txt' } : {id:4,title:'Name'} })
  })
  await page.getByText(/Child/).click()
  for (const label of ['Markdown','Diagram','Script','Table','Link','Document']) {
    const type = label.toLowerCase()
    await page.getByRole('button',{name:'+ New',exact:true}).click()
    await page.getByRole('button',{name:label,exact:true}).click()
    const modal = page.getByRole('dialog')
    assert.equal(await modal.getByLabel('Category').inputValue(),'2')
    if (type === 'document') {
      await modal.getByLabel('File').setInputFiles({name:'file.txt',mimeType:'text/plain',buffer:Buffer.from('hello')})
    } else {
      await modal.getByLabel('Title').fill(' Name ')
      if (type === 'link') await modal.getByLabel('URL').fill('https://example.com')
    }
    await modal.getByRole('button',{name:'Create'}).click()
    await modal.waitFor({state:'detached'})
    const [method, url, data] = requests.shift()
    assert.equal(method,'POST')
    if (type === 'document') {
      assert.equal(url,'/api/documents/upload?universe_id=7')
      assert.match(data,/name="file"; filename="file.txt"/)
      assert.deepEqual(requests.shift(),['PUT','/api/documents/category?path=txt%2Ffile%201.txt',{category_id:2}])
    } else {
      assert.equal(url,`/api/${type}s?universe_id=7`)
      assert.equal(data.category_id,2)
      assert.equal(data.title,'Name')
      if (type === 'markdown') assert.equal(data.body,'')
      if (type === 'link') assert.equal(data.url,'https://example.com')
    }
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), ['refresh',[type,type === 'document' ? 'txt/file 1.txt' : 4,false]])
  }
})
