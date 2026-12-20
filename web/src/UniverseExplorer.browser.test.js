// Run with Playwright on NODE_PATH; uses an isolated browser and in-memory bundle.
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Buffer } from 'node:buffer'

const require = createRequire(import.meta.url)
let chromium
try { chromium = require('playwright').chromium } catch { /* optional browser */ }
async function mount(t, canvas = false, tree = false) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(1500)
  await page.route('http://fixture/', route => route.fulfill({ contentType: 'text/html', body: '<main style="display:flex;height:95vh"></main>' }))
  if (canvas) {
    const state = {initialized:true, positions:{}, widgets:[{tag:'stars', title:'Favorites', builtin:true, visible:true}]}
    await page.route('**/api/canvas?universe_id=7', route => {
      const cmd = route.request().postDataJSON()
      if (cmd?.action === 'visibility') state.widgets[0].visible = cmd.visible
      if (cmd?.action === 'upsert') state.widgets = [state.widgets[0], {...cmd, builtin:false, visible:true}]
      if (cmd?.action === 'move') state.positions[cmd.tag] = {x:cmd.x,y:cmd.y}
      if (cmd?.action === 'reset') state.positions = {}
      if (cmd?.action === 'remove') state.widgets.pop()
      return route.fulfill({json:state})
    })
  }
  await page.goto('http://fixture/')
  const result = await build({ write: false, bundle: true, jsx: 'automatic', outdir: 'out', stdin: {
    resolveDir: new URL('.', import.meta.url).pathname, loader: 'jsx', contents: `
    import {createRoot} from 'react-dom/client'
    import {useState} from 'react'
    import {UniverseExplorer, UniverseCanvas} from './UniverseExplorer'
    window.events = []
    function Fixture() {
      const [type, create] = useState(null)
      const [category, select] = useState(null)
      if (${canvas}) return <UniverseCanvas universeId={7} items={${tree} ? Array.from({length:18},(_,id)=>({type:'markdown',id,title:'Note '+id,category_id:id===17?2:1})) : []}
        categories={${tree} ? [{id:1,name:'Root'},{id:2,name:'Sub',parent_id:1}] : []} favorites={[]} recent={[]} />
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

async function readingTree(t) {
  const page = await mount(t,true,true)
  await page.emulateMedia({reducedMotion:'reduce'})
  for (let i=0;i<5;i++) await page.getByLabel('Zoom out').click()
  const card = page.locator('.city-world > .city-district').filter({hasText:'Root'})
  await card.hover()
  await page.waitForSelector('[data-reading]')
  return {page,card}
}

test('reading lock survives a neighbor underneath the opening animation', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const full = await card.boundingBox()
  await page.keyboard.press('Escape')
  const small = await card.boundingBox()
  const x = full.x + full.width - 24, y = small.y + small.height/2
  assert.ok(x > small.x + small.width)
  const neighbor = page.locator('.city-world > .city-district').filter({hasText:'Favorites'})
  await neighbor.evaluate((el,[x,y]) => {
    const box = el.getBoundingClientRect(), zoom = box.width/el.offsetWidth
    el.style.translate = `${(x-box.left-10)/zoom}px ${(y-box.top-10)/zoom}px`
  },[x,y])
  await page.mouse.move(1,1)
  await page.emulateMedia({reducedMotion:'no-preference'})
  await card.evaluate(el=>{ el.style.transitionDelay='200ms' })
  await card.hover()
  await page.waitForSelector('[data-reading]')
  assert.ok(await neighbor.evaluate((el,[x,y])=>el.contains(document.elementFromPoint(x,y)),[x,y]))
  await page.mouse.move(x,y)
  await page.waitForTimeout(500)
  assert.equal(await card.getAttribute('data-reading'),'')
  assert.ok(Math.abs((await card.boundingBox()).width-full.width)<1)
  await page.mouse.move(1,1)
  await page.waitForSelector('[data-reading]',{state:'detached'})
})

test('reading waits for a real exit through target loss and minor resize', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const box = await card.boundingBox()
  const clientX = box.x + box.width/2, clientY = box.y + box.height/2
  await page.mouse.move(clientX,clientY)
  await card.dispatchEvent('pointerout',{pointerType:'mouse',clientX,clientY,relatedTarget:null})
  await page.waitForTimeout(300)
  assert.deepEqual(await card.boundingBox(),box)
  const size = page.viewportSize()
  await page.setViewportSize({...size,width:size.width+1})
  await page.waitForTimeout(300)
  assert.ok((await card.boundingBox()).width >= box.width-1)
  await page.mouse.move(1,1)
  await page.waitForSelector('[data-reading]',{state:'detached'})
})

test('hover survives an overlapping minimap and exits beyond the visible card', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const box = await card.boundingBox()
  const x = box.x + box.width - 60, y = box.y + 100
  // Move the real overlay into the card without depending on viewport dimensions.
  await page.locator('.city-minimap').evaluate((map,[x,y]) => {
    Object.assign(map.style,{position:'fixed',left:x+'px',top:y+'px',bottom:'auto',right:'auto'})
  },[x,y])
  await page.mouse.move(x+20,y+20,{steps:8})
  await page.waitForTimeout(300)
  assert.deepEqual(await card.boundingBox(),box)
  await page.mouse.move(x+90,y+20)
  await page.waitForSelector('[data-reading]',{state:'detached'})
})

test('scrolling and crossing the flyout gap preserve focus until leaving the tree', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  await page.mouse.wheel(0,210)
  await page.waitForFunction(()=>document.querySelector('.has-overflow').scrollTop>0)
  const world = page.locator('.city-world')
  const view = await world.evaluate(el=>el.style.transform)
  await card.locator('.city-district-header').first().hover()
  await page.mouse.wheel(0,60)
  await page.waitForTimeout(250)
  assert.equal(await world.evaluate(el=>el.style.transform),view)
  const trigger = card.locator('.city-subcategory-trigger')
  await trigger.click()
  const parent = await card.boundingBox()
  const child = await card.locator('.is-nested.is-expanded').boundingBox()
  const gap = (parent.x + parent.width + child.x)/2
  await page.mouse.move(gap,child.y+20,{steps:6})
  await page.waitForTimeout(350)
  assert.equal(await trigger.getAttribute('aria-expanded'),'true')
  await card.locator('.is-nested .city-district-landmark').hover()
  assert.equal(await card.getAttribute('data-reading'),'')
  await page.mouse.move(1,1)
  await page.waitForFunction(()=>document.querySelector('.city-subcategory-trigger').ariaExpanded==='false')
})

test('pin keeps a container and its open branch enlarged until unpinned', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const width = (await card.boundingBox()).width
  await card.getByRole('button',{name:'Pin container Root'}).click()
  const trigger = card.locator('.city-subcategory-trigger')
  await trigger.click()
  await page.mouse.move(1,1)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(320)
  assert.equal(await trigger.getAttribute('aria-expanded'),'true')
  assert.ok((await card.boundingBox()).width >= width-1)
  await card.getByRole('button',{name:'Unpin container Root'}).click()
  await page.mouse.move(1,1)
  await page.waitForFunction(()=>document.querySelector('.city-subcategory-trigger').ariaExpanded==='false')
  assert.ok((await card.boundingBox()).width < width-1)
})

test('hover magnifies a container without changing the overview or drag scale', {skip:!chromium}, async t => {
  const page = await mount(t,true)
  for (let i=0; i<6; i++) await page.getByLabel('Zoom out').click()
  const card = page.locator('.city-district').first()
  const view = () => page.locator('.city-world').evaluate(el => el.style.transform)
  const overview = await view()
  const before = await card.boundingBox()
  const x = before.x + 10, y = before.y + 8
  await page.mouse.move(x,y)
  await page.waitForFunction(w => document.querySelector('.city-district').getBoundingClientRect().width > w*2.4, before.width)
  assert.equal(await view(),overview)
  await page.mouse.move(1,1)
  await page.waitForFunction(w => Math.abs(document.querySelector('.city-district').getBoundingClientRect().width-w)<0.1, before.width)
  assert.deepEqual(await card.boundingBox(),before)
  await page.mouse.move(x,y)
  await page.waitForFunction(w => document.querySelector('.city-district').getBoundingClientRect().width > w*2.4, before.width)
  await page.mouse.down()
  const start = await card.boundingBox()
  await page.mouse.move(x+50,y+35)
  const moved = await card.boundingBox()
  assert.ok(Math.abs(moved.x-start.x-50)<1 && Math.abs(moved.y-start.y-35)<1)
  await page.mouse.up()
  await page.mouse.move(1,1)
  await page.waitForFunction(w => Math.abs(document.querySelector('.city-district').getBoundingClientRect().width-w)<0.1, before.width)
  const end = await card.boundingBox()
  assert.ok(Math.abs(end.x-before.x-50)<1 && Math.abs(end.y-before.y-35)<1)
  assert.equal(await view(),overview)
})

test('drag from empty header space tracks the pointer before release at different scales', {skip:!chromium}, async t => {
  const page = await mount(t,true)
  await page.getByText('+ Widget').click({trial:true})
  const header = page.locator('.city-district-header').first()
  for (const zoom of ['Zoom out','Zoom in','Zoom in']) {
    await page.getByLabel(zoom).click()
    const {x,y,width} = await header.boundingBox()
    const start = x + width - 12
    await page.mouse.move(start,y+10)
    await page.mouse.down()
    await page.mouse.move(start+50,y+35)
    assert.ok(await page.locator('.city-district.is-dragging-category').count())
    const moved = await header.boundingBox()
    assert.ok(Math.abs(moved.x-x-50)<1 && Math.abs(moved.y-y-25)<1)
    await page.mouse.up()
    await page.getByText('Auto-arrange').click({trial:true})
    assert.ok(Math.abs((await header.boundingBox()).x-x-50)<1)
  }
})

test('auto-arrange clears local drag overrides when server layout is reset', {skip:!chromium}, async t => {
  const page = await mount(t,true)
  const handle = page.locator('.city-district-landmark').first()
  await page.getByText('+ Widget').waitFor()
  await page.waitForFunction(() => !document.querySelector('.canvas-tools button').disabled)
  const {x,y} = await handle.boundingBox()
  await page.mouse.move(x+10,y+10)
  await page.mouse.down()
  await page.mouse.move(x+80,y+15,{steps:4})
  await page.mouse.up()
  assert.ok((await handle.boundingBox()).x > x+40)
  await page.getByText('Auto-arrange').click()
  await page.waitForFunction(() => document.querySelector('.city-district').style.left === '64px')
})

test('create, edit and delete a custom Markdown card', {skip:!chromium}, async t => {
  const page = await mount(t, true)
  await page.getByText('+ Widget',{exact:true}).click()
  const dialog = page.getByRole('dialog',{name:'Add widget'})
  await dialog.getByLabel('Tag').fill('briefing')
  assert.equal(await dialog.getByText('Column').count(),0)
  await dialog.getByTitle('Blue',{exact:true}).click()
  await dialog.getByLabel('Widget title').fill('Brief')
  await page.getByLabel('Markdown content').fill('**Ready**')
  await page.getByText('Save',{exact:true}).click()
  await page.locator('.canvas-note strong').getByText('Ready').waitFor()
  assert.ok((await page.locator('.canvas-note').boundingBox()).height >= 140)
  assert.equal(await page.locator('.city-district-platform[data-bg-color=blue]').count(),1)
  await page.getByLabel('Edit Brief').click()
  assert.equal(await page.locator('.dashboard-tag-readonly').innerText(),'briefing')
  assert.equal(await page.getByTitle('Blue',{exact:true}).getAttribute('aria-checked'),'true')
  await page.getByLabel('Markdown content').fill('**Updated**')
  await page.getByText('Save',{exact:true}).click()
  await page.locator('.canvas-note strong').getByText('Updated').waitFor()
  await page.getByLabel('Edit Brief').click()
  page.once('dialog', dialog => dialog.accept())
  await page.getByText('Delete',{exact:true}).click()
  await page.locator('.canvas-note').waitFor({state:'detached'})
})

test('hide and restore activity widgets without losing the controls on an empty canvas', {skip:!chromium}, async t => {
  const page = await mount(t, true)
  await page.getByRole('button',{name:'Widgets',exact:true}).click()
  const box = page.getByRole('checkbox',{name:'Favorites'})
  await box.click()
  await page.locator('.city-empty').waitFor()
  assert.equal(await box.isChecked(),false)
  await box.click()
  await page.locator('.city-district-landmark').waitFor()
})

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
