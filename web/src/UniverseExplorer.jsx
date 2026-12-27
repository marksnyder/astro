import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatCategoryHierarchyLabel } from './categoryHierarchy'
import { createItem } from './explorerCreate'
import CategoryCanvas from './categoryCanvas/CategoryCanvas'
import { CanvasItemRow } from './categoryCanvas/CanvasItemRow'
import {EmojiPopover} from './CategoryTree'
import {BgColorPopover, WidgetMarkdown} from './Dashboard'
import CanvasWidgetEditor from './CanvasWidgetEditor'
import useCanvasWidgets from './useCanvasWidgets'
import './UniverseExplorer.css'

const keyOf = item => item && `${item.type}:${item.id}`
const labels = { markdown: 'Markdown', document: 'Document', link: 'Link', diagram: 'Diagram', table: 'Table', script: 'Script' }
const types = Object.keys(labels)

function ItemMenu({item, onPin, onDelete, onEditLink, canvas = false}) {
  const menu = useRef(null)
  const trigger = useRef(null)
  const [open, setOpen] = useState(false)
  function show(event) {
    event.stopPropagation()
    setOpen(value => !value)
  }
  useLayoutEffect(() => {
    if (!open) return
    const rect = trigger.current.getBoundingClientRect()
    const el = menu.current
    el.showPopover()
    el.style.left = `${Math.max(4, Math.min(innerWidth - el.offsetWidth - 4, rect.right - el.offsetWidth))}px`
    el.style.top = `${rect.bottom + el.offsetHeight < innerHeight ? rect.bottom : Math.max(4, rect.top - el.offsetHeight)}px`
    el.querySelector('button').focus()
  }, [open])
  function run(fn) {
    setOpen(false)
    trigger.current.focus()
    fn()
  }
  return <>
    <button ref={trigger} className={canvas ? 'city-item-action' : 'ue-more'} aria-label={`Actions for ${item.title}`}
      aria-expanded={open} title="Item actions" onClick={show}>•••</button>
    {open && <div className="item-menu" ref={menu} popover="auto" onToggle={e => setOpen(e.newState === 'open')}
      onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
      {item.type === 'link' && <button onClick={() => run(() => onEditLink(item))}>Edit Link</button>}
      <button onClick={() => run(() => onPin(item))}>{item.pinned ? 'Unpin from header' : 'Pin to header'}</button>
      <button className="item-delete" onClick={() => run(() => onDelete(item))}>Delete {item.type}</button>
    </div>}
  </>
}

const icons = {
  markdown:'M2 5h20v14H2z M5 15V9l3 3 3-3v6 M17 9v6m-2-2 2 2 2-2',
  document:'M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8 M8 16h6',
  diagram:'M9 3h6v5H9z M12 8v5 M5 16v-3h14v3 M2 16h6v5H2z M16 16h6v5h-6z',
  table:'M2 4h20v16H2z M2 9h20 M2 14h20 M9 9v11',
  script:'M7 7l-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
  link:'M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2',
}
function ItemIcon({type}) {
  return <svg role="img" aria-label={labels[type]} width="17" height="17" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
    <title>{labels[type]}</title><path d={icons[type]} />
  </svg>
}

export function UniverseCanvas(props) {
  return <Explorer key={props.universeId} {...props} />
}

