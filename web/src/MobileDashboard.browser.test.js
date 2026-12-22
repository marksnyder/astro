import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'

let chromium
try { chromium = createRequire(import.meta.url)('playwright').chromium } catch { /* optional */ }

test('mobile Dashboard snaps each column within both gutters even with wide content', {skip:!chromium}, async t => {
  const browser = await chromium.launch()
  t.after(()=>browser.close())
  const page = await browser.newPage({isMobile:true,hasTouch:true})
  const columns = ['Short', `<pre>${'w'.repeat(112)}</pre>`, 'x'.repeat(160), '<img width="900" height="30" alt="Wide">']
  await page.setContent(`<meta name="viewport" content="width=device-width,initial-scale=1">
    <div class="m-dashboard-shell" style="height:100vh">
      <div class="dashboard-panel dashboard-panel--mobile"><div class="dashboard-grid">
        ${columns.map(content=>`<div class="dashboard-column-wrap"><div class="dashboard-column">
          <article class="dashboard-widget"><div class="dashboard-widget-body markdown-body">${content}</div></article>
        </div></div>`).join('')}
      </div></div>
    </div>`)
  for (const file of ['index.css','App.css','MobileApp.css']) {
    await page.addStyleTag({content:await readFile(new URL(file,import.meta.url),'utf8')})
  }
  for (const width of [375,320,844,393]) {
    await page.setViewportSize({width,height:width>600 ? 390 : 844})
    for (const column of await page.locator('.dashboard-column-wrap').all()) {
      await column.evaluate(el=>el.scrollIntoView({inline:'start',behavior:'instant'}))
      const box = await column.boundingBox()
      assert.ok(Math.abs(box.x-12)<=1 && Math.abs(width-box.x-box.width-12)<=1, JSON.stringify({width,box}))
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
    }
  }
})
