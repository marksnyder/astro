import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { build } from 'esbuild'

let chromium
try { chromium = createRequire(import.meta.url)('playwright').chromium } catch { /* optional browser */ }
const browserTest = chromium ? test : test.skip

async function mount(t, contents) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 680, height: 600 } })
  page.setDefaultTimeout(2500)
  await page.route('http://fixture/', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('http://fixture/')
  const bundle = await build({ write: false, bundle: true, jsx: 'automatic', loader: { '.css': 'empty' }, stdin: {
    resolveDir: new URL('.', import.meta.url).pathname, loader: 'jsx', contents: `
      import {createRoot} from 'react-dom/client'
      const root = createRoot(document.querySelector('main'))
      ${contents}`
  } })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  return page
}

browserTest('Agent Tasks keeps all three actions on one line in a narrow table', async t => {
  const page = await mount(t, `
    import AgentTasksPanel from './AgentTasksPanel'
    window.fetch = async url => Response.json(url === '/api/agent-tasks'
      ? [{id:1, title:'Task', enabled:true, universe_id:1}] : [])
    root.render(<AgentTasksPanel universeId={1} />)`)
  await page.addStyleTag({ path: new URL('./App.css', import.meta.url).pathname })
  const buttons = page.locator('.agent-tasks-actions button')
  await buttons.first().waitFor()
  assert.deepEqual(await buttons.allTextContents(), ['Run', 'Edit', 'Delete'])
  const tops = await buttons.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top))
  assert.equal(new Set(tops).size, 1)
})

for (const surface of ['Dashboard', 'Explorer']) {
  browserTest(`${surface}: fresh editable ID per add, read-only ID on edit`, async t => {
    const page = await mount(t, `
      import {WidgetEditorModal} from './Dashboard'
      import CanvasWidgetEditor from './CanvasWidgetEditor'
      const widgets = [{tag:'existing', body:'text'}]
      window.openEditor = (key, edit) => {
        const widget = edit ? widgets[0] : {tag:''}
        root.render('${surface}' === 'Dashboard'
          ? <WidgetEditorModal key={key} mode={edit ? 'edit' : 'create'} initial={widget} widgets={widgets} />
          : <CanvasWidgetEditor key={key} widget={widget} widgets={widgets} />)
      }`)
    const input = page.getByPlaceholder('unique-id')
    const tags = new Set(['existing', 'uncategorized'])
    for (const key of [1, 2]) {
      await page.evaluate(key => window.openEditor(key, false), key)
      const tag = await input.inputValue()
      assert.match(tag, /^(?!\d+$)[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
      assert.ok(!tags.has(tag))
      tags.add(tag)
      await input.fill('manual-id')
      assert.equal(await input.inputValue(), 'manual-id')
      await page.evaluate(() => window.openEditor(0, true))
      assert.equal(await page.locator('.dashboard-tag-readonly').textContent(), 'existing')
      assert.equal(await input.count(), 0)
    }
  })
}
