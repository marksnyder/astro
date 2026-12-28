import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LinkedMarkdown, PickerInput } from './WorkspaceLinks'
import { CategoryPicker, EmojiPopover } from './CategoryTree'

import { SlackTarget, useSlackTargets } from './SlackTarget'

const COLUMNS = [0, 1, 2, 3]
const REFRESH_MS = 30_000

const DASHBOARD_BG_COLORS = [
  { id: null, label: 'Default', swatch: '#252526', isDefault: true },
  { id: 'slate', label: 'Slate', swatch: '#5a6270' },
  { id: 'red', label: 'Red', swatch: '#c94a52' },
  { id: 'orange', label: 'Orange', swatch: '#d97736' },
  { id: 'yellow', label: 'Yellow', swatch: '#d4b13b' },
  { id: 'green', label: 'Green', swatch: '#3fa368' },
  { id: 'teal', label: 'Teal', swatch: '#38a3b0' },
  { id: 'blue', label: 'Blue', swatch: '#3794ff' },
  { id: 'purple', label: 'Purple', swatch: '#8f6ad4' },
  { id: 'pink', label: 'Pink', swatch: '#cc5a9c' },
  { id: 'graphite', label: 'Graphite', swatch: '#65748a' },
  { id: 'coral', label: 'Coral', swatch: '#e76f61' },
  { id: 'amber', label: 'Amber', swatch: '#d99013' },
  { id: 'lime', label: 'Lime', swatch: '#93bb31' },
  { id: 'emerald', label: 'Emerald', swatch: '#19996b' },
  { id: 'cyan', label: 'Cyan', swatch: '#18a6cc' },
  { id: 'indigo', label: 'Indigo', swatch: '#5968d5' },
  { id: 'violet', label: 'Violet', swatch: '#9843da' },
  { id: 'rose', label: 'Rose', swatch: '#c93968' },
]

function getBgColorMeta(colorId) {
  return DASHBOARD_BG_COLORS.find((c) => c.id === (colorId || null)) || DASHBOARD_BG_COLORS[0]
}

function BgColorSwatches({ value, onChange }) {
  const activeId = value || null
  return (
    <div className="dashboard-color-swatches" role="radiogroup" aria-label="Background color">
      {DASHBOARD_BG_COLORS.map((c) => {
        const selected = activeId === c.id
        return (
          <button
            key={c.id || 'default'}
            type="button"
            role="radio"
            aria-checked={selected}
            className={`dashboard-color-swatch ${c.isDefault ? 'is-default' : ''} ${selected ? 'is-selected' : ''}`}
            style={{ '--swatch-color': c.swatch }}
            title={c.label}
            aria-label={c.label}
            onClick={() => onChange(c.id)}
          />
        )
      })}
    </div>
  )
}

export function BgColorPopover({ value, onChange, children }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const active = getBgColorMeta(value)

  useEffect(() => {
    if (!open) return undefined
    const handlePointerDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) {
        setOpen(false)
      }
    }
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); rootRef.current?.querySelector('button')?.focus() }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  return (
    <div
      ref={rootRef}
      className="dashboard-color-popover-wrap"
      draggable={false}
      onDragStart={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={`dashboard-icon-btn dashboard-color-trigger ${active.isDefault ? 'is-default' : ''}`}
        title={`Background color: ${active.label}`}
        aria-label={`Background color: ${active.label}`}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((prev) => !prev)
        }}
      >
        <span
          className="dashboard-color-dot"
          style={{ '--swatch-color': active.swatch }}
        />
      </button>
      {open && (
        <div
          className="dashboard-color-popover"
          onClick={(e) => e.stopPropagation()}
        >
          <BgColorSwatches
            value={value}
            onChange={(nextColor) => {
              onChange(nextColor)
              setOpen(false)
            }}
          />
          {children}
        </div>
      )}
    </div>
  )
}

function lastCategoryStorageKey(universeId) {
  return `dashboard-md-last-category:${universeId || 1}`
}

function loadLastCategoryId(universeId, categories) {
  try {
    const raw = localStorage.getItem(lastCategoryStorageKey(universeId))
    if (raw == null || raw === '') return null
    const id = Number(raw)
    if (!Number.isFinite(id)) return null
    if (!Array.isArray(categories) || !categories.some((c) => c.id === id)) return null
    return id
  } catch {
    return null
  }
}

function saveLastCategoryId(universeId, categoryId) {
  try {
    const key = lastCategoryStorageKey(universeId)
    if (categoryId == null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(categoryId))
  } catch {
    /* ignore quota / private mode */
  }
}

const IMAGE_LAYOUT_RE = /^(half-left|half-right|50-left|50-right)(?::(.*))?$/i

function parseDashboardImageAlt(alt = '') {
  const match = IMAGE_LAYOUT_RE.exec(alt.trim())
  if (!match) {
    return { layout: 'full', altText: alt }
  }
  const side = match[1].toLowerCase().startsWith('half-right') || match[1].toLowerCase() === '50-right'
    ? 'right'
    : 'left'
  const altText = (match[2] || '').trim()
  return { layout: 'half', float: side, altText }
}

