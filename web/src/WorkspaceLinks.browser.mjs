// From web/: NODE_PATH=<directory containing playwright> node --test src/WorkspaceLinks.browser.mjs
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { existsSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')
let browser, page
before(async () => {
  browser = await chromium.launch()
  page = await browser.newPage()
  page.setDefaultTimeout(1500)
  await page.route('http://localhost/**', route => route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}))
  await page.goto('http://localhost/')
})
after(() => browser?.close())
async function mount(jsx, imports = '') {
  assert.ok(existsSync('src/WorkspaceLinks.jsx'), 'workspace links provider available')
  const bundle = await build({ stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
    import { createRoot } from 'react-dom/client'
    import { WorkspaceLinksProvider, RelatedLinks } from './src/WorkspaceLinks.jsx'
    ${imports}
    const items = [{type:'diagram',id:1,title:'Plan'}, {type:'table',id:1,title:'Rates'}, {type:'document',id:'pdf/a b.pdf',title:'Specs'}]
    window.opened = []
    const show = (uid = 4) => createRoot(document.querySelector('#root')).render(
      <WorkspaceLinksProvider items={items} active={items[0]} universeId={uid} onOpen={item=>window.opened.push(item)}>${jsx}</WorkspaceLinksProvider>)
    show(window.uid)
  `}, jsx:'automatic', write:false, bundle:true,loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'} })
  await page.reload()
  await page.addScriptTag({content:bundle.outputFiles[0].text})
}
test('diagram header adds a typed link, persists locally and opens the exact target', async () => {
  await mount('<RelatedLinks/>')
  await page.getByPlaceholder(/\[\[/).fill('[[rat')
  await page.keyboard.press('Enter')
  await mount('<RelatedLinks/>')
  await page.getByText('Rates',{exact:true}).click()
  assert.deepEqual(await page.evaluate(()=>window.opened),[{type:'table',id:1,title:'Rates'}])
})

test('table string picker replaces query at caret, commits on blur, link click does not edit', async () => {
  await mount(`<TableEditorView categories={[]} table={{id:2,title:'Test',columns:JSON.stringify([{name:'text',type:'string'}])}}/>`, `
    import { TableEditorView } from './src/TablesPanel.jsx'
    window.fetch = async () => Response.json({rows:[{id:3,data:JSON.stringify({text:'see !'})}],total:1})`)
  await page.getByText('see !').click()
  const cell = page.locator('.table-cell-input')
  await cell.press('End')
  await cell.press('ArrowLeft')
  await page.keyboard.type('[[s')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await cell.inputValue(), 'see [[document:pdf%2Fa%20b.pdf]]!')
  await cell.press('Enter')
  await page.getByText('Specs',{exact:true}).click()
  assert.equal(await cell.count(),0)
  assert.equal(await page.evaluate(()=>window.opened[0].type),'document')
})

test('markdown preview opens internal links but leaves code, missing targets and external links intact', async () => {
  await mount(`<MarkdownEditorView categories={[]} previewMode markdown={{id:5,body:'**[[diagram:1]]** \`[[diagram:1]]\` [[script:42]] [web](https://example.org)'}}/>`, `
    import { MarkdownEditorView } from './src/MarkdownsPanel.jsx'
    window.fetch = async () => Response.json([])`)
  await page.getByText('Plan',{exact:true}).click()
  assert.equal(await page.evaluate(()=>window.opened[0].type),'diagram')
  assert.equal(await page.locator('code').textContent(),'[[diagram:1]]')
  assert.equal(await page.getByText('web',{exact:true}).getAttribute('target'),'_blank')
  assert.ok((await page.locator('body').innerText()).includes('[[script:42]]'))
})

test('dashboard widget opens references and inserts from a mouse pick in the body', async () => {
  await mount('<Dashboard universeId={4}/>', `
    import Dashboard from './src/Dashboard.jsx'
    window.fetch = async url => Response.json(url.includes('widgets') ? [{tag:'test',title:'Links',column_index:0,body:'[[table:1]]'}] : [])`)
  await page.getByText('Rates',{exact:true}).click()
  assert.equal(await page.evaluate(()=>window.opened[0].type),'table')
  await page.getByTitle('Edit',{exact:true}).click()
  const body = page.locator('textarea')
  await body.fill('see [[pla')
  await page.getByRole('option',{name:/Plan/}).click()
  await page.keyboard.type('!')
  assert.equal(await body.inputValue(),'see [[diagram:1]]!')
})

for (const kind of ['Markdown','Script']) {
  test(`${kind} CodeMirror completes [[ and opens marked source`, async () => {
    const editor = kind === 'Markdown' ? 'MarkdownEditorView' : 'ScriptEditorView'
    await mount(`<${editor} categories={[]} ${kind.toLowerCase()}={{id:6,title:'A',body:'see ',source:'# see '}}/>`, `
      import { ${editor} } from './src/${kind}sPanel.jsx'
      window.fetch = async () => Response.json([])`)
    await page.locator('.cm-content').click()
    await page.keyboard.press('End')
    await page.keyboard.type('[[rat')
    await page.locator('.cm-tooltip-autocomplete').getByText('Rates',{exact:true}).click()
    assert.equal(await page.locator('.cm-content').textContent(), (kind === 'Script' ? '# ' : '') + 'see [[table:1]]')
    await page.locator('.cm-content .ws-ref').first().click()
    assert.equal(await page.evaluate(()=>window.opened[0].type),'table')
  })
}
