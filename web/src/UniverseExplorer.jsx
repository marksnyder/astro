import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatCategoryHierarchyLabel, getCategoryAncestorChain } from './categoryHierarchy'
import { createItem } from './explorerCreate'
import CategoryCanvas from './categoryCanvas/CategoryCanvas'
import { CanvasItemRow, ActionIconButton } from './categoryCanvas/CanvasItemRow'
import {WidgetMarkdown} from './Dashboard'
import CanvasWidgetEditor from './CanvasWidgetEditor'
import useCanvasWidgets from './useCanvasWidgets'
import './UniverseExplorer.css'

const keyOf = item => item && `${item.type}:${item.id}`
const labels = { markdown: 'Markdown', document: 'Document', link: 'Link', diagram: 'Diagram', table: 'Table', script: 'Script' }
const types = Object.keys(labels)

function ItemMenu({item, onPin, onDelete, onBrowse, canvas = false}) {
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
      <button onClick={() => run(() => onPin(item))}>{item.pinned ? 'Unpin from header' : 'Pin to header'}</button>
      <button onClick={() => run(() => onBrowse(item.type))}>Browse {labels[item.type]}s</button>
      <button className="item-delete" onClick={() => run(() => onDelete(item))}>Delete {item.type}</button>
    </div>}
  </>
}

function Row({ item, active, onOpen, favorites, onFavorite, ...actions }) {
  const starred = favorites.includes(keyOf(item))
  return <div className="ue-row">
    <button className="ue-item" aria-current={keyOf(active) === keyOf(item) ? 'page' : undefined}
      onClick={event => onOpen(item, event.detail === 1)} title={item.title}>
      <small>{item.type}</small><span>{item.title}</span>
    </button>
    <button aria-label={starred ? `Remove ${item.title} from favorites` : `Add ${item.title} to favorites`}
      onClick={() => onFavorite(item)}>{starred ? '★' : '☆'}</button>
    <ItemMenu item={item} {...actions} />
  </div>
}