function Explorer(props) {
  const storageKey = `astro-explorer:${props.universeId}:categories`
  const [prefs,setPrefs] = useState(()=>{
    try { return JSON.parse(localStorage.getItem(storageKey)) || {} } catch { return {} }
  })
  function update(changes) {
    const next = {...prefs,...changes}
    setPrefs(next)
    try { localStorage.setItem(storageKey,JSON.stringify(next)) } catch { /* session only */ }
  }
  const hidden = new Set(Array.isArray(prefs.hidden) ? prefs.hidden : [])
  const children = new Map()
  const byId = new Map()
  for (const category of props.categories) {
    byId.set(category.id,category)
    if (!children.has(category.parent_id)) children.set(category.parent_id,[])
    children.get(category.parent_id).push(category.id)
  }
  // Keep explicit choices separate from descendants hidden by inheritance.
  const excluded = new Set(prefs.showHidden ? [] : hidden)
  for (const id of excluded) {
    for (const child of children.get(id) || []) excluded.add(child)
  }
  const categories = props.categories.filter(c=>!excluded.has(c.id)).map(c=>({
    ...c,hidden:hidden.has(c.id),background:prefs.colors?.[c.id] || undefined,
  }))
  const items = props.items.filter(item=>!excluded.has(item.category_id))
  const [draft, setDraft] = useState(null)
  const {state, busy, error, save} = useCanvasWidgets(props.universeId)
  const positions = state?.positions ?? {}
  const [editing, setEditing] = useState(null)
  const [generation, setGeneration] = useState(0)
  const sections = []
  const rows = []
  const custom = new Map()
  for (const widget of state?.widgets ?? []) {
    if (widget.builtin || !widget.visible) continue
    custom.set(widget.tag, widget)
    sections.push({id:widget.tag, name:widget.title || widget.tag, emoji:'✎'})
    rows.push({group:widget.tag, widget, hint:widget.title || widget.tag})
  }

  return <div className="universe-canvas">
    {draft && <NewItem {...props} categories={categories} categoryId={draft.categoryId} createType={draft.type}
      editLink={draft.link} onTypeChange={type=>setDraft({...draft,type})} onCreate={()=>setDraft(null)} />}
    <div className="canvas-tools">
      <button aria-label="Add root category" onClick={()=>props.onCategoryAction('add',{parentId:null})}>+ Category</button>
      <button onClick={()=>setDraft({type:'markdown',categoryId:null})}>+ Item</button>
      <button disabled={!state || !!editing} onClick={() => setEditing({title:'', body:''})}>+ Widget</button>
      <button disabled={!state || busy} onClick={() => save({action:'reset'})}>Auto-arrange</button>
      <label><input type="checkbox" checked={!!prefs.showHidden} onChange={e=>update({showHidden:e.target.checked})}/> Show hidden</label>
      {error && <span role="alert">{error}</span>}
    </div>
    {editing && <CanvasWidgetEditor widget={editing} widgets={state.widgets} error={error}
      close={() => setEditing(null)} busy={busy} save={save} />}

    <div style={{position:'relative', flex:1}}>
      <CategoryCanvas key={generation} universeId={props.universeId} contentType="universe"
        emptyBody="Add a category or item to get started in Explorer."
        categories={[...sections, ...categories]} items={[...rows, ...items.map(item => ({item}))]}
        getCategoryId={row => row.group ?? row.item.category_id}
        getItemId={row => `${row.group ?? 'content'}:${keyOf(row.item)}`}
        getItemTitle={row => row.item?.title ?? row.hint}
        positionMap={positions} uncategorizedPos={positions.uncategorized}
        onMoveCategory={async (tag,x,y) => { if (!await save({action:'move',tag,x,y})) setGeneration(n => n+1) }}
        getCategoryBackground={category => custom.get(category.id)?.bg_color || prefs.colors?.[category.key] || undefined}
        renderCategoryActions={(category, context) => {
          const detail = context?.detail
          const widget = custom.get(category.id)
          const source = byId.get(category.key)
          if (category.isUncategorized || source) {
            const label = `Add item to ${category.name}`
          const empty = !children.has(category.key) && !category.itemNodes.length
          const isHidden = hidden.has(category.key)
          return <div className="category-actions" onPointerDown={e=>e.stopPropagation()}>
            {detail && source && <>
              <EmojiPopover key={source.id} emoji={source.emoji} triggerEmoji="☺"
                onSelect={emoji=>props.onCategoryAction('emoji',{id:source.id,emoji})}
                onClear={()=>props.onCategoryAction('emoji',{id:source.id,emoji:null})} />
            </>}
            {detail && <BgColorPopover value={prefs.colors?.[category.key]}
                onChange={color=>update({colors:{...prefs.colors,[category.key]:color}})}>
                {context.accents && <><span className="accent-label">Accent</span>{context.accents}</>}
              </BgColorPopover>}
            {detail && source && <>
              <button title={isHidden ? 'Show category' : 'Hide category'} aria-label={`${isHidden ? 'Show' : 'Hide'} ${category.name}`} onClick={()=>{
                if (isHidden) hidden.delete(source.id)
                else hidden.add(source.id)
                update({hidden:[...hidden]})
                if (!prefs.showHidden) context.close()
              }}>
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>
                  {!isHidden && <path d="M3 3l18 18"/>}
                </svg>
              </button>
            </>}
            <button type="button" className="canvas-add" aria-label={label} title={label}
              onClick={()=>setDraft({type:'markdown',categoryId:category.isUncategorized ? null : category.key})}>+</button>
            {!category.isUncategorized && <>
              <button className="canvas-add" title="Add subcategory" aria-label={`Add subcategory to ${category.name}`}
                onClick={()=>props.onCategoryAction('add',{parentId:category.key})}>
                <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2" aria-hidden="true">
                  <path d="M2 5h8l2 3h10v12H2z M12 11v6m-3-3h6" />
                </svg>
              </button>
              {empty && <button type="button" className="canvas-add category-delete" title="Delete empty category" aria-label={detail ? 'Delete category' : `Delete ${category.name}`}
                onClick={()=>props.onCategoryAction('delete',{id:category.key,name:category.name})}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
                </svg>
              </button>}
            </>}
          </div>
          }
          return widget && <button className="canvas-edit" aria-label={`Edit ${widget.title || widget.tag}`} disabled={!!editing}
            onClick={() => setEditing(widget)}>Edit</button>
        }}
        renderItem={({node, ...style}) => {
          const widget = node.item.widget
          if (widget) return <div className="canvas-note markdown-body" key={node.id} style={{height:node.height}} onPointerDown={e => e.stopPropagation()}>
            <WidgetMarkdown>{widget.body || '_Empty widget_'}</WidgetMarkdown>
          </div>
          const {item, hint} = node.item
          if (!item) return <span key={node.id} className="canvas-hint">{hint}</span>

          return <CanvasItemRow key={node.id} {...style} node={{...node,item}} title={item.title}
            icon={<ItemIcon type={item.type}/>} onOpen={props.onOpen}
            actions={<ItemMenu {...props} item={item} canvas
              onEditLink={link=>setDraft({type:'link',categoryId:link.category_id,link})} />} />
        }} />
    </div>
  </div>
}

