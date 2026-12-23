// Run with Playwright on NODE_PATH; uses an isolated browser and in-memory bundle.
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Buffer } from 'node:buffer'

const require = createRequire(import.meta.url)
let chromium
try { chromium = require('playwright').chromium } catch { /* optional browser */ }
async function mount(t, canvas = false, tree = false, extraFolders = 0, loose = false) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(1500)
  await page.route('http://fixture/', route => route.fulfill({ contentType: 'text/html', body: '<main style="display:flex;height:95vh"></main>' }))
  if (canvas) {
    const state = {initialized:true, positions:{}, widgets:[{tag:'builtin', title:'Builtin', builtin:true, visible:true}]}
    await page.route('**/api/canvas?universe_id=*', route => {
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
    import {NewItem, UniverseCanvas} from './UniverseExplorer'
    window.events = []
    function Fixture() {
      const [type, create] = useState(null)
      const category = 2
      const [universe,switchTo] = useState(7)
      window.switchTo = switchTo
      if (${canvas}) return <UniverseCanvas universeId={universe} items={${tree} && universe===7 ? Array.from({length:18},(_,id)=>({type:'markdown',id,title:'Note '+id,category_id:${loose} && id===0?null:id===17?2:1})) : []}
        onCategoryAction={(action,payload)=>events.push([action,payload])}
        categories={${tree} ? [{id:1,name:'Root',emoji:'🌲'},{id:2,name:'Sub',emoji:'🍃',parent_id:1},{id:3,name:'Empty',parent_id:1},
          ...Array.from({length:${extraFolders}},(_,i)=>({id:4+i,name:'Team '+i,parent_id:1}))] : []}
        recent={[]} onRefresh={()=>events.push("refresh")} onOpen={item=>events.push(item.title)} />
      return !type ? <button onClick={()=>create("markdown")}>+ New</button> : <NewItem onTypeChange={create} items={['markdown','script','document','diagram','table','link'].map(type => ({type,id:1,title:type+' title',category_id:2}))}
        categories={[{name:'Parent',id:1},{name:'Child',id:2,parent_id:1}]} universeId={7}
        createType={type} onCreate={create} categoryId={category}
        onRefresh={() => events.push('refresh')}
        onBrowse={type => events.push(type)} onOpen={(item, preview=false) => events.push([item.type,item.id,preview])} />
    }
    createRoot(document.querySelector('main')).render(<Fixture/>)` } })
  for (const file of result.outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({content:file.text})
    else await page.addScriptTag({content:file.text})
  }
  return page
}

test('root card fits every subcategory and opens the last directly', {skip:!chromium}, async t => {
  const page = await mount(t,true,true,10)
  const rows = page.locator('.city-district .board-rows').filter({has:page.getByLabel('Sub',{exact:true})})
  await rows.waitFor()
  const folders = rows.locator('.board-folder')
  assert.equal(await folders.count(),12)
  assert.ok(await rows.evaluate(el=>el.scrollHeight <= el.clientHeight))
  const last = folders.last()
  const name = await last.getAttribute('aria-label')
  await last.click()
  await page.getByRole('dialog').getByRole('heading',{name,exact:true}).waitFor()
})

async function readingTree(t) {
  const page = await mount(t,true,true)
  await page.emulateMedia({reducedMotion:'reduce'})
  for (let i=0;i<5;i++) await page.getByLabel('Zoom out').click()
  const card = page.locator('.city-world > .city-district').filter({hasText:'Root'})
  return {page,card}
}

test('quick add uses the Canvas category and nested destination without dragging', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const box = await card.boundingBox()
  assert.equal(await page.getByLabel('Add item to Builtin').count(),0)
  assert.equal(await card.locator('.category-actions').evaluate(el=>getComputedStyle(el).opacity),'0')
  await card.hover()
  assert.equal(await card.locator('.category-actions').evaluate(el=>getComputedStyle(el).opacity),'1')
  await card.getByLabel('Add item to Root').click()
  const dialog = page.locator('dialog.ue-modal')
  assert.equal(await dialog.getByLabel('Category').inputValue(),'1')
  assert.equal(await dialog.getByLabel('Item type').locator('option').count(),6)
  await dialog.getByLabel('Item type').selectOption('link')
  await dialog.getByLabel('URL').waitFor()
  await dialog.getByText('Cancel').click()
  assert.deepEqual(await card.boundingBox(),box)
  await card.getByLabel('Sub',{exact:true}).click()
  await page.getByLabel('Add item to Sub').click()
  assert.equal(await dialog.getByLabel('Category').inputValue(),'2')
  let data
  await page.route('**/api/markdowns?universe_id=7',route=>{
    data = route.request().postDataJSON()
    return route.fulfill({json:{id:999}})
  })
  await dialog.getByLabel('Title').fill('Test note')
  await dialog.getByText('Create',{exact:true}).click()
  await dialog.waitFor({state:'detached'})
  assert.deepEqual(data,{title:'Test note',category_id:2,body:''})
  assert.deepEqual(await page.evaluate(()=>window.events),['refresh','Test note'])
})

test('stable hover, click details, filter, drill down and dismiss', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const box = await card.boundingBox()
  await card.hover()
  await page.waitForTimeout(420)
  assert.deepEqual(await card.boundingBox(),box)
  await card.locator('.city-district-landmark').click()
  const pane = page.getByRole('dialog',{name:'Container details'})
  await pane.getByRole('heading',{name:'Root'}).waitFor()
  await pane.getByRole('searchbox').fill('Note 15')
  assert.equal(await pane.locator('.city-tower').count(),1)
  await pane.getByRole('searchbox').fill('')
  await pane.getByRole('button',{name:'Sub',exact:true}).click()
  await pane.getByText('Note 17',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await pane.waitFor({state:'detached'})
})

test('category details omit display modes and resizing preserves zoom', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const world = page.locator('.city-world')
  const transform = await world.evaluate(el=>el.style.transform)
  await card.locator('.city-district-landmark').click()
  const details = page.getByRole('dialog',{name:'Container details'})
  await details.waitFor()
  assert.equal(await details.getByLabel('Display mode').count(),0)
  assert.equal(await details.getByTitle('Delete empty category').count(),0)
  await page.keyboard.press('Escape')
  const grip = card.getByLabel('Resize Root')
  const box = await card.boundingBox()
  await grip.hover()
  await page.mouse.down()
  const pos = await grip.boundingBox()
  await page.mouse.move(pos.x+pos.width/2+38,pos.y+pos.height/2+10)
  await page.mouse.up()
  assert.ok((await card.boundingBox()).width > box.width+35)
  assert.equal(await world.evaluate(el=>el.style.transform),transform)
})

test('Explorer omits canned cards, supports empty branches and shows type icons', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  assert.equal(await page.getByText('Builtin',{exact:true}).count(),0)
  await page.getByLabel('Add root category').waitFor()
  assert.equal(await card.locator('.city-tower-meta,.canvas-focus-pin').count(),0)
  await card.getByRole('img',{name:'Markdown'}).first().waitFor()
  await card.getByLabel('Empty',{exact:true}).click()
  const dialog = page.getByRole('dialog',{name:'Container details'})
  await dialog.getByLabel('Add subcategory to Empty').waitFor()
  await page.mouse.move(0,0)
  const remove = dialog.getByRole('button',{name:'Delete category',exact:true})
  assert.equal(await remove.locator('svg').count(),1)
  assert.equal(await remove.innerText(),'')
  assert.equal(await remove.evaluate(el=>el.checkVisibility({checkOpacity:true})),true)
  await remove.click()
  assert.deepEqual(await page.evaluate(()=>window.events),[['delete',{id:3,name:'Empty'}]])
  const box = await dialog.boundingBox()
  assert.equal(box.width,1024)
  assert.equal(box.height,576)
})
test('drag from empty header space tracks the pointer before release at different scales', {skip:!chromium}, async t => {
  const page = await mount(t,true,true)
  await page.getByText('+ Widget').click({trial:true})
  const header = page.locator('.city-district-header').first()
  for (const zoom of ['Zoom out','Zoom in','Zoom in']) {
    await page.getByLabel(zoom).click()
    const {x,y,width} = await header.boundingBox()
    const start = x + width / 2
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
  const page = await mount(t,true,true)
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

test('hidden branches and Show hidden persist per universe without orphan rows', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const toggle = page.getByLabel('Show hidden')
  await card.getByLabel('Sub',{exact:true}).click()
  await page.getByLabel('Hide Sub',{exact:true}).click()
  await page.getByRole('dialog').waitFor({state:'detached'})
  assert.equal(await page.locator('.city-district').count(),1)
  assert.equal(await card.locator('.board-folder').count(),1)
  await card.locator('.city-district-landmark').click()
  await page.getByLabel('Hide Root',{exact:true}).click()
  await card.waitFor({state:'detached'})
  assert.equal(await page.getByText('Uncategorized',{exact:true}).count(),0)
  await toggle.check()
  await page.evaluate(()=>window.switchTo(8))
  await page.getByLabel('Sub',{exact:true}).click()
  assert.equal(await toggle.isChecked(),false)
  await page.getByLabel('Hide Sub',{exact:true}).click()
  await card.getByLabel('Empty',{exact:true}).click()
  await page.getByLabel('Hide Empty',{exact:true}).click()
  assert.equal(await card.getByLabel('Delete Root').count(),0)
  await card.locator('.city-district-landmark').click()
  assert.equal(await page.getByTitle('Delete empty category').count(),0)
  await page.evaluate(()=>window.switchTo(7))
  await card.locator('.city-district-landmark').click()
  assert.equal(await toggle.isChecked(),true)
  await page.getByLabel('Show Root',{exact:true}).click()
  await page.keyboard.press('Escape')
  await toggle.uncheck()
  assert.equal(await card.locator('.board-folder').count(),1)
})

test('category emoji and background settings', {skip:!chromium}, async t => {
  const {page,card} = await readingTree(t)
  const platform = card.locator('.city-district-platform')
  const fill = target => target.evaluate(el=>getComputedStyle(el).backgroundColor)
  const defaultFill = await fill(platform)
  assert.equal(defaultFill,'rgba(26, 38, 56, 0.9)')
  assert.equal(await card.evaluate(el=>getComputedStyle(el).opacity),'1')
  assert.equal(await platform.evaluate(el=>getComputedStyle(el).filter),'none')
  const borderMatches = (target, variable) => target.evaluate((el, property)=>{
    const probe = document.createElement('span')
    probe.style.color = `color-mix(in srgb,var(${property}) 45%,transparent)`
    el.append(probe)
    const expected = getComputedStyle(probe).color
    probe.remove()
    return getComputedStyle(el).borderColor === expected
  },variable)
  assert.ok(await borderMatches(platform,'--district-accent'))
  assert.match(await card.innerText(),/🌲/)
  assert.match(await card.locator('.board-folder').first().innerText(),/🍃/)
  await card.locator('.city-district-landmark').click()
  const pane = page.getByRole('dialog')
  assert.equal(await pane.locator('select,form').count(),0)
  await page.addStyleTag({path:new URL('./App.css',import.meta.url).pathname})
  await pane.getByLabel('Background color: Default').click()
  assert.equal(await pane.getByRole('radio').count(),19)
  assert.equal(await pane.getByRole('group',{name:'Accent color'}).getByRole('button').count(),12)
  await pane.getByTitle('Blue',{exact:true}).click()
  const selectedFill = await fill(platform)
  assert.notEqual(selectedFill,defaultFill)
  assert.match(selectedFill,/\/ 0\.9\)$/)
  assert.equal(await fill(pane),selectedFill)
  assert.equal(await platform.getAttribute('data-bg-color'),'blue')
  const blue = 'rgb(145, 186, 255)'
  assert.equal(await platform.evaluate(el=>getComputedStyle(el).borderColor),blue)
  await pane.getByLabel('Close details').click()
  await page.mouse.move(0,0)
  assert.ok(await borderMatches(platform,'--card-color'))
  await card.hover()
  assert.equal(await platform.evaluate(el=>getComputedStyle(el).borderColor),blue)
  await card.locator('.city-district-landmark').click()
  for (const [name,emoji] of [['Root','🌲'],['Sub','🍃']]) {
    if (name==='Sub') await pane.getByLabel(name,{exact:true}).click()
    assert.equal(await fill(pane),selectedFill)
    assert.match(await pane.getByRole('heading').innerText(),new RegExp(emoji))
    const trigger = pane.getByTitle('Change emoji')
    await trigger.click()
    const search = page.locator('em-emoji-picker input[type=search]')
    await search.fill('sparkles')
    await page.locator('em-emoji-picker button[title="Sparkles"]').first().click()
    await trigger.click()
    await page.keyboard.press('Escape')
    await page.locator('em-emoji-picker').waitFor({state:'detached'})
    assert.ok(await pane.isVisible())
  }
  assert.deepEqual(await page.evaluate(()=>window.events),[1,2].map(id=>['emoji',{id,emoji:'✨'}]))
})

test('create, edit and delete a custom Markdown card', {skip:!chromium}, async t => {
  const page = await mount(t, true)
  await page.evaluate(()=>{
    localStorage.setItem('astro-category-canvas-view:8:universe:cards',JSON.stringify({briefing:{mode:'compact',height:84}}))
    window.switchTo(8)
  })
  await page.getByText('+ Widget',{exact:true}).click()
  const dialog = page.getByRole('dialog',{name:'Add widget'})
  await dialog.getByLabel('Tag').fill('briefing')
  assert.equal(await dialog.getByText('Column').count(),0)
  await dialog.getByTitle('Blue',{exact:true}).click()
  await dialog.getByLabel('Widget title').fill('Brief')
  await page.getByLabel('Markdown content').fill('**Ready**')
  await page.getByText('Save',{exact:true}).click()
  await page.locator('.canvas-note strong').getByText('Ready').waitFor()
  assert.doesNotMatch(await page.evaluate(()=>localStorage.getItem('astro-category-canvas-view:8:universe:cards')),/compact/)
  assert.ok((await page.locator('.canvas-note').boundingBox()).height >= 140)
  assert.equal(await page.locator('.city-district-platform[data-bg-color=blue]').count(),1)
  assert.ok((await page.locator('.city-district').boundingBox()).height > 200)
  const edit = page.getByLabel('Edit Brief')
  await page.mouse.move(0,0)
  assert.equal(await edit.evaluate(el=>getComputedStyle(el).opacity),'0')
  await edit.focus()
  assert.equal(await edit.evaluate(el=>getComputedStyle(el).opacity),'1')
  await page.locator('.city-district-landmark').click()
  assert.equal(await page.getByLabel('Display mode').count(),0)
  await page.keyboard.press('Escape')
  await page.locator('.city-district').hover()
  await page.getByLabel('Edit Brief').click()
  assert.equal(await page.locator('.dashboard-tag-readonly').innerText(),'briefing')
  assert.equal(await page.getByTitle('Blue',{exact:true}).getAttribute('aria-checked'),'true')
  await page.getByLabel('Markdown content').fill('**Updated**')
  await page.getByText('Save',{exact:true}).click()
  await page.locator('.canvas-note strong').getByText('Updated').waitFor()
  await page.locator('.city-district').hover()
  assert.equal(await edit.evaluate(el=>getComputedStyle(el).opacity),'1')
  await edit.click()
  page.once('dialog', dialog => dialog.accept())
  await page.getByText('Delete',{exact:true}).click()
  await page.locator('.canvas-note').waitFor({state:'detached'})
})

test('category failure after upload reports partial success without inviting duplicate uploads', {skip: !chromium}, async t => {
  const page = await mount(t)
  await page.route('**/api/documents/upload*', route => route.fulfill({json:{path:'txt/a.txt',name:'a.txt'}}))
  await page.route('**/api/documents/category*', route => route.fulfill({status:400,json:{detail:'Bad category'}}))
  await page.getByText('+ New').click()
  await page.getByLabel('Item type').selectOption('document')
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
  for (const label of ['Markdown','Diagram','Script','Table','Link','Document']) {
    const type = label.toLowerCase()
    await page.getByRole('button',{name:'+ New',exact:true}).click()
    await page.getByLabel('Item type').selectOption(type)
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

test('Uncategorized uses the same persistent background and accent picker', {skip:!chromium}, async t => {
  const page = await mount(t,true,true,0,true)
  const card = page.locator('[data-category-id="uncategorized"]')
  await card.locator('.city-district-landmark').click()
  const pane = page.getByRole('dialog')
  await pane.getByLabel('Background color: Default').click()
  await pane.getByTitle('Indigo',{exact:true}).click()
  assert.equal(await pane.getAttribute('data-bg-color'),'indigo')
  assert.equal(await card.locator('.city-district-platform').getAttribute('data-bg-color'),'indigo')
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('astro-explorer:7:categories')).colors.uncategorized),'indigo')
  assert.equal(await pane.getByTitle('Delete empty category').count(),0)
})