export function UniverseCanvas(props) {
  const [draft, setDraft] = useState(null)
  const index = new Map(props.items.map(item => [keyOf(item), item]))
  const resolve = keys => [...new Set(keys)].map(key => index.get(key)).filter(Boolean)
  const modified = props.items.filter(item => Number.isFinite(Date.parse(item.updated_at)))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)).slice(0, 6)
  const {state, busy, error, save} = useCanvasWidgets(props.universeId)
  const positions = state?.positions ?? {}
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState(null)
  const [generation, setGeneration] = useState(0)
  const [query, setQuery] = useState('')
  const activity = [
    {id:'stars', name:'Favorites', emoji:'★', rows:resolve(props.favorites), hint:'Star an item to add it here'},
    {id:'views', name:'Recently viewed', emoji:'◷', rows:resolve(props.recent).slice(0, 6), hint:'Open an item to see it here'},
    {id:'changes', name:'Recently modified', emoji:'✎', rows:modified, hint:'No changes yet'},
  ]
  const sections = activity.filter(section => !state || state.widgets.some(w => w.tag === section.id && w.visible))
  const rows = sections.flatMap(({id, rows, hint}) => rows.length
    ? rows.map(item => ({group:id, item})) : [{group:id, hint}])
  const custom = new Map()
  for (const widget of state?.widgets ?? []) {
    if (widget.builtin || !widget.visible) continue
    custom.set(widget.tag, widget)
    sections.push({id:widget.tag, name:widget.title || widget.tag, emoji:'✎'})
    rows.push({group:widget.tag, widget, hint:widget.title || widget.tag})
  }
  const stars = new Set(props.favorites)
  return <div className="universe-canvas">
    {draft && <NewItem {...props} categoryId={draft.categoryId} createType={draft.type}
      onTypeChange={type=>setDraft({...draft,type})} onCreate={()=>setDraft(null)} />}
    <div className="canvas-tools">
      <input type="search" placeholder="Highlight title or type" aria-label="Highlight on canvas" value={query} onChange={e => setQuery(e.target.value)} />
      <button disabled={!state} aria-expanded={menu} onClick={() => setMenu(!menu)}>Widgets</button>
      <button disabled={!state || !!editing} onClick={() => setEditing({title:'', body:''})}>+ Widget</button>
      <button disabled={!state || busy} onClick={() => save({action:'reset'})}>Auto-arrange</button>
      {error && <span role="alert">{error}</span>}
    </div>
    {editing && <CanvasWidgetEditor widget={editing} widgets={state.widgets} error={error}
      close={() => setEditing(null)} busy={busy} save={save} />}
    {menu && <div className="canvas-choices">
      {state.widgets.map(w => <label key={w.tag}><input type="checkbox" checked={w.visible} disabled={busy}
        onChange={e => save({action:'visibility',tag:w.tag,visible:e.target.checked})} />{w.title || w.tag}</label>)}
    </div>}

    <div style={{position:'relative', flex:1}}>
      <CategoryCanvas key={generation} universeId={props.universeId} contentType="universe"
        categories={[...sections, ...props.categories]} items={[...rows, ...props.items.map(item => ({item}))]}
        getCategoryId={row => row.group ?? row.item.category_id}
        getItemId={row => `${row.group ?? 'content'}:${keyOf(row.item)}`}
        getItemTitle={row => row.item?.title ?? row.hint}
        getItemSearchText={row => row.item ? `${row.item.title} ${row.item.type}` : row.hint}
        query={query} positionMap={positions} uncategorizedPos={positions.uncategorized}
        onMoveCategory={async (tag,x,y) => { if (!await save({action:'move',tag,x,y})) setGeneration(n => n+1) }}
        getCategoryBackground={category => custom.get(category.id)?.bg_color}
        renderCategoryActions={category => {
          const widget = custom.get(category.id)
          if (category.isUncategorized || props.categories.some(c=>c.id === category.key)) {
            const label = `Add item to ${category.name}`
            return <button type="button" className="canvas-add" aria-label={label} title={label}
              onPointerDown={e=>e.stopPropagation()} onClick={e=>{
                e.stopPropagation()
                setDraft({type:'markdown',categoryId:category.isUncategorized ? null : category.key})
              }}>+</button>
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
          const starred = stars.has(keyOf(item))
          return <CanvasItemRow key={node.id} {...style} node={{...node,item}} title={item.title}
            subtitle={labels[item.type]} onOpen={props.onOpen}
            actions={<><ActionIconButton title={starred ? `Remove ${item.title} from favorites` : `Add ${item.title} to favorites`}
              onClick={() => props.onFavorite(item)}>{starred ? '★' : '☆'}</ActionIconButton>
              <ItemMenu {...props} item={item} canvas /></>} />
        }} />
    </div>
  </div>
}

function tree(categories, items) {
  const roots = new Map()
  const loose = { name: 'Uncategorized', id: null, children: new Map(), items: [] }
  for (const item of [...items].sort((a, b) => a.title.localeCompare(b.title))) {
    let branch = roots
    let node = loose
    for (const category of getCategoryAncestorChain(categories, item.category_id)) {
      if (!branch.has(category.id)) branch.set(category.id, { ...category, children: new Map(), items: [] })
      node = branch.get(category.id)
      branch = node.children
    }
    node.items.push(item)
  }
  if (loose.items.length) roots.set(null, loose)
  return roots
}

function Branches({ nodes, context }) {
  return [...nodes.values()].map(node => <Folder key={node.id ?? 'loose'} node={node} context={context} />)
}

function Folder({ node, context }) {
  const key = `astro:explorer:${context.universeId}:folder:${node.id}`
  const [expanded, setExpanded] = useState(() => {
    try { return globalThis.localStorage?.getItem(key) !== 'closed' } catch { return true }
  })
  useEffect(() => {
    try {
      if (expanded) localStorage.removeItem(key)
      else localStorage.setItem(key, 'closed')
    } catch { /* Optional local layout */ }
  }, [key, expanded])
  return <div>
    <button className="ue-folder" aria-expanded={expanded} aria-pressed={context.categoryId === node.id}
      onClick={() => { setExpanded(!expanded); context.onCategory(node.id) }}>
      {expanded ? '▾' : '▸'} {node.emoji} {node.name}
    </button>
    <div hidden={!expanded} className="ue-indent">
      <Branches nodes={node.children} context={context} />
      {node.items.map(item => <Row key={keyOf(item)} {...context} item={item} />)}
    </div>
  </div>
}

export function UniverseExplorer(props) {
  return <Explorer {...props} />
}