export function NewItem({ createType: type, editLink, onTypeChange, categories, categoryId, universeId, onCreate, onOpen, onRefresh }) {
  const heading = editLink ? 'Edit Link' : `New ${labels[type]}`
  const dialog = useRef(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const current = dialog.current
    current.showModal()
    return () => current.close()
  }, [])

  async function submit(event) {
    event.preventDefault()
    if (busy || saved) return
    setBusy(true)
    setError('')
    let item
    try {
      item = await createItem(type, universeId, new FormData(event.currentTarget), editLink?.id)
      if (!dialog.current) return
      setSaved(true)
      await onRefresh()
      if (!dialog.current) return
      if (item.warning) {
        setError(item.warning)
        return
      }
      onCreate(null)
      if (!editLink) onOpen(item, false)
    } catch (err) {
      setError(item ? `${item.warning || 'Item saved.'} Refresh failed: ${err.message}` : err.message)
    } finally {
      setBusy(false)
    }
  }

  return <dialog className="ue-modal" ref={dialog} aria-label={heading}
    onCancel={event => { event.preventDefault(); if (!busy) onCreate(null) }}>
    <form onSubmit={submit}>
      <h3>{heading}</h3>
      {!editLink && onTypeChange && <label>Item type<select value={type} disabled={busy || saved}
        onChange={e=>{ setError(''); onTypeChange(e.target.value) }}>
        {types.map(value=><option key={value} value={value}>{labels[value]}</option>)}
      </select></label>}
      {type === 'document' ? <label key="file">File<input type="file" name="file" required /></label>
        : <label key="title">Title<input name="title" defaultValue={editLink?.title} pattern=".*\S.*" required /></label>}
      {type === 'link' && <label>URL<input name="url" defaultValue={editLink?.url} type="url" pattern="https?://.+" placeholder="https://" required /></label>}
      <label>Category<select name="category" defaultValue={categoryId ?? ''}>
        <option value="">Uncategorized</option>
        {categories.map(c => <option key={c.id} value={c.id}>{formatCategoryHierarchyLabel(categories, c.id)}</option>)}
      </select></label>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button disabled={busy} type="button" onClick={() => onCreate(null)}>{saved ? 'Close' : 'Cancel'}</button>
        {!saved && <button disabled={busy}>{editLink ? (busy ? 'Saving…' : 'Save') : (busy ? 'Creating…' : 'Create')}</button>}
      </footer>
    </form>
  </dialog>
}