function DashboardMarkdownImage({ alt, ...props }) {
  const { layout, float, altText } = parseDashboardImageAlt(alt || '')
  const className = [
    'dashboard-widget-image',
    layout === 'half' ? 'dashboard-widget-image-half' : 'dashboard-widget-image-full',
    layout === 'half' && float === 'left' ? 'dashboard-widget-image-float-left' : '',
    layout === 'half' && float === 'right' ? 'dashboard-widget-image-float-right' : '',
  ].filter(Boolean).join(' ')

  return (
    <img
      {...props}
      alt={altText}
      loading="lazy"
      className={className}
    />
  )
}

export function WidgetMarkdown({children}) {
  return <LinkedMarkdown components={markdownComponents}>{children}</LinkedMarkdown>
}

function elementProps(props) {
  const attributes = { ...props }
  delete attributes.node // ReactMarkdown's syntax node is not a DOM attribute.
  return attributes
}

const markdownComponents = {
  a: props => <a {...elementProps(props)} target="_blank" rel="noopener noreferrer" />,
  img: props => <DashboardMarkdownImage {...elementProps(props)} />,
}

function itemKey(item) {
  return item.type === 'widget' ? `widget:${item.tag}` : `link:${item.id}`
}

function toBoardItems(widgets, markdownLinks) {
  return [
    ...widgets.map((w) => ({ ...w, type: 'widget' })),
    ...markdownLinks.map((link) => ({ ...link, type: 'markdown_link' })),
  ]
}

function groupByColumn(items) {
  const columns = COLUMNS.map(() => [])
  for (const item of items) {
    const col = Math.min(Math.max(item.column_index ?? 0, 0), 3)
    columns[col].push(item)
  }
  columns.forEach((col) => col.sort((a, b) => (a.sort_order - b.sort_order) || ((a.id ?? 0) - (b.id ?? 0))))
  return columns
}

function buildPlacements(items) {
  const columns = groupByColumn(items)
  const placements = []
  columns.forEach((col, columnIndex) => {
    col.forEach((item, sortOrder) => {
      if (item.type === 'widget') {
        placements.push({
          type: 'widget',
          tag: item.tag,
          column_index: columnIndex,
          sort_order: sortOrder,
        })
      } else {
        placements.push({
          type: 'markdown_link',
          id: item.id,
          column_index: columnIndex,
          sort_order: sortOrder,
        })
      }
    })
  })
  return placements
}

function dropEdgeFromPointer(e) {
  const rect = e.currentTarget.getBoundingClientRect()
  const midY = rect.top + rect.height / 2
  return e.clientY < midY ? 'before' : 'after'
}

function newWidgetTag(widgets) {
  const base = `widget-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`
  const taken = new Set(widgets.map(w => w.tag))
  let tag = base
  for (let n = 2; taken.has(tag); n++) tag = `${base}-${n}`
  return tag
}