function NewItem({ createType: type, onTypeChange, categories, categoryId, universeId, onCreate, onOpen, onRefresh }) {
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
      item = await createItem(type, universeId, new FormData(event.currentTarget))
      if (!dialog.current) return
      setSaved(true)
      await onRefresh()
      if (!dialog.current) return
      if (item.warning) {
        setError(item.warning)
        return
      }
      onCreate(null)
      onOpen(item, false)
    } catch (err) {
      setError(item ? `${item.warning || 'Item saved.'} Refresh failed: ${err.message}` : err.message)
    } finally {
      setBusy(false)
    }
  }

  return <dialog className="ue-modal" ref={dialog} aria-label={`New ${labels[type]}`}
    onCancel={event => { event.preventDefault(); if (!busy) onCreate(null) }}>
    <form onSubmit={submit}>
      <h3>New {labels[type]}</h3>
      {onTypeChange && <label>Item type<select value={type} disabled={busy || saved}
        onChange={e=>{ setError(''); onTypeChange(e.target.value) }}>
        {types.map(value=><option key={value} value={value}>{labels[value]}</option>)}
      </select></label>}
      {type === 'document' ? <label key="file">File<input type="file" name="file" required /></label>
        : <label key="title">Title<input name="title" pattern=".*\S.*" required /></label>}
      {type === 'link' && <label>URL<input name="url" type="url" pattern="https?://.+" placeholder="https://" required /></label>}
      <label>Category<select name="category" defaultValue={categoryId ?? ''}>
        <option value="">Uncategorized</option>
        {categories.map(c => <option key={c.id} value={c.id}>{formatCategoryHierarchyLabel(categories, c.id)}</option>)}
      </select></label>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button disabled={busy} type="button" onClick={() => onCreate(null)}>{saved ? 'Close' : 'Cancel'}</button>
        {!saved && <button disabled={busy}>{busy ? 'Creating…' : 'Create'}</button>}
      </footer>
    </form>
  </dialog>
}

function Explorer(props) {
  const [menu, setMenu] = useState(false)
  const [filter, setFilter] = useState(props.panel?.filter ?? '')
  const visible = filter ? props.items.filter(item => item.type === filter) : props.items
  const storageKey = `astro:explorer:${props.universeId}:collapsed`
  const [collapsed, setCollapsed] = useState(() => {
    if (props.panel?.collapsed != null) return props.panel.collapsed
    try { return globalThis.localStorage?.getItem(storageKey) === 'true' } catch { return false }
  })
  function toggle() {
    setMenu(false)
    setCollapsed(!collapsed)
    props.setPanel?.({collapsed:!collapsed, filter})
    try { localStorage.setItem(storageKey, String(!collapsed)) } catch { /* Storage disabled */ }
  }
  return <aside className="ue-panel" aria-label="Explorer" data-collapsed={collapsed}>
    <header><button aria-label={`${collapsed ? 'Expand' : 'Collapse'} Explorer`} aria-expanded={!collapsed} onClick={toggle}>{collapsed ? '»' : '«'}</button>
      {!collapsed && <strong>Explorer</strong>}
      {!collapsed && <div className="ue-new" onKeyDown={e => { if (e.key === 'Escape') setMenu(false) }}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false) }}>
        <button aria-expanded={menu} onClick={() => setMenu(!menu)}>+ New</button>
        {menu && <div>{types.map(type => <button key={type} onClick={() => {
          setMenu(false)
          props.onCreate(type)
        }}>{labels[type]}</button>)}</div>}
      </div>}
    </header>
    {types.includes(props.createType) && <NewItem key={props.createType} {...props} />}
    <nav hidden={collapsed}>
      <select aria-label="Filter by type" value={filter} onChange={e => { setFilter(e.target.value); props.setPanel?.({collapsed, filter:e.target.value}) }}>
        <option value="">All types</option>
        {types.map(type => <option key={type} value={type}>{labels[type]}s</option>)}
      </select>
      {filter ? <button onClick={() => props.onBrowse(filter)}>Browse {labels[filter]}s</button> :
        <details className="ue-browse"><summary>Browse by type</summary>
          {types.map(type => <button key={type} onClick={() => props.onBrowse(type)}>{labels[type]}s</button>)}
        </details>}
      <button onClick={() => props.onBrowse('categories')}>Manage categories</button>
      <Branches nodes={tree(props.categories, visible)} context={props} />
      {!visible.length && <p>No items</p>}
    </nav>
  </aside>
}