export function WidgetEditorModal({ mode, initial, widgets = [], onSave, onClose, canvas = false, onDelete, blocked, busy, saveError }) {
  const [title, setTitle] = useState(initial?.title || '')
  const [tag, setTag] = useState(() => mode === 'create' ? newWidgetTag(widgets) : initial.tag)
  const [body, setBody] = useState(initial?.body || '')
  const [columnIndex, setColumnIndex] = useState(initial?.column_index ?? 0)
  const [bgColor, setBgColor] = useState(initial?.bg_color || null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const bodyRef = useRef(null)
  const selectionRef = useRef({ start: 0, end: 0 })

  const rememberSelection = () => {
    const ta = bodyRef.current
    if (!ta) return
    selectionRef.current = { start: ta.selectionStart, end: ta.selectionEnd }
  }

  const insertEmoji = (emoji) => {
    const ta = bodyRef.current
    const { start, end } = selectionRef.current
    const next = body.slice(0, start) + emoji + body.slice(end)
    setBody(next)
    setTimeout(() => {
      if (!ta) return
      ta.focus()
      const pos = start + emoji.length
      ta.setSelectionRange(pos, pos)
      selectionRef.current = { start: pos, end: pos }
    }, 0)
  }

  const submit = async (e) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      await onSave(canvas
        ? { tag: tag.trim(), title: title.trim(), body, bg_color: bgColor || 'default' }
        : { tag, title: '', body, column_index: Number(columnIndex), bg_color: bgColor })
      onClose()
    } catch (err) {
      setError(err.message || 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="dashboard-modal-overlay" onKeyDown={e => {
      if (e.key === 'Escape' && !e.defaultPrevented && !saving && !busy) onClose()
    }}>
      <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={mode === 'create' ? 'Add widget' : 'Edit widget'}>
        <div className="dashboard-modal-header">
          <h3>{mode === 'create' ? 'Add widget' : 'Edit widget'}</h3>
        </div>
        <form className="dashboard-modal-body" onSubmit={submit}>
          {mode === 'create' ? (
            <label className="dashboard-field">
              <span>Tag</span>
              <input autoFocus value={tag} onChange={(e) => setTag(e.target.value)} placeholder="unique-id" required />
            </label>
          ) : (
            <div className="dashboard-field">
              <span>Tag</span>
              <code className="dashboard-tag-readonly">{initial.tag}</code>
              {!canvas && initial.id != null && <span>Widget ID: {initial.id}</span>}
            </div>
          )}
          {canvas ? (
            <label className="dashboard-field">
              <span>Title</span>
              <input aria-label="Widget title" autoFocus={mode === 'edit'} value={title} onChange={e => setTitle(e.target.value)} placeholder={tag || 'Optional'} />
            </label>
          ) : (
            <label className="dashboard-field">
              <span>Column</span>
              <select value={columnIndex} onChange={(e) => setColumnIndex(e.target.value)}>
                {COLUMNS.map((c) => (
                  <option key={c} value={c}>Column {c + 1}</option>
                ))}
              </select>
            </label>
          )}
          <div className="dashboard-field">
            <span>Background color</span>
            <BgColorSwatches value={bgColor} onChange={setBgColor} />
          </div>
          <label className="dashboard-field dashboard-field-grow">
            <span className="dashboard-field-label-row">
              Markdown body
              <span onMouseDown={rememberSelection}>
                <EmojiPopover
                  triggerEmoji="😀"
                  title="Insert emoji"
                  showClear={false}
                  preserveFocus
                  onSelect={insertEmoji}
                />
              </span>
            </span>
            <PickerInput as="textarea"
              aria-label="Markdown content"
              ref={bodyRef}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onSelect={rememberSelection}
              onClick={rememberSelection}
              onKeyUp={rememberSelection}
              placeholder={'Markdown supported — images, emojis, lists…\n\nFull width:\n![](https://example.com/photo.jpg)\n\nHalf width, text wraps beside it:\n![half-left:Caption](https://example.com/photo.jpg)\n![half-right](https://example.com/other.jpg)'}
              rows={10}
            />
          </label>
          {(blocked || error || saveError) && <p role="alert" className="dashboard-error">{blocked || error || saveError}</p>}
          <div className="dashboard-modal-actions">
            {onDelete && <button type="button" style={{marginRight:'auto'}} className="dashboard-btn secondary" disabled={saving || busy || !!blocked} onClick={onDelete}>Delete</button>}
            <button type="button" className="dashboard-btn secondary" disabled={saving || busy} onClick={onClose}>Cancel</button>
            <button type="submit" className="dashboard-btn primary" disabled={saving || busy || !!blocked}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function MarkdownLinkModal({ universeId, categories = [], initialColumn = 0, onSave, onClose }) {
  const [mode, setMode] = useState('new') // existing | new
  const [markdowns, setMarkdowns] = useState([])
  const [markdownId, setMarkdownId] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [categoryId, setCategoryId] = useState(() => loadLastCategoryId(universeId, categories))
  const [columnIndex, setColumnIndex] = useState(initialColumn)
  const [bgColor, setBgColor] = useState(null)
  const [query, setQuery] = useState('')
  const [loadingList, setLoadingList] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setCategoryId(loadLastCategoryId(universeId, categories))
  }, [universeId, categories])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoadingList(true)
      try {
        const res = await fetch(`/api/markdowns?universe_id=${universeId || 1}`)
        if (!res.ok) throw new Error('Failed to load markdowns')
        const data = await res.json()
        if (!cancelled) setMarkdowns(Array.isArray(data) ? data : [])
      } catch (err) {
        if (!cancelled) setError(err.message || 'Failed to load markdowns')
      } finally {
        if (!cancelled) setLoadingList(false)
      }
    })()
    return () => { cancelled = true }
  }, [universeId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return markdowns
    return markdowns.filter((m) => (m.title || '').toLowerCase().includes(q))
  }, [markdowns, query])

  const submit = async (e) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      if (mode === 'existing') {
        if (!markdownId) throw new Error('Select a markdown')
        await onSave({
          markdown_id: Number(markdownId),
          column_index: Number(columnIndex),
          bg_color: bgColor,
        })
      } else {
        if (!title.trim()) throw new Error('Title is required')
        await onSave({
          title: title.trim(),
          body,
          category_id: categoryId,
          column_index: Number(columnIndex),
          bg_color: bgColor,
        })
        saveLastCategoryId(universeId, categoryId)
      }
      onClose()
    } catch (err) {
      setError(err.message || 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="dashboard-modal-overlay">
      <div className="dashboard-modal">
        <div className="dashboard-modal-header">
          <h3>Add markdown link</h3>
        </div>
        <form className="dashboard-modal-body" onSubmit={submit}>
          <div className="dashboard-mode-toggle">
            <button
              type="button"
              className={`dashboard-btn ${mode === 'existing' ? 'primary' : 'secondary'}`}
              onClick={() => setMode('existing')}
            >
              Link existing
            </button>
            <button
              type="button"
              className={`dashboard-btn ${mode === 'new' ? 'primary' : 'secondary'}`}
              onClick={() => setMode('new')}
            >
              Create new
            </button>
          </div>

          <label className="dashboard-field">
            <span>Column</span>
            <select value={columnIndex} onChange={(e) => setColumnIndex(e.target.value)}>
              {COLUMNS.map((c) => (
                <option key={c} value={c}>Column {c + 1}</option>
              ))}
            </select>
          </label>

          <div className="dashboard-field">
            <span>Background color</span>
            <BgColorSwatches value={bgColor} onChange={setBgColor} />
          </div>

          {mode === 'existing' ? (
            <>
              <label className="dashboard-field">
                <span>Search</span>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter by title…"
                />
              </label>
              <label className="dashboard-field dashboard-field-grow">
                <span>Markdown</span>
                {loadingList ? (
                  <p className="dashboard-muted">Loading…</p>
                ) : (
                  <select
                    value={markdownId}
                    onChange={(e) => setMarkdownId(e.target.value)}
                    required
                    size={Math.min(10, Math.max(4, filtered.length || 4))}
                  >
                    <option value="">Select a markdown…</option>
                    {filtered.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title || 'Untitled'}
                      </option>
                    ))}
                  </select>
                )}
              </label>
            </>
          ) : (
            <>
              <label className="dashboard-field">
                <span>Title</span>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="New markdown title"
                  required
                />
              </label>
              <label className="dashboard-field">
                <span>Category</span>
                <CategoryPicker
                  categories={categories}
                  value={categoryId}
                  onChange={setCategoryId}
                />
              </label>
              <label className="dashboard-field dashboard-field-grow">
                <span>Body (optional)</span>
                <PickerInput as="textarea"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Start writing…"
                  rows={8}
                />
              </label>
            </>
          )}

          {error && <p className="dashboard-error">{error}</p>}
          <div className="dashboard-modal-actions">
            <button type="button" className="dashboard-btn secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="dashboard-btn primary" disabled={saving || loadingList}>
              {saving ? 'Saving…' : 'Add link'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function DashboardWidgetCard({
  widget,
  universeId,
  onRefreshWidget,
  onEdit,
  onColorChange,
  onDelete,
  dropEdge,
  isDragging,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop,
}) {
  useEffect(() => {
    if (!universeId || !onRefreshWidget) return undefined
    const timer = setInterval(() => {
      onRefreshWidget(widget.tag)
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [universeId, widget.tag, onRefreshWidget])

  const className = [
    'dashboard-widget',
    isDragging ? 'is-dragging' : '',
    dropEdge === 'before' ? 'drop-before' : '',
    dropEdge === 'after' ? 'drop-after' : '',
  ].filter(Boolean).join(' ')

  const key = itemKey({ type: 'widget', tag: widget.tag })

  return (
    <article
      className={className}
      data-bg-color={widget.bg_color || undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', key)
        onDragStart(key)
      }}
      onDragEnd={onDragEnd}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        onDragOver(key, dropEdgeFromPointer(e))
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onDrop(key, dropEdgeFromPointer(e))
      }}
    >
      <div className="dashboard-widget-toolbar">
        <span className="dashboard-widget-drag" title="Drag to reorder">⋮⋮</span>
        <code className="dashboard-widget-tag">{widget.title !== widget.tag ? widget.title : null}</code>
        <span style={{ flex: 1 }} />
        <BgColorPopover
          value={widget.bg_color}
          onChange={(color) => onColorChange(widget, color)}
        />
        <button type="button" className="dashboard-icon-btn" onClick={() => onEdit(widget)} title="Edit">✎</button>
        <button type="button" className="dashboard-icon-btn danger" onClick={() => onDelete(widget)} title="Delete">×</button>
      </div>
      <div className="dashboard-widget-body markdown-body">
        <WidgetMarkdown>{widget.body || ''}</WidgetMarkdown>
      </div>
    </article>
  )
}

function ColumnActionModal({ uid, column, initial = [], onClose, onSaved }) {
  const targets = useSlackTargets()
  const blank = { label: '', color: '#3794ff', channel: '', slack_user_id: '', prefix: '', sort_order: initial.length }
  const [form, setForm] = useState(initial[0] || blank)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const update = (field, value) => setForm(prev => ({ ...prev, [field]: value }))
  const save = async (clear = false) => {
    setBusy(true)
    try {
      const params = new URLSearchParams({ universe_id: uid })
      if (form.action_id) params.set('action_id', form.action_id)
      else params.set('append', 'true')
      if (!clear) params.set('position', form.sort_order)
      const response = await fetch(`/api/dashboard/column-actions/${column}?${params}`, {
        method: clear ? 'DELETE' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: clear ? undefined : JSON.stringify(form),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Check action settings.')
      onSaved()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }
  return (
    <div className="dashboard-modal-overlay">
      <div className="dashboard-modal" role="dialog" aria-label="Column action">
        <div className="dashboard-modal-header"><h3>Column {column + 1} · Actions</h3></div>
        <form className="dashboard-modal-body" onSubmit={e => { e.preventDefault(); save() }}>
          {initial.length > 0 && <div style={{ display: 'flex', gap: 8 }}>
            <label className="dashboard-field" style={{ flex: 1, minWidth: 0 }}>Select action
              <select className="prompt-form-input" disabled={busy} value={form.action_id ?? ''}
                onChange={e => {
                  setForm(initial.find(a => a.action_id === Number(e.target.value)) || blank)
                  setError('')
                }}>
                {initial.map((a, i) => <option key={a.action_id} value={a.action_id}>{i + 1}. {a.label}</option>)}
                <option value="">+ Add action</option>
              </select>
            </label>
            <label className="dashboard-field">Position
              <select className="prompt-form-input" disabled={busy} value={form.sort_order}
                onChange={e => update('sort_order', Number(e.target.value))}>
                {Array.from({ length: initial.length + (form.action_id ? 0 : 1) }, (_, i) =>
                  <option key={i} value={i}>{i + 1}</option>)}
              </select>
            </label>
          </div>}
          <label className="dashboard-field">Button label
            <input required maxLength={40} value={form.label} onChange={e => update('label', e.target.value)} />
          </label>
          <div className="dashboard-field">Button color
            <BgColorSwatches value={DASHBOARD_BG_COLORS.find(c => c.swatch === form.color)?.id}
              onChange={id => update('color', getBgColorMeta(id).swatch)} />
          </div>
          <SlackTarget {...targets} userLabel="Target agent" form={form} setForm={setForm} />
          <label className="dashboard-field">Message prefix / instructions
            <textarea rows={3} value={form.prefix} onChange={e => update('prefix', e.target.value)} />
          </label>
          <small>Only clicking the button on a markdown link sends its saved content and Astro IDs to Slack.</small>
          {error && <p role="alert" className="dashboard-error">{error}</p>}
          <div className="dashboard-modal-actions">
            {form.action_id && <button type="button" className="dashboard-btn secondary" disabled={busy} onClick={() => save(true)}>Remove action</button>}
            <button type="button" className="dashboard-btn secondary" disabled={busy} onClick={onClose}>Cancel</button>
            <button className="dashboard-btn primary" disabled={busy || !form.channel || !form.slack_user_id}>Save</button>
          </div>
        </form>
      </div>
    </div>
  )
}

function ActionButton({ action, link }) {
  const [sending, setSending] = useState(false)
  const send = async () => {
    setSending(true)
    try {
      const response = await fetch(`/api/dashboard/markdown-links/${link.id}/action`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ universe_id: action.universe_id, column_index: action.column_index, action_id: action.action_id, revision: action.revision }),
      })
      if (!response.ok) throw new Error((await response.json()).detail)
      window.alert('Sent to Slack.')
    } catch (err) {
      window.alert(err.message || 'Check Slack before retrying.')
    } finally {
      setSending(false)
    }
  }
  const [r, g, b] = action.color.slice(1).match(/../g).map(hex => parseInt(hex, 16))
  return (
    <button type="button" className="dashboard-btn" disabled={sending} onClick={send}
      title={`${action.label} → ${action.channel} · ${action.slack_user_id}`}
      style={{ background: action.color, color: r * 299 + g * 587 + b * 114 > 145000 ? '#111' : '#fff', maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
      {sending ? 'Sending…' : action.label}
    </button>
  )
}

function DashboardMarkdownLinkCard({
  link,
  actions,
  dropEdge,
  isDragging,
  onOpen,
  onColorChange,
  onDelete,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop,
}) {
  const className = [
    'dashboard-markdown-link',
    isDragging ? 'is-dragging' : '',
    dropEdge === 'before' ? 'drop-before' : '',
    dropEdge === 'after' ? 'drop-after' : '',
  ].filter(Boolean).join(' ')

  const key = itemKey({ type: 'markdown_link', id: link.id })

  return (
    <article
      className={className}
      data-bg-color={link.bg_color || undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', key)
        onDragStart(key)
      }}
      onDragEnd={onDragEnd}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        onDragOver(key, dropEdgeFromPointer(e))
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onDrop(key, dropEdgeFromPointer(e))
      }}
    >
      <span className="dashboard-widget-drag" title="Drag to reorder">⋮⋮</span>
      <button
        type="button"
        className="dashboard-markdown-link-open"
        onClick={() => onOpen(link)}
        title="Open markdown"
      >
        <span className="dashboard-markdown-link-label">Markdown</span>
        <span className="dashboard-markdown-link-title">{link.title || 'Untitled'}</span>
      </button>
      {actions.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxWidth: '45%', minWidth: 0 }}>
        {actions.map(action => <ActionButton key={action.action_id} action={action} link={link} />)}
      </div>}
      <BgColorPopover
        value={link.bg_color}
        onChange={(color) => onColorChange(link, color)}
      />
      <button
        type="button"
        className="dashboard-icon-btn danger"
        onClick={() => onDelete(link)}
        title="Remove from dashboard"
      >
        ×
      </button>
    </article>
  )
}

export default function Dashboard({ universeId, categories = [], variant = 'desktop', onOpenMarkdown }) {
  const [widgets, setWidgets] = useState([])
  const [actions, setActions] = useState({})
  const [actionEditor, setActionEditor] = useState(null)
  const [markdownLinks, setMarkdownLinks] = useState([])
  const [loading, setLoading] = useState(true)
  const [editor, setEditor] = useState(null) // { mode: 'create', columnIndex } | { mode: 'edit', widget }
  const [linkEditor, setLinkEditor] = useState(null) // { columnIndex } | null
  const [draggingKey, setDraggingKey] = useState(null)
  const [dropTarget, setDropTarget] = useState(null) // { key, edge } | { column } | null

  const clearDragState = useCallback(() => {
    setDraggingKey(null)
    setDropTarget(null)
  }, [])

  const uid = universeId || 1

  const fetchBoard = useCallback(async () => {
    if (!universeId) return { widgets: [], markdownLinks: [] }
    const [wRes, lRes, aRes] = await Promise.all([
      fetch(`/api/dashboard/widgets?universe_id=${uid}`),
      fetch(`/api/dashboard/markdown-links?universe_id=${uid}`),
      fetch(`/api/dashboard/column-actions?universe_id=${uid}&multiple=true`).catch(() => null),
    ])
    setActions(aRes?.ok ? await aRes.json() : {})
    const widgetsData = wRes.ok ? await wRes.json() : []
    const linksData = lRes.ok ? await lRes.json() : []
    return {
      widgets: Array.isArray(widgetsData) ? widgetsData : [],
      markdownLinks: Array.isArray(linksData) ? linksData : [],
    }
  }, [universeId, uid])

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!universeId) {
      setWidgets([])
      setMarkdownLinks([])
      setLoading(false)
      return
    }
    if (!silent) setLoading(true)
    try {
      const data = await fetchBoard()
      setWidgets(data.widgets)
      setMarkdownLinks(data.markdownLinks)
    } catch {
      if (!silent) {
        setWidgets([])
        setMarkdownLinks([])
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [universeId, fetchBoard])

  const refreshBoard = useCallback(async () => {
    if (!universeId) return
    try {
      const data = await fetchBoard()
      setWidgets((prev) => {
        const prevByTag = Object.fromEntries(prev.map((w) => [w.tag, w]))
        let changed = data.widgets.length !== prev.length
        const next = data.widgets.map((fresh) => {
          const old = prevByTag[fresh.tag]
          if (!old) {
            changed = true
            return fresh
          }
          if (
            old.updated_at !== fresh.updated_at
            || old.body !== fresh.body
            || old.column_index !== fresh.column_index
            || old.sort_order !== fresh.sort_order
            || (old.bg_color || null) !== (fresh.bg_color || null)
          ) {
            changed = true
            return fresh
          }
          return old
        })
        return changed ? next : prev
      })
      setMarkdownLinks((prev) => {
        const prevById = Object.fromEntries(prev.map((l) => [l.id, l]))
        let changed = data.markdownLinks.length !== prev.length
        const next = data.markdownLinks.map((fresh) => {
          const old = prevById[fresh.id]
          if (!old) {
            changed = true
            return fresh
          }
          if (
            old.updated_at !== fresh.updated_at
            || old.title !== fresh.title
            || old.column_index !== fresh.column_index
            || old.sort_order !== fresh.sort_order
            || (old.bg_color || null) !== (fresh.bg_color || null)
          ) {
            changed = true
            return fresh
          }
          return old
        })
        return changed ? next : prev
      })
    } catch {
      /* keep current board on refresh failure */
    }
  }, [universeId, fetchBoard])

  const refreshInFlight = useRef(false)
  const refreshWidgetByTag = useCallback(async () => {
    if (refreshInFlight.current) return
    refreshInFlight.current = true
    try {
      await refreshBoard()
    } finally {
      refreshInFlight.current = false
    }
  }, [refreshBoard])

  useEffect(() => {
    load()
  }, [load])

  const items = useMemo(
    () => toBoardItems(widgets, markdownLinks),
    [widgets, markdownLinks],
  )
  const columns = useMemo(() => groupByColumn(items), [items])

  const persistPlacements = async (nextItems) => {
    const placements = buildPlacements(nextItems)
    const res = await fetch('/api/dashboard/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ universe_id: uid, items: placements }),
    })
    if (!res.ok) throw new Error('Failed to reorder dashboard')
    const data = await res.json()
    if (data && typeof data === 'object') {
      setWidgets(Array.isArray(data.widgets) ? data.widgets : [])
      setMarkdownLinks(Array.isArray(data.markdown_links) ? data.markdown_links : [])
    }
  }

  const applyDrop = async (targetKey, targetColumn, edge = 'before') => {
    if (!draggingKey) return
    if (targetKey && draggingKey === targetKey) return

    const dragged = items.find((item) => itemKey(item) === draggingKey)
    if (!dragged) return

    const without = items.filter((item) => itemKey(item) !== draggingKey)
    const nextColumns = groupByColumn(without)
    let insertAt = nextColumns[targetColumn].length
    if (targetKey) {
      const idx = nextColumns[targetColumn].findIndex((item) => itemKey(item) === targetKey)
      if (idx >= 0) insertAt = edge === 'after' ? idx + 1 : idx
    }
    nextColumns[targetColumn].splice(insertAt, 0, { ...dragged, column_index: targetColumn })

    const updated = []
    nextColumns.forEach((col, columnIndex) => {
      col.forEach((item, sortOrder) => {
        updated.push({ ...item, column_index: columnIndex, sort_order: sortOrder })
      })
    })

    const samePlacement = updated.every((item) => {
      const prev = items.find((p) => itemKey(p) === itemKey(item))
      return prev && prev.column_index === item.column_index && prev.sort_order === item.sort_order
    })
    if (samePlacement) {
      clearDragState()
      return
    }

    try {
      await persistPlacements(updated)
    } catch {
      await load({ silent: true })
    } finally {
      clearDragState()
    }
  }

  const handleCreate = async ({ tag, title, body, column_index, bg_color }) => {
    const res = await fetch('/api/dashboard/widgets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag, title, body, column_index, bg_color, universe_id: uid }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.detail || 'Failed to create widget')
    }
    await load({ silent: true })
  }

  const handleUpdate = async ({ tag, title, body, column_index, bg_color }) => {
    const res = await fetch(`/api/dashboard/widgets/${encodeURIComponent(tag)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag, title, body, column_index, bg_color, universe_id: uid }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.detail || 'Failed to update widget')
    }
    await load({ silent: true })
  }

  const handleWidgetColorChange = async (widget, bg_color) => {
    setWidgets((prev) =>
      prev.map((w) => (w.tag === widget.tag ? { ...w, bg_color } : w)),
    )
    try {
      const res = await fetch(`/api/dashboard/widgets/${encodeURIComponent(widget.tag)}/color`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ universe_id: uid, bg_color }),
      })
      if (!res.ok) throw new Error('Failed to update widget color')
      const updated = await res.json()
      setWidgets((prev) => prev.map((w) => (w.tag === widget.tag ? updated : w)))
    } catch {
      await load({ silent: true })
    }
  }

  const handleDelete = async (widget) => {
    if (!window.confirm(`Remove widget "${widget.tag}"?`)) return
    await fetch(`/api/dashboard/widgets/${encodeURIComponent(widget.tag)}?universe_id=${uid}`, {
      method: 'DELETE',
    })
    await load({ silent: true })
  }

  const handleCreateLink = async (payload) => {
    const res = await fetch('/api/dashboard/markdown-links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, universe_id: uid }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.detail || 'Failed to add markdown link')
    }
    await load({ silent: true })
  }

  const handleLinkColorChange = async (link, bg_color) => {
    setMarkdownLinks((prev) =>
      prev.map((l) => (l.id === link.id ? { ...l, bg_color } : l)),
    )
    try {
      const res = await fetch(`/api/dashboard/markdown-links/${link.id}/color`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ universe_id: uid, bg_color }),
      })
      if (!res.ok) throw new Error('Failed to update link color')
      const updated = await res.json()
      setMarkdownLinks((prev) => prev.map((l) => (l.id === link.id ? updated : l)))
    } catch {
      await load({ silent: true })
    }
  }

  const handleDeleteLink = async (link) => {
    if (!window.confirm(`Remove markdown link "${link.title || 'Untitled'}" from the dashboard?`)) return
    await fetch(`/api/dashboard/markdown-links/${link.id}?universe_id=${uid}`, {
      method: 'DELETE',
    })
    await load({ silent: true })
  }

  const handleOpenLink = async (link) => {
    try {
      const res = await fetch(`/api/markdowns/${link.markdown_id}`)
      if (!res.ok) throw new Error('Markdown not found')
      const markdown = await res.json()
      if (onOpenMarkdown) {
        onOpenMarkdown(markdown)
      }
    } catch {
      window.alert('Could not open that markdown.')
    }
  }

  return (
    <div className={`dashboard-panel ${variant === 'mobile' ? 'dashboard-panel--mobile' : ''}`}>
      {loading ? (
        <div className="dashboard-loading">Loading dashboard…</div>
      ) : (
        <>
        <div className="dashboard-grid">
          {COLUMNS.map((columnIndex) => (
            <div key={columnIndex} className="dashboard-column-wrap">
              <div className="dashboard-column-header">
                <button type="button" className="dashboard-col-action-btn dashboard-col-action-btn--markdown"
                  aria-label={`Configure action for Column ${columnIndex + 1}`} data-tooltip="Configure column action"
                  onClick={() => setActionEditor({ column: columnIndex, uid })}>
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 2 4 11h5l-1 7 8-10h-5z" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="dashboard-col-action-btn dashboard-col-action-btn--widget"
                  aria-label={`Add widget to Column ${columnIndex + 1}`}
                  data-tooltip={`Add widget (Column ${columnIndex + 1})`}
                  onClick={() => setEditor({ mode: 'create', columnIndex })}
                >
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2.5" y="2.5" width="6" height="6" rx="1.2" />
                    <rect x="11.5" y="2.5" width="6" height="6" rx="1.2" />
                    <rect x="2.5" y="11.5" width="6" height="6" rx="1.2" />
                    <path d="M14.5 11.75v5.5M11.75 14.5h5.5" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="dashboard-col-action-btn dashboard-col-action-btn--markdown"
                  aria-label={`Add markdown link to Column ${columnIndex + 1}`}
                  data-tooltip={`Add markdown link (Column ${columnIndex + 1})`}
                  onClick={() => setLinkEditor({ columnIndex })}
                >
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 2.5h6.5L15.5 6.5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-14a1 1 0 0 1 1-1Z" />
                    <path d="M11.5 2.5v4h4" />
                    <path d="M7 10.5h6M7 13.75h4" />
                  </svg>
                </button>
              </div>
              <section
                className={`dashboard-column ${dropTarget?.column === columnIndex ? 'drop-target' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault()
                  setDropTarget({ column: columnIndex })
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget)) return
                  setDropTarget((prev) => (prev?.column === columnIndex ? null : prev))
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  applyDrop(null, columnIndex)
                }}
              >
                {columns[columnIndex].map((item) => (
                  item.type === 'widget' ? (
                    <DashboardWidgetCard
                      key={itemKey(item)}
                      widget={item}
                      universeId={universeId}
                      onRefreshWidget={refreshWidgetByTag}
                      onEdit={(w) => setEditor({ mode: 'edit', widget: w })}
                      onColorChange={handleWidgetColorChange}
                      onDelete={handleDelete}
                      isDragging={draggingKey === itemKey(item)}
                      dropEdge={dropTarget?.key === itemKey(item) ? dropTarget.edge : null}
                      onDragStart={setDraggingKey}
                      onDragEnd={clearDragState}
                      onDragOver={(key, edge) => setDropTarget({ key, edge })}
                      onDrop={(targetKey, edge) => applyDrop(targetKey, columnIndex, edge)}
                    />
                  ) : (
                    <DashboardMarkdownLinkCard
                      key={itemKey(item)}
                      link={item}
                      actions={actions[columnIndex]?.[0]?.universe_id === uid ? actions[columnIndex] : []}
                      isDragging={draggingKey === itemKey(item)}
                      dropEdge={dropTarget?.key === itemKey(item) ? dropTarget.edge : null}
                      onOpen={handleOpenLink}
                      onColorChange={handleLinkColorChange}
                      onDelete={handleDeleteLink}
                      onDragStart={setDraggingKey}
                      onDragEnd={clearDragState}
                      onDragOver={(key, edge) => setDropTarget({ key, edge })}
                      onDrop={(targetKey, edge) => applyDrop(targetKey, columnIndex, edge)}
                    />
                  )
                ))}
              </section>
            </div>
          ))}
        </div>
        {variant === 'mobile' && (
          <div className="dashboard-mobile-hint">Swipe for more columns</div>
        )}
        </>
      )}

      {actionEditor?.uid === uid && (
        <ColumnActionModal uid={uid} column={actionEditor.column} initial={actions[actionEditor.column]}
          onClose={() => setActionEditor(null)} onSaved={() => {
            setActionEditor(null)
            refreshBoard()
          }} />
      )}
      {editor && (
        <WidgetEditorModal
          mode={editor.mode}
          widgets={widgets}
          initial={editor.mode === 'create' ? { column_index: editor.columnIndex } : editor.widget}
          onClose={() => setEditor(null)}
          onSave={editor.mode === 'create' ? handleCreate : (payload) => handleUpdate({ ...payload, tag: editor.widget.tag })}
        />
      )}

      {linkEditor && (
        <MarkdownLinkModal
          universeId={uid}
          categories={categories}
          initialColumn={linkEditor.columnIndex}
          onClose={() => setLinkEditor(null)}
          onSave={handleCreateLink}
        />
      )}
    </div>
  )
}
