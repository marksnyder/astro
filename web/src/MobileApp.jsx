import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Excalidraw } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
import './MobileApp.css'
import './App.css'
import { parseDiagramData, EMPTY_DIAGRAM_JSON } from './diagramParse'
import CategoryTree from './CategoryTree'
import AgentTasksPanel from './AgentTasksPanel'
import PythonTasksPanel from './PythonTasksPanel'
import { DEFAULT_SOURCE as DEFAULT_SCRIPT_SOURCE } from './ScriptsPanel'
import ChatBackground from './ChatBackground'
import Dashboard from './Dashboard'
import { sortCategoriesForTree } from './categorySidebarOrder'
import { formatCategoryHierarchyLabel } from './categoryHierarchy'
import { MobileCategoryTree } from './SidebarCategoryTree'
import GlobalSearch from './GlobalSearch'

// ── Shared mobile category picker ─────────────────────

function MobileCategorySelect({ categories, value, onChange }) {
  const buildOptions = (cats, depth = 0) => {
    const childMap = {}
    for (const c of cats) {
      const key = c.parent_id ?? '__root__'
      if (!childMap[key]) childMap[key] = []
      childMap[key].push(c)
    }
    const opts = []
    const walk = (parentId, depth) => {
      const children = sortCategoriesForTree(childMap[parentId] || [])
      for (const c of children) {
        opts.push({ id: c.id, label: '\u00A0\u00A0'.repeat(depth) + (c.emoji ? c.emoji + ' ' : '') + c.name })
        walk(c.id, depth + 1)
      }
    }
    walk('__root__', 0)
    return opts
  }
  const opts = buildOptions(categories)
  return (
    <select className="mn-category-select" value={value ?? ''} onChange={(e) => onChange(e.target.value ? parseInt(e.target.value) : null)}>
      <option value="">No category</option>
      {opts.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
  )
}

// ── Markdowns view ──────────────────────────────────────

function MobileMarkdowns({ categories, universeId, openMarkdown = null, onOpenMarkdownConsumed }) {
  const [markdowns, setMarkdowns] = useState([])
  const [filterCatId, setFilterCatId] = useState(null)
  const [viewing, setViewing] = useState(null)
  const [editing, setEditing] = useState(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [categoryId, setCategoryId] = useState(null)
  const [saving, setSaving] = useState(false)
  const [listening, setListening] = useState(false)
  const recognitionRef = useRef(null)
  const baseBodyRef = useRef('')
  const wantListeningRef = useRef(false)
  const wakeLockRef = useRef(null)
  const titleRef = useRef(null)
  const createdIdRef = useRef(null)
  /** Live id for the open document — avoids stale `editing` in debounced autosave. */
  const editingIdRef = useRef(null)
  /** Bumped when starting/canceling edit so a late POST cannot apply `createdIdRef` to the wrong session. */
  const saveSessionRef = useRef(0)
  /** In-flight first POST for a new doc — concurrent autosaves must await this or they duplicate rows. */
  const pendingCreateRef = useRef(null)
  const autosaveTimer = useRef(null)
  const autosaveInitRef = useRef(false)

  const acquireWakeLock = async () => {
    try {
      if ('wakeLock' in navigator) {
        wakeLockRef.current = await navigator.wakeLock.request('screen')
      }
    } catch {}
  }
  const releaseWakeLock = () => {
    if (wakeLockRef.current) { wakeLockRef.current.release().catch(() => {}); wakeLockRef.current = null }
  }

  const getLastCategoryId = () => {
    try { const v = localStorage.getItem('mn-last-category'); return v ? parseInt(v) : null } catch { return null }
  }
  const saveLastCategoryId = (id) => {
    try { if (id) localStorage.setItem('mn-last-category', id); } catch {}
  }

  const startRecognitionSession = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SR) return

    const recognition = new SR()
    recognition.lang = 'en-US'
    recognition.interimResults = true
    recognition.continuous = false  // short sessions avoid Android duplication bugs
    recognitionRef.current = recognition

    recognition.onstart = () => setListening(true)

    recognition.onresult = (e) => {
      // With continuous=false there's only one result slot
      const result = e.results[0]
      const transcript = result[0].transcript
      const base = baseBodyRef.current
      const sep = base && !base.endsWith('\n') && !base.endsWith(' ') ? ' ' : ''
      setBody(base + sep + transcript)
    }

    recognition.onerror = (e) => {
      if (e.error === 'not-allowed') {
        wantListeningRef.current = false
        setListening(false)
        alert('Microphone access denied. Please allow microphone permission and ensure HTTPS.')
      } else if (e.error === 'network') {
        wantListeningRef.current = false
        setListening(false)
        alert('Speech recognition requires an internet connection.')
      } else if (e.error === 'no-speech') {
        // Silence timeout — will auto-restart via onend
      } else if (e.error !== 'aborted') {
        wantListeningRef.current = false
        setListening(false)
        alert(`Speech recognition error: ${e.error}`)
      }
    }

    recognition.onend = () => {
      recognitionRef.current = null
      // Bake current body into base for next session
      setBody(prev => { baseBodyRef.current = prev; return prev })
      // Auto-restart if user hasn't stopped
      if (wantListeningRef.current) {
        setTimeout(() => {
          if (wantListeningRef.current) startRecognitionSession()
        }, 100)
      } else {
        setListening(false)
      }
    }

    try {
      recognition.start()
    } catch (err) {
      wantListeningRef.current = false
      setListening(false)
      alert('Could not start speech recognition.')
    }
  }

  const toggleDictation = () => {
    if (listening || wantListeningRef.current) {
      wantListeningRef.current = false
      releaseWakeLock()
      if (recognitionRef.current) recognitionRef.current.stop()
      return
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SR) { alert('Speech recognition is not supported in this browser. Try Chrome.'); return }

    // Snapshot the current body text as the base to append to
    baseBodyRef.current = body
    wantListeningRef.current = true
    acquireWakeLock()
    startRecognitionSession()
  }

  // Stop recognition when leaving edit mode
  useEffect(() => {
    return () => { wantListeningRef.current = false; releaseWakeLock(); if (recognitionRef.current) recognitionRef.current.stop() }
  }, [editing])

  useEffect(() => {
    if (!editing || editing === 'new') editingIdRef.current = null
    else if (typeof editing === 'object' && editing.id != null) editingIdRef.current = editing.id
    else editingIdRef.current = null
  }, [editing])

  const fetchMarkdowns = useCallback(() => {
    const params = new URLSearchParams()
    if (filterCatId !== null) params.set('category_id', filterCatId)
    if (universeId) params.set('universe_id', universeId)
    fetch(`/api/markdowns?${params}`)
      .then(r => r.json())
      .then(data => {
        const seen = new Set()
        const unique = data.filter(d => { if (seen.has(d.id)) return false; seen.add(d.id); return true })
        unique.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0))
        setMarkdowns(unique)
      })
      .catch(() => {})
  }, [filterCatId, universeId])

  useEffect(() => { fetchMarkdowns() }, [universeId, filterCatId, fetchMarkdowns])

  useEffect(() => {
    if (!openMarkdown?.id) return
    setEditing(null)
    setViewing(openMarkdown)
    onOpenMarkdownConsumed?.()
  }, [openMarkdown, onOpenMarkdownConsumed])

  const bumpSaveSession = () => {
    saveSessionRef.current += 1
  }

  const startNew = (presetCategoryId) => {
    bumpSaveSession()
    autosaveInitRef.current = false
    createdIdRef.current = null
    setEditing('new')
    const now = new Date()
    const ts = now.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    setTitle(`Mobile Markdown # ${ts}`)
    setBody('')
    let cat
    if (presetCategoryId !== undefined) {
      cat = presetCategoryId
    } else {
      cat = filterCatId ?? getLastCategoryId()
    }
    setCategoryId(cat)
    setTimeout(() => { titleRef.current?.focus(); autosaveInitRef.current = true }, 80)
  }

  const startEdit = (markdown) => {
    bumpSaveSession()
    autosaveInitRef.current = false
    createdIdRef.current = null
    setViewing(null)
    setEditing(markdown)
    setTitle(markdown.title)
    setBody(stripHtml(markdown.body, true))
    setCategoryId(markdown.category_id)
    setTimeout(() => { titleRef.current?.focus(); autosaveInitRef.current = true }, 80)
  }

  const cancelEdit = () => {
    bumpSaveSession()
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current)
    createdIdRef.current = null
    setEditing(null)
    fetchMarkdowns()
    window.scrollTo(0, 0)
    document.documentElement.scrollTop = 0
    document.body.scrollTop = 0
  }

  const doAutosave = useCallback(async (t, b, catId) => {
    if (!t.trim() && !b.trim()) return

    if (pendingCreateRef.current) {
      try {
        await pendingCreateRef.current
      } catch {
        /* first create failed; may retry below */
      }
    }

    const payload = { title: t, body: b, category_id: catId }
    const effectiveId = createdIdRef.current ?? editingIdRef.current

    setSaving(true)
    try {
      if (effectiveId != null) {
        await fetch(`/api/markdowns/${effectiveId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      } else {
        const session = saveSessionRef.current
        const p = (async () => {
          const res = await fetch(`/api/markdowns?universe_id=${universeId || 1}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
          if (!res.ok) throw new Error('create failed')
          const created = await res.json()
          if (session === saveSessionRef.current) {
            createdIdRef.current = created.id
          }
        })()
        pendingCreateRef.current = p
        try {
          await p
        } finally {
          if (pendingCreateRef.current === p) pendingCreateRef.current = null
        }
      }
      saveLastCategoryId(catId)
    } finally {
      setSaving(false)
    }
  }, [universeId])

  useEffect(() => {
    if (!autosaveInitRef.current) return
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current)
    autosaveTimer.current = setTimeout(() => doAutosave(title, body, categoryId), 800)
    return () => { if (autosaveTimer.current) clearTimeout(autosaveTimer.current) }
  }, [title, body, categoryId, doAutosave])

  useEffect(() => {
    if (!editing && !viewing) {
      window.scrollTo(0, 0)
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
    }
  }, [editing, viewing])

  const remove = async (markdown) => {
    if (!confirm(`Delete "${markdown.title || 'Untitled'}"?`)) return
    await fetch(`/api/markdowns/${markdown.id}`, { method: 'DELETE' })
    setViewing(null)
    setEditing(null)
    fetchMarkdowns()
  }

  const togglePin = async (markdown) => {
    const newPinned = !markdown.pinned
    await fetch(`/api/markdowns/${markdown.id}/pin?pinned=${newPinned}`, { method: 'PUT' })
    if (viewing) setViewing({ ...markdown, pinned: newPinned })
    fetchMarkdowns()
  }

  const stripHtml = (html, preserveBreaks = false) => {
    if (!html) return ''
    let processed = html
    if (preserveBreaks) {
      processed = processed.replace(/<br\s*\/?>/gi, '\n')
      processed = processed.replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
      processed = processed.replace(/<\/div>\s*<div[^>]*>/gi, '\n')
    }
    const tmp = document.createElement('div')
    tmp.innerHTML = processed
    return tmp.textContent || tmp.innerText || ''
  }

  const formatDate = (iso) =>
    new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

  // ── View markdown ─────────────────────────
  if (viewing) {
    return (
      <div className="mn-view">
        <div className="mn-view-header">
          <button className="mn-back-btn" onClick={() => { setViewing(null); window.scrollTo(0, 0) }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <span className="mn-view-header-title">Markdown</span>
          <span style={{ flex: 1 }} />
          <button className={`mn-action-btn ${viewing.pinned ? 'mn-pin-active' : ''}`} onClick={() => togglePin(viewing)} title={viewing.pinned ? 'Unpin' : 'Pin to top'}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill={viewing.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2l3 9h9l-7 5 3 9-8-6-8 6 3-9-7-5h9z" /></svg>
          </button>
          <button className="mn-action-btn" onClick={() => startEdit(viewing)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
          </button>
          <button className="mn-action-btn mn-action-danger" onClick={() => remove(viewing)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /></svg>
          </button>
        </div>
        <div className="mn-view-body">
          <h2 className="mn-view-title">{viewing.title || 'Untitled'}</h2>
          <div className="mn-view-meta">
            <span>{formatDate(viewing.updated_at)}</span>
          </div>
          <div className="mn-view-content markdown-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {stripHtml(viewing.body || '', true)}
            </ReactMarkdown>
          </div>
        </div>
      </div>
    )
  }

  // ── Edit / New markdown ───────────────────
  if (editing) {
    return (
      <div className="mn-edit">
        <div className="mn-view-header">
          <button className="mn-back-btn" onClick={cancelEdit}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <span className="mn-view-header-title">{editing === 'new' ? 'New Markdown' : 'Edit Markdown'}</span>
          <span style={{ flex: 1 }} />
          <button className={`mn-mic-header-btn ${listening ? 'active' : ''}`} onClick={toggleDictation} title={listening ? 'Stop dictation' : 'Start dictation'}>
            {listening ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="23" /><line x1="8" y1="23" x2="16" y2="23" /></svg>
            )}
          </button>
        </div>
        {listening && <div className="mn-listening-bar">Listening...</div>}
        <div className="mn-edit-body">
          <input ref={titleRef} className="mn-edit-title" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <MobileCategorySelect categories={categories} value={categoryId} onChange={setCategoryId} />
          <textarea className="mn-edit-content" placeholder="Write your markdown..." value={body} onChange={(e) => setBody(e.target.value)} />
        </div>
      </div>
    )
  }

  // ── Markdowns list ────────────────────────
  return (
    <div className="mn-list-view">
      <div className="mn-search-bar">
        <button className="mn-new-btn" onClick={() => startNew()} title="New markdown">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
        </button>
      </div>
      <div className="mn-filter-bar">
        <MobileCategorySelect categories={categories} value={filterCatId} onChange={setFilterCatId} />
      </div>
      <div className="mn-markdowns-list">
        {markdowns.length === 0 ? (
          <div className="mn-empty">{filterCatId ? 'No markdowns in this category.' : 'No markdowns yet. Tap + to create one.'}</div>
        ) : (
          <MobileCategoryTree
            universeId={universeId}
            panelId="m.markdowns"
            categories={categories}
            items={markdowns}
            itemKind="markdowns"
            getCategoryId={(m) => m.category_id}
            getTitle={(m) => m.title || ''}
            renderCategoryHeaderExtra={(categoryId) => (
              <span className="ma-cat-header-extra">
                <span className="ma-group-count">{markdowns.filter((m) => (m.category_id ?? null) === (categoryId ?? null)).length}</span>
                <button
                  type="button"
                  className="ma-cat-new-md-btn"
                  title={categoryId == null ? 'New markdown in Uncategorized' : 'New markdown in this category'}
                  aria-label={categoryId == null ? 'New markdown in Uncategorized' : 'New markdown in this category'}
                  onClick={(e) => {
                    e.stopPropagation()
                    startNew(categoryId)
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
              </span>
            )}
            renderItem={(markdown) => (
              <div key={markdown.id} className={`mn-markdown-card ${markdown.pinned ? 'pinned' : ''}`} onClick={() => setViewing(markdown)}>
                <div className="mn-markdown-title">
                  {markdown.pinned && <svg className="mn-pin-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1"><path d="M12 2l3 9h9l-7 5 3 9-8-6-8 6 3-9-7-5h9z" /></svg>}
                  {markdown.title || 'Untitled'}
                </div>
                <div className="mn-markdown-preview">{stripHtml(markdown.body).slice(0, 100)}</div>
                <div className="mn-markdown-card-footer">
                  <span className="mn-markdown-date">{formatDate(markdown.updated_at)}</span>
                </div>
              </div>
            )}
          />
        )}
      </div>
    </div>
  )
}

function MobileTables({ categories, universeId }) {
  const [tables, setTables] = useState([])
  const [viewing, setViewing] = useState(null)
  const [editing, setEditing] = useState(null)
  const [title, setTitle] = useState('')
  const [categoryId, setCategoryId] = useState(null)
  const [columns, setColumns] = useState([])
  const [rows, setRows] = useState([])
  const [totalRows, setTotalRows] = useState(0)
  const [page, setPage] = useState(1)
  const [rowSearch, setRowSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const titleRef = useRef(null)

  const fetchTables = useCallback(() => {
    const params = new URLSearchParams()
    if (universeId) params.set('universe_id', universeId)
    fetch(`/api/tables?${params}`)
      .then(r => r.json())
      .then(data => {
        data.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0))
        setTables(data)
      })
      .catch(() => {})
  }, [universeId])

  useEffect(() => { fetchTables() }, [universeId, fetchTables])

  const fetchRows = useCallback(() => {
    if (!viewing) return
    const params = new URLSearchParams({ page: String(page), page_size: '50' })
    if (rowSearch) params.set('search', rowSearch)
    fetch(`/api/tables/${viewing.id}/rows?${params}`)
      .then(r => r.json())
      .then(data => { setRows(data.rows || []); setTotalRows(data.total || 0) })
      .catch(() => {})
  }, [viewing, page, rowSearch])

  useEffect(() => { fetchRows() }, [fetchRows])

  const startNew = () => {
    setEditing('new')
    setTitle('')
    setCategoryId(null)
    setColumns([{ name: 'Name', type: 'string' }])
    setTimeout(() => titleRef.current?.focus(), 80)
  }

  const startEdit = (table) => {
    setEditing(table)
    setTitle(table.title)
    setCategoryId(table.category_id)
    try { setColumns(JSON.parse(table.columns)) } catch { setColumns([]) }
    setTimeout(() => titleRef.current?.focus(), 80)
  }

  const saveTable = async () => {
    if (!title.trim()) return
    setSaving(true)
    try {
      const payload = { title: title.trim(), columns: JSON.stringify(columns), category_id: categoryId }
      if (editing === 'new') {
        const res = await fetch(`/api/tables?universe_id=${universeId || 1}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
        const created = await res.json()
        setEditing(null)
        setViewing(created)
      } else {
        await fetch(`/api/tables/${editing.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
        setEditing(null)
        setViewing({ ...editing, title: title.trim(), columns: JSON.stringify(columns), category_id: categoryId })
      }
      fetchTables()
    } finally { setSaving(false) }
  }

  const remove = async (table) => {
    if (!confirm(`Delete "${table.title || 'Untitled'}"?`)) return
    await fetch(`/api/tables/${table.id}`, { method: 'DELETE' })
    setViewing(null)
    setEditing(null)
    fetchTables()
  }

  const addRow = async () => {
    if (!viewing) return
    const data = {}
    const cols = (() => { try { return JSON.parse(viewing.columns) } catch { return [] } })()
    for (const col of cols) {
      if (col.type === 'number') data[col.name] = 0
      else if (col.type === 'boolean') data[col.name] = false
      else data[col.name] = ''
    }
    await fetch(`/api/tables/${viewing.id}/rows`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: JSON.stringify(data) }),
    })
    fetchRows()
  }

  const updateRowCell = async (row, colName, value) => {
    const rowData = (() => { try { return JSON.parse(row.data) } catch { return {} } })()
    rowData[colName] = value
    await fetch(`/api/table-rows/${row.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: JSON.stringify(rowData), sort_order: row.sort_order }),
    })
    setRows(prev => prev.map(r => r.id === row.id ? { ...r, data: JSON.stringify(rowData) } : r))
  }

  const deleteRow = async (rowId) => {
    await fetch(`/api/table-rows/${rowId}`, { method: 'DELETE' })
    fetchRows()
  }

  const exportCsv = () => {
    if (!viewing) return
    window.open(`/api/tables/${viewing.id}/export-csv`, '_blank')
  }

  const totalPages = Math.ceil(totalRows / 50) || 1

  if (viewing) {
    const cols = (() => { try { return JSON.parse(viewing.columns) } catch { return [] } })()
    return (
      <div className="mn-view">
        <div className="mn-view-header">
          <button className="mn-back-btn" onClick={() => { setViewing(null); setPage(1); setRowSearch(''); window.scrollTo(0, 0) }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <span className="mn-view-header-title">{viewing.title || 'Untitled'}</span>
          <span style={{ flex: 1 }} />
          <button className="mn-action-btn" onClick={() => startEdit(viewing)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button className="mn-action-btn mn-action-danger" onClick={() => remove(viewing)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
          </button>
        </div>
        <div className="mn-view-body" style={{ padding: '12px 8px' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
            <input className="mn-search-input" style={{ flex: 1, minWidth: 120, background: 'var(--bg-tertiary)', borderRadius: 8, padding: '6px 10px', border: '1px solid var(--border)' }} placeholder="Search rows..." value={rowSearch} onChange={e => { setRowSearch(e.target.value); setPage(1) }} />
            <button className="mn-action-btn" onClick={addRow} title="Add row" style={{ background: 'var(--accent)', color: '#fff', borderRadius: 6, padding: '6px 12px', fontSize: 12, fontWeight: 600 }}>+ Row</button>
            <button className="mn-action-btn" onClick={exportCsv} title="Export CSV" style={{ fontSize: 11 }}>CSV</button>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr>
                  {cols.map((col, i) => (
                    <th key={i} style={{ padding: '8px 10px', textAlign: 'left', fontWeight: 600, fontSize: 11, color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', background: 'var(--bg-secondary)', position: 'sticky', top: 0 }}>{col.name}</th>
                  ))}
                  <th style={{ width: 32, borderBottom: '1px solid var(--border)', background: 'var(--bg-secondary)', position: 'sticky', top: 0 }}></th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><td colSpan={cols.length + 1} style={{ textAlign: 'center', padding: 20, color: 'var(--text-secondary)' }}>No rows</td></tr>
                ) : rows.map(row => {
                  const rd = (() => { try { return JSON.parse(row.data) } catch { return {} } })()
                  return (
                    <tr key={row.id}>
                      {cols.map((col, ci) => (
                        <td key={ci} style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {col.type === 'boolean' ? (
                            <input type="checkbox" checked={!!rd[col.name]} onChange={e => updateRowCell(row, col.name, e.target.checked)} />
                          ) : (
                            <input
                              type={col.type === 'number' ? 'number' : 'text'}
                              value={rd[col.name] ?? ''}
                              onChange={e => updateRowCell(row, col.name, col.type === 'number' ? parseFloat(e.target.value) || 0 : e.target.value)}
                              style={{ background: 'none', border: 'none', color: 'var(--text-primary)', fontSize: 13, width: '100%', outline: 'none', padding: 0 }}
                            />
                          )}
                        </td>
                      ))}
                      <td style={{ borderBottom: '1px solid var(--border)', textAlign: 'center' }}>
                        <button onClick={() => deleteRow(row.id)} style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 4, opacity: 0.5 }}>
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '10px 0', fontSize: 12, color: 'var(--text-secondary)' }}>
              <button disabled={page <= 1} onClick={() => setPage(p => p - 1)} style={{ background: 'var(--bg-tertiary)', border: '1px solid var(--border)', color: 'var(--text-primary)', padding: '4px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer' }}>Prev</button>
              <span>{page} / {totalPages} ({totalRows})</span>
              <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} style={{ background: 'var(--bg-tertiary)', border: '1px solid var(--border)', color: 'var(--text-primary)', padding: '4px 12px', borderRadius: 6, fontSize: 12, cursor: 'pointer' }}>Next</button>
            </div>
          )}
        </div>
      </div>
    )
  }

  if (editing) {
    return (
      <div className="mn-edit">
        <div className="mn-view-header">
          <button className="mn-back-btn" onClick={() => setEditing(null)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <span className="mn-view-header-title">{editing === 'new' ? 'New Table' : 'Edit Table'}</span>
          <span style={{ flex: 1 }} />
          <button className="mn-save-btn" onClick={saveTable} disabled={saving || !title.trim()}>
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
        <div className="mn-edit-body">
          <input ref={titleRef} className="mn-edit-title" placeholder="Table title" value={title} onChange={e => setTitle(e.target.value)} />
          <MobileCategorySelect categories={categories} value={categoryId} onChange={setCategoryId} />
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 8 }}>Columns</div>
          {columns.map((col, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0' }}>
              <input value={col.name} onChange={e => setColumns(prev => prev.map((c, j) => j === i ? { ...c, name: e.target.value } : c))} style={{ flex: 1, background: 'var(--bg-tertiary)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-primary)', padding: '6px 10px', fontSize: 14, outline: 'none' }} />
              <select value={col.type} onChange={e => setColumns(prev => prev.map((c, j) => j === i ? { ...c, type: e.target.value } : c))} style={{ background: 'var(--bg-tertiary)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-primary)', padding: '6px 8px', fontSize: 13 }}>
                <option value="string">Text</option>
                <option value="number">Number</option>
                <option value="boolean">Bool</option>
              </select>
              <button onClick={() => setColumns(prev => prev.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', color: '#e53e3e', cursor: 'pointer', padding: 4 }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
          ))}
          <button onClick={() => setColumns(prev => [...prev, { name: '', type: 'string' }])} style={{ background: 'var(--bg-tertiary)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--accent)', padding: '8px 12px', fontSize: 13, cursor: 'pointer', fontWeight: 600, marginTop: 4 }}>+ Add Column</button>
        </div>
      </div>
    )
  }

  return (
    <div className="mn-list-view">
      <div className="mn-search-bar">
        <button className="mn-new-btn" onClick={startNew} title="New table">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
        </button>
      </div>
      <div className="mn-markdowns-list">
        {tables.length === 0 ? (
          <div className="mn-empty">No tables yet. Tap + to create one.</div>
        ) : (
          <MobileCategoryTree
            universeId={universeId}
            panelId="m.tables"
            categories={categories}
            items={tables}
            itemKind="tables"
            getCategoryId={(t) => t.category_id}
            getTitle={(t) => t.title || ''}
            renderCategoryHeaderExtra={(categoryId) => (
              <span className="ma-group-count">{tables.filter((t) => (t.category_id ?? null) === (categoryId ?? null)).length}</span>
            )}
            renderItem={(table) => {
              let colCount = 0
              try { colCount = JSON.parse(table.columns).length } catch {}
              return (
                <div key={table.id} className="mn-markdown-card" onClick={() => { setViewing(table); setPage(1); setRowSearch('') }}>
                  <div className="mn-markdown-title">{table.title || 'Untitled'}</div>
                  <div className="mn-markdown-preview">{colCount} column{colCount !== 1 ? 's' : ''}</div>
                </div>
              )
            }}
          />
        )}
      </div>
    </div>
  )
}

// ── Scripts view ────────────────────────────────────────

function MobileScripts({ categories, universeId }) {
  const [scripts, setScripts] = useState([])
  const [filterCatId, setFilterCatId] = useState(null)
  const [viewing, setViewing] = useState(null)
  const [editing, setEditing] = useState(null)
  const [title, setTitle] = useState('')
  const [source, setSource] = useState('')
  const [categoryId, setCategoryId] = useState(null)
  const [saving, setSaving] = useState(false)
  const [running, setRunning] = useState(false)
  const [runOutput, setRunOutput] = useState(null)
  const [runStatus, setRunStatus] = useState(null)
  const [timeoutSeconds, setTimeoutSeconds] = useState('120')
  const titleRef = useRef(null)

  const fetchScripts = useCallback(() => {
    const params = new URLSearchParams()
    if (filterCatId !== null) params.set('category_id', filterCatId)
    if (universeId) params.set('universe_id', universeId)
    fetch(`/api/scripts?${params}`)
      .then(r => r.json())
      .then(data => {
        data.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0))
        setScripts(data)
      })
      .catch(() => {})
  }, [filterCatId, universeId])

  useEffect(() => { fetchScripts() }, [universeId, filterCatId, fetchScripts])

  const clearRunState = () => { setRunOutput(null); setRunStatus(null) }

  const openScript = (script) => {
    clearRunState()
    setViewing(script)
  }

  const startNew = (presetCategoryId) => {
    clearRunState()
    setViewing(null)
    setEditing('new')
    setTitle('')
    setSource(DEFAULT_SCRIPT_SOURCE)
    setCategoryId(presetCategoryId ?? null)
    setTimeout(() => titleRef.current?.focus(), 80)
  }

  const startEdit = (script) => {
    clearRunState()
    setViewing(null)
    setEditing(script)
    setTitle(script.title || '')
    setSource(script.source || '')
    setCategoryId(script.category_id ?? null)
    setTimeout(() => titleRef.current?.focus(), 80)
  }

  const saveScript = async () => {
    if (!title.trim() && !source.trim()) return
    setSaving(true)
    try {
      const payload = { title: title.trim(), source, category_id: categoryId }
      if (editing === 'new') {
        const res = await fetch(`/api/scripts?universe_id=${universeId || 1}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        if (!res.ok) return
        const created = await res.json()
        setEditing(null)
        setViewing(created)
      } else {
        const res = await fetch(`/api/scripts/${editing.id}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        if (!res.ok) return
        const updated = await res.json()
        setEditing(null)
        setViewing(updated)
      }
      fetchScripts()
    } finally { setSaving(false) }
  }

  const remove = async (script) => {
    if (!confirm(`Delete "${script.title || 'Untitled'}"? Scheduled Python tasks using it will also be removed.`)) return
    await fetch(`/api/scripts/${script.id}`, { method: 'DELETE' })
    setViewing(null)
    setEditing(null)
    fetchScripts()
  }

  const togglePin = async (script) => {
    await fetch(`/api/scripts/${script.id}/pin?pinned=${!script.pinned}`, { method: 'PUT' })
    setViewing(prev => (prev && prev.id === script.id ? { ...prev, pinned: !script.pinned } : prev))
    fetchScripts()
  }

  const runScript = async (script) => {
    setRunning(true)
    clearRunState()
    const timeout = Number(timeoutSeconds) || 120
    try {
      const res = await fetch(`/api/scripts/${script.id}/run?timeout_seconds=${timeout}`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setRunOutput(data.detail || 'Run failed')
        setRunStatus('error')
        return
      }
      setRunOutput(data.output ?? '')
      setRunStatus(data.status || (data.ok ? 'success' : 'error'))
    } catch (e) {
      setRunOutput(e.message || 'Run failed')
      setRunStatus('error')
    } finally { setRunning(false) }
  }

  const formatDate = (iso) =>
    iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''

  const statusLabel = (s) =>
    s === 'success' ? 'OK' : s === 'timeout' ? 'Timeout' : s === 'error' ? 'Error' : s

  // ── View script ───────────────────────────
  if (viewing) {
    return (
      <div className="mn-view">
        <div className="mn-view-header">
          <button className="mn-back-btn" onClick={() => { setViewing(null); clearRunState(); window.scrollTo(0, 0) }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <span className="mn-view-header-title">Script</span>
          <span style={{ flex: 1 }} />
          <button className={`mn-action-btn ${viewing.pinned ? 'mn-pin-active' : ''}`} onClick={() => togglePin(viewing)} title={viewing.pinned ? 'Unpin' : 'Pin to top'}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill={viewing.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2l3 9h9l-7 5 3 9-8-6-8 6 3-9-7-5h9z" /></svg>
          </button>
          <button className="mn-action-btn" onClick={() => startEdit(viewing)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" /></svg>
          </button>
          <button className="mn-action-btn mn-action-danger" onClick={() => remove(viewing)}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /></svg>
          </button>
        </div>
        <div className="mn-view-body">
          <h2 className="mn-view-title">{viewing.title || 'Untitled'}</h2>
          <div className="mn-view-meta">
            <span>{formatDate(viewing.updated_at)}</span>
          </div>
          <div className="mn-script-runbar">
            <label className="mn-script-timeout">
              Timeout
              <input
                type="number"
                min={1}
                max={3600}
                value={timeoutSeconds}
                onChange={(e) => setTimeoutSeconds(e.target.value)}
              />
              s
            </label>
            <button
              type="button"
              className="mn-script-run-btn"
              disabled={running}
              onClick={() => runScript(viewing)}
            >
              {running ? 'Running…' : 'Run'}
            </button>
          </div>
          <div className="mn-script-section-title">
            <span>Output</span>
            {runStatus && (
              <span className={`python-task-status python-task-status--${runStatus}`}>
                {statusLabel(runStatus)}
              </span>
            )}
          </div>
          <pre className="python-task-output mn-script-output">
            {running ? 'Running…' : runOutput ?? '(tap Run to execute)'}
          </pre>
          <div className="mn-script-section-title"><span>Source</span></div>
          <pre className="mn-script-code">{viewing.source || ''}</pre>
        </div>
      </div>
    )
  }

  // ── Edit / New script ─────────────────────
  if (editing) {
    return (
      <div className="mn-edit">
        <div className="mn-view-header">
          <button className="mn-back-btn" onClick={() => setEditing(null)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <span className="mn-view-header-title">{editing === 'new' ? 'New Script' : 'Edit Script'}</span>
          <span style={{ flex: 1 }} />
          <button className="mn-save-btn" onClick={saveScript} disabled={saving || (!title.trim() && !source.trim())}>
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
        <div className="mn-edit-body">
          <input ref={titleRef} className="mn-edit-title" placeholder="Script title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <MobileCategorySelect categories={categories} value={categoryId} onChange={setCategoryId} />
          <textarea
            className="mn-edit-content mn-script-editor"
            placeholder="# Python source"
            value={source}
            onChange={(e) => setSource(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>
      </div>
    )
  }

  // ── Scripts list ──────────────────────────
  return (
    <div className="mn-list-view">
      <div className="mn-search-bar">
        <button className="mn-new-btn" onClick={() => startNew()} title="New script">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
        </button>
      </div>
      <div className="mn-filter-bar">
        <MobileCategorySelect categories={categories} value={filterCatId} onChange={setFilterCatId} />
      </div>
      <div className="mn-markdowns-list">
        {scripts.length === 0 ? (
          <div className="mn-empty">{filterCatId != null ? 'No scripts in this category.' : 'No scripts yet. Tap + to create one.'}</div>
        ) : (
          <MobileCategoryTree
            universeId={universeId}
            panelId="m.scripts"
            categories={categories}
            items={scripts}
            itemKind="scripts"
            getCategoryId={(s) => s.category_id}
            getTitle={(s) => s.title || ''}
            renderCategoryHeaderExtra={(categoryId) => (
              <span className="ma-cat-header-extra">
                <span className="ma-group-count">{scripts.filter((s) => (s.category_id ?? null) === (categoryId ?? null)).length}</span>
                <button
                  type="button"
                  className="ma-cat-new-md-btn"
                  title={categoryId == null ? 'New script in Uncategorized' : 'New script in this category'}
                  aria-label={categoryId == null ? 'New script in Uncategorized' : 'New script in this category'}
                  onClick={(e) => {
                    e.stopPropagation()
                    startNew(categoryId)
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
              </span>
            )}
            renderItem={(script) => (
              <div key={script.id} className={`mn-markdown-card ${script.pinned ? 'pinned' : ''}`} onClick={() => openScript(script)}>
                <div className="mn-markdown-title">
                  {script.pinned && <svg className="mn-pin-icon" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1"><path d="M12 2l3 9h9l-7 5 3 9-8-6-8 6 3-9-7-5h9z" /></svg>}
                  {script.title || 'Untitled'}
                </div>
                <div className="mn-markdown-preview mn-script-card-preview">
                  {(script.source || '').split('\n').filter(l => l.trim()).slice(0, 2).join(' · ').slice(0, 100)}
                </div>
                <div className="mn-markdown-card-footer">
                  <span className="mn-markdown-date">{formatDate(script.updated_at)}</span>
                </div>
              </div>
            )}
          />
        )}
      </div>
    </div>
  )
}

// ── Read-only Documents, Links, Diagrams (tab views) ────

function formatDocSize(bytes) {
  if (bytes == null || Number.isNaN(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function openDocumentFile(doc) {
  const viewable = ['pdf', 'xlsx', 'xls']
  const endpoint = viewable.includes(doc.extension) ? 'view' : 'download'
  window.open(`/api/documents/${endpoint}?path=${encodeURIComponent(doc.path)}`, '_blank', 'noopener,noreferrer')
}

function MobileDocumentsReadonly({ categories, universeId }) {
  const [docs, setDocs] = useState([])
  const [filterCatId, setFilterCatId] = useState(null)

  const fetchDocs = useCallback(() => {
    const params = new URLSearchParams()
    if (filterCatId !== null) params.set('category_id', filterCatId)
    if (universeId) params.set('universe_id', universeId)
    fetch(`/api/documents?${params}`)
      .then(r => r.json())
      .then(setDocs)
      .catch(() => {})
  }, [filterCatId, universeId])

  useEffect(() => { fetchDocs() }, [universeId, filterCatId, fetchDocs])

  return (
    <div className="mn-list-view">
      <div className="markdowns-header">
        <span className="markdowns-header-title">Documents</span>
      </div>
      <div className="mn-filter-bar">
        <MobileCategorySelect categories={categories} value={filterCatId} onChange={setFilterCatId} />
      </div>
      <div className="mn-markdowns-list">
        {docs.length === 0 ? (
          <div className="mn-empty">{filterCatId != null ? 'No documents in this category.' : 'No documents yet.'}</div>
        ) : (
          <MobileCategoryTree
            universeId={universeId}
            panelId="m.documents"
            categories={categories}
            items={docs}
            itemKind="archive"
            getCategoryId={(d) => d.category_id}
            getTitle={(d) => d.name || ''}
            renderCategoryHeaderExtra={(categoryId) => (
              <span className="ma-group-count">{docs.filter((d) => (d.category_id ?? null) === (categoryId ?? null)).length}</span>
            )}
            renderItem={(doc) => (
              <button
                key={doc.path}
                type="button"
                className="mn-markdown-card"
                style={{ width: '100%', border: 'none', background: 'none', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
                onClick={() => openDocumentFile(doc)}
              >
                <div className="mn-markdown-title">{doc.name}</div>
                <div className="mn-markdown-preview">{doc.extension?.toUpperCase() || '—'} · {formatDocSize(doc.size)}</div>
              </button>
            )}
          />
        )}
      </div>
    </div>
  )
}

function MobileLinksReadonly({ categories, universeId }) {
  const [links, setLinks] = useState([])
  const [filterCatId, setFilterCatId] = useState(null)

  const fetchLinks = useCallback(() => {
    const params = new URLSearchParams()
    if (filterCatId !== null) params.set('category_id', filterCatId)
    if (universeId) params.set('universe_id', universeId)
    fetch(`/api/links?${params}`)
      .then(r => r.json())
      .then(setLinks)
      .catch(() => {})
  }, [filterCatId, universeId])

  useEffect(() => { fetchLinks() }, [universeId, filterCatId, fetchLinks])

  return (
    <div className="mn-list-view">
      <div className="markdowns-header">
        <span className="markdowns-header-title">Links</span>
      </div>
      <div className="mn-filter-bar">
        <MobileCategorySelect categories={categories} value={filterCatId} onChange={setFilterCatId} />
      </div>
      <div className="mn-markdowns-list">
        {links.length === 0 ? (
          <div className="mn-empty">{filterCatId != null ? 'No links in this category.' : 'No links yet.'}</div>
        ) : (
          <MobileCategoryTree
            universeId={universeId}
            panelId="m.links"
            categories={categories}
            items={links}
            itemKind="links"
            getCategoryId={(l) => l.category_id}
            getTitle={(l) => l.title || l.url || ''}
            renderCategoryHeaderExtra={(categoryId) => (
              <span className="ma-group-count">{links.filter((l) => (l.category_id ?? null) === (categoryId ?? null)).length}</span>
            )}
            renderItem={(link) => (
              <button
                key={link.id}
                type="button"
                className="mn-markdown-card"
                style={{ width: '100%', border: 'none', background: 'none', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
                onClick={() => link.url && window.open(link.url, '_blank', 'noopener,noreferrer')}
              >
                <div className="mn-markdown-title">{link.title || link.url || 'Untitled'}</div>
                <div className="mn-markdown-preview">{link.url}</div>
              </button>
            )}
          />
        )}
      </div>
    </div>
  )
}

function MobileDiagramReadonly({ title, dataJson, onBack }) {
  const initialData = useMemo(() => {
    const parsed = parseDiagramData(dataJson || EMPTY_DIAGRAM_JSON)
    const hasSavedView = parsed.appState?.scrollX != null && parsed.appState?.scrollY != null
    return {
      elements: parsed.elements || [],
      appState: { ...parsed.appState, theme: 'dark' },
      files: parsed.files || {},
      scrollToContent: !hasSavedView,
    }
  }, [dataJson])

  return (
    <div className="mn-view m-diagram-readonly-root">
      <div className="mn-view-header" style={{ borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        <button type="button" className="mn-back-btn" onClick={onBack} aria-label="Back">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
        </button>
        <span className="mn-view-header-title">{title || 'Diagram'}</span>
        <span style={{ flex: 1 }} />
      </div>
      <div className="m-excalidraw-mobile">
        <Excalidraw
          key={dataJson}
          initialData={initialData}
          viewModeEnabled
          theme="dark"
          UIOptions={{
            canvasActions: {
              loadScene: false,
              export: false,
              saveAsImage: false,
              toggleTheme: false,
            },
          }}
        />
      </div>
    </div>
  )
}

function MobileDiagramsReadonly({ categories, universeId }) {
  const [diagrams, setDiagrams] = useState([])
  const [filterCatId, setFilterCatId] = useState(null)
  const [viewing, setViewing] = useState(null)

  const fetchDiagrams = useCallback(() => {
    const params = new URLSearchParams()
    if (filterCatId !== null) params.set('category_id', filterCatId)
    if (universeId) params.set('universe_id', universeId)
    fetch(`/api/diagrams?${params}`)
      .then(r => r.json())
      .then(setDiagrams)
      .catch(() => {})
  }, [filterCatId, universeId])

  useEffect(() => { fetchDiagrams() }, [universeId, filterCatId, fetchDiagrams])

  const openDiagram = async (d) => {
    let full = d
    if (d.data === undefined || d.data === null) {
      try {
        const res = await fetch(`/api/diagrams/${d.id}`)
        if (!res.ok) return
        full = await res.json()
      } catch {
        return
      }
    }
    setViewing(full)
  }

  if (viewing) {
    return (
      <MobileDiagramReadonly
        title={viewing.title}
        dataJson={viewing.data}
        onBack={() => setViewing(null)}
      />
    )
  }

  return (
    <div className="mn-list-view">
      <div className="markdowns-header">
        <span className="markdowns-header-title">Diagrams</span>
      </div>
      <div className="mn-filter-bar">
        <MobileCategorySelect categories={categories} value={filterCatId} onChange={setFilterCatId} />
      </div>
      <div className="mn-markdowns-list">
        {diagrams.length === 0 ? (
          <div className="mn-empty">{filterCatId != null ? 'No diagrams in this category.' : 'No diagrams yet.'}</div>
        ) : (
          <MobileCategoryTree
            universeId={universeId}
            panelId="m.diagrams"
            categories={categories}
            items={diagrams}
            itemKind="diagrams"
            getCategoryId={(d) => d.category_id}
            getTitle={(d) => d.title || ''}
            renderCategoryHeaderExtra={(categoryId) => (
              <span className="ma-group-count">{diagrams.filter((d) => (d.category_id ?? null) === (categoryId ?? null)).length}</span>
            )}
            renderItem={(d) => (
              <button
                key={d.id}
                type="button"
                className="mn-markdown-card"
                style={{ width: '100%', border: 'none', background: 'none', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
                onClick={() => openDiagram(d)}
              >
                <div className="mn-markdown-title">{d.title || 'Untitled'}</div>
                {d.updated_at && <div className="mn-markdown-preview">{d.updated_at}</div>}
              </button>
            )}
          />
        )}
      </div>
    </div>
  )
}

function MobileCategories({ categories, universeId, onRefresh }) {
  const handleCategoryAction = async (action, payload) => {
    if (action === 'add') {
      const name = payload.name || prompt('Category name:')
      if (!name?.trim()) return
      await fetch(`/api/categories?universe_id=${universeId || 1}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), parent_id: payload.parentId }),
      })
    } else if (action === 'rename') {
      const cat = categories.find(c => c.id === payload.id)
      await fetch(`/api/categories/${payload.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: payload.name, emoji: cat?.emoji || null }),
      })
    } else if (action === 'emoji') {
      const cat = categories.find(c => c.id === payload.id)
      await fetch(`/api/categories/${payload.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: cat?.name || '', emoji: payload.emoji }),
      })
    } else if (action === 'delete') {
      if (!confirm(`Delete category "${payload.name}" and all its sub-categories?`)) return
      await fetch(`/api/categories/${payload.id}`, { method: 'DELETE' })
    } else if (action === 'move') {
      await fetch(`/api/categories/${payload.id}/move?direction=${payload.direction}`, { method: 'PUT' })
    } else if (action === 'move-to-root') {
      await fetch(`/api/categories/${payload.id}/move-to-root`, { method: 'PUT' })
    } else if (action === 'move-to-parent') {
      const response = await fetch(`/api/categories/${payload.id}/move-to-parent`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parent_id: payload.parentId }),
      })
      if (!response.ok) {
        const error = await response.json().catch(() => ({}))
        window.alert(error.detail || 'Could not move category')
        return false
      }
    }
    onRefresh?.()
    return true
  }

  return (
    <div className="m-category-panel mn-list-view">
      <div className="markdowns-header m-category-panel-header">
        <span className="markdowns-header-title">Categories</span>
      </div>
      <div className="m-category-tree-scroll">
        <CategoryTree
          categories={categories}
          selectedId={null}
          onSelect={() => {}}
          onAdd={(parentId, name) => handleCategoryAction('add', { parentId, name })}
          onRename={(id, name) => handleCategoryAction('rename', { id, name })}
          onDelete={(id, name) => handleCategoryAction('delete', { id, name })}
          onUpdateEmoji={(id, emoji) => handleCategoryAction('emoji', { id, emoji })}
          onMoveCategory={(id, direction) => handleCategoryAction('move', { id, direction })}
          onMoveToRoot={(id) => handleCategoryAction('move-to-root', { id })}
          onMoveToParent={(id, parentId) => handleCategoryAction('move-to-parent', { id, parentId })}
        />
      </div>
    </div>
  )
}

// ── Main mobile app ───────────────────────────────────

function MobileHelpView({ onClose }) {
  const [section, setSection] = useState('slack')
  const origin = window.location.origin

  return (
    <div className="m-help-fullscreen">
      <div className="m-help-header">
        <button className="m-help-back" onClick={onClose}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
        </button>
        <h2>Help &amp; Setup</h2>
      </div>
      <div className="m-help-tabs">
        <button className={`m-help-tab ${section === 'slack' ? 'active' : ''}`} onClick={() => setSection('slack')}>Slack</button>
        <button className={`m-help-tab ${section === 'mcp' ? 'active' : ''}`} onClick={() => setSection('mcp')}>MCP</button>
      </div>
      <div className="m-help-body">
        {section === 'slack' && (
          <div className="m-help-section">
            <h3>Slack Bot Setup</h3>
            <p>Astro uses a Slack bot for agent task delivery. Set these environment variables before starting the server.</p>
            <div className="m-help-details">
              <div className="m-help-row"><span>SLACK_BOT_TOKEN</span><code>Bot token (xoxb-…) from your Slack app</code></div>
              <div className="m-help-row"><span>SLACK_DEFAULT_CHANNEL_ID</span><code>Default channel ID for agent messages</code></div>
            </div>
            <h4>Getting started</h4>
            <p>Create a Slack app with bot scopes <code>chat:write</code>, <code>channels:read</code>, and <code>groups:read</code>. Install it to your workspace and invite the bot to target channels.</p>
            <h4>Example (.env)</h4>
            <div className="m-help-code">
              <div className="m-help-code-title">.env</div>
              <pre>{`SLACK_BOT_TOKEN=xoxb-your-bot-token
SLACK_DEFAULT_CHANNEL_ID=C0123456789`}</pre>
            </div>
          </div>
        )}
        {section === 'mcp' && (
          <div className="m-help-section">
            <h3>Connecting AI Agents via MCP</h3>
            <p>Astro exposes a stateless HTTP-based MCP (Model Context Protocol) server for AI agents.</p>
            <div className="m-help-details">
              <div className="m-help-row"><span>MCP URL</span><code>{origin}/mcp</code></div>
              <div className="m-help-row"><span>Transport</span><code>HTTP (Streamable)</code></div>
            </div>
            <h4>Agent Configuration</h4>
            <div className="m-help-code">
              <div className="m-help-code-title">mcp_config.json</div>
              <pre>{JSON.stringify({ mcpServers: { astro: { url: `${origin}/mcp` } } }, null, 2)}</pre>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function MobileApp() {
  const [menuOpen, setMenuOpen] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false)
  const [view, setView] = useState('dashboard')
  const [categories, setCategories] = useState([])
  const [universes, setUniverses] = useState([])
  const [currentUniverseId, setCurrentUniverseId] = useState(null)
  const [openMarkdownRequest, setOpenMarkdownRequest] = useState(null)

  useEffect(() => {
    document.documentElement.classList.add('m-mobile-shell')
    document.body.classList.add('m-mobile-shell')
    return () => {
      document.documentElement.classList.remove('m-mobile-shell')
      document.body.classList.remove('m-mobile-shell')
    }
  }, [])

  useEffect(() => {
    fetch('/api/universes').then(r => r.json()).then(data => {
      setUniverses(data)
      fetch('/api/settings/selected_universe').then(r => r.json()).then(d => {
        const saved = d.value ? Number(d.value) : null
        if (saved && data.some(u => u.id === saved)) setCurrentUniverseId(saved)
        else if (data.length > 0) setCurrentUniverseId(data[0].id)
      }).catch(() => { if (data.length > 0) setCurrentUniverseId(data[0].id) })
    }).catch(() => {})
  }, [])

  useEffect(() => {
    if (currentUniverseId === null) return
    const params = `?universe_id=${currentUniverseId}`
    fetch(`/api/categories${params}`).then(r => r.json()).then(setCategories).catch(() => {})
  }, [currentUniverseId])

  const refreshCategories = useCallback(() => {
    if (currentUniverseId === null) return
    fetch(`/api/categories?universe_id=${currentUniverseId}`)
      .then(r => r.json())
      .then(setCategories)
      .catch(() => {})
  }, [currentUniverseId])

  const handleMobileSearchResult = useCallback((result) => {
    const viewMap = {
      markdown: 'markdowns',
      script: 'scripts',
      document: 'documents',
      link: 'links',
      diagram: 'diagrams',
      table: 'tables',
    }
    if (result.content_type === 'link' && result.url) {
      window.open(result.url, '_blank', 'noopener,noreferrer')
      return
    }
    const next = viewMap[result.content_type]
    if (next) setView(next)
  }, [])

  return (
    <div className="m-app">
      {/* Header */}
      <header className="m-header">
        <button className="m-menu-btn" onClick={() => setMenuOpen(!menuOpen)}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {menuOpen
              ? <><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></>
              : <><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></>}
          </svg>
        </button>
        <span style={{ flex: 1 }} />
        <button type="button" className="m-menu-btn" onClick={() => setGlobalSearchOpen(true)} title="Search">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </button>
        {universes.length > 0 && (
          <div className="m-universe-switcher">
            {universes.length > 1 && (
              <button className="m-universe-arrow" onClick={() => {
                const idx = universes.findIndex(u => u.id === currentUniverseId)
                const prev = universes[(idx - 1 + universes.length) % universes.length]
                if (prev) { setCurrentUniverseId(prev.id); fetch('/api/settings/selected_universe', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: String(prev.id) }) }).catch(() => {}) }
              }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
              </button>
            )}
            <span className="m-universe-name">{universes.find(u => u.id === currentUniverseId)?.name || '—'}</span>
            {universes.length > 1 && (
              <button className="m-universe-arrow" onClick={() => {
                const idx = universes.findIndex(u => u.id === currentUniverseId)
                const next = universes[(idx + 1) % universes.length]
                if (next) { setCurrentUniverseId(next.id); fetch('/api/settings/selected_universe', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: String(next.id) }) }).catch(() => {}) }
              }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
              </button>
            )}
          </div>
        )}
        <span style={{ flex: 1 }} />
      </header>

      {/* Slide-out menu */}
      {menuOpen && <div className="m-menu-overlay" onClick={() => setMenuOpen(false)} />}
      <nav className={`m-menu ${menuOpen ? 'open' : ''}`}>
        <div className="m-menu-section">
          <div className="m-menu-section-title">Actions</div>
          <button className="m-menu-item" onClick={() => { setView('dashboard'); setMenuOpen(false) }}>Dashboard</button>
          <a className="m-menu-item m-menu-link" href="/">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2" /><line x1="8" y1="21" x2="16" y2="21" /><line x1="12" y1="17" x2="12" y2="21" /></svg>
            Desktop Version
          </a>
          <button className="m-menu-item m-menu-link m-menu-help" onClick={() => { setShowHelp(true); setMenuOpen(false) }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
            Help &amp; Setup
          </button>
        </div>
        <div className="m-menu-section">
          <div className="m-menu-section-title">Organize</div>
          <button className="m-menu-item" onClick={() => { setView('categories'); setMenuOpen(false) }}>Categories</button>
          <button className="m-menu-item" onClick={() => { setView('agent-tasks'); setMenuOpen(false) }}>Agent tasks</button>
          <button className="m-menu-item" onClick={() => { setView('python-tasks'); setMenuOpen(false) }}>Python tasks</button>
        </div>
      </nav>

      {/* Content area */}
      <div className="m-content">
        <ChatBackground variant="mobile">
        {view === 'dashboard' && (
          <div className="m-dashboard-shell">
            <Dashboard
              key={currentUniverseId ?? 'none'}
              universeId={currentUniverseId}
              categories={categories}
              variant="mobile"
              onOpenMarkdown={(markdown) => {
                setOpenMarkdownRequest(markdown)
                setView('markdowns')
              }}
            />
          </div>
        )}
        {view === 'markdowns' && (
          <MobileMarkdowns
            categories={categories}
            universeId={currentUniverseId}
            openMarkdown={openMarkdownRequest}
            onOpenMarkdownConsumed={() => setOpenMarkdownRequest(null)}
          />
        )}
        {view === 'tables' && <MobileTables categories={categories} universeId={currentUniverseId} />}
        {view === 'scripts' && <MobileScripts categories={categories} universeId={currentUniverseId} />}
        {view === 'documents' && <MobileDocumentsReadonly categories={categories} universeId={currentUniverseId} />}
        {view === 'links' && <MobileLinksReadonly categories={categories} universeId={currentUniverseId} />}
        {view === 'diagrams' && <MobileDiagramsReadonly categories={categories} universeId={currentUniverseId} />}
        {view === 'categories' && (
          <MobileCategories categories={categories} universeId={currentUniverseId} onRefresh={refreshCategories} />
        )}
        {view === 'agent-tasks' && (
          <div className="m-agent-tasks-shell">
            <AgentTasksPanel universeId={currentUniverseId} mobileReadOnly />
          </div>
        )}
        {view === 'python-tasks' && (
          <div className="m-agent-tasks-shell">
            <PythonTasksPanel universeId={currentUniverseId} mobileReadOnly />
          </div>
        )}
        </ChatBackground>
      </div>

      {/* Bottom tab bar */}
      <nav className="m-tab-bar m-tab-bar-scroll">
        <button className={`m-tab ${view === 'dashboard' ? 'active' : ''}`} onClick={() => setView('dashboard')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /><rect x="3" y="14" width="7" height="7" />
          </svg>
          <span>Home</span>
        </button>
        <button className={`m-tab ${view === 'markdowns' ? 'active' : ''}`} onClick={() => setView('markdowns')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /></svg>
          <span>Markdowns</span>
        </button>
        <button className={`m-tab ${view === 'tables' ? 'active' : ''}`} onClick={() => setView('tables')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/></svg>
          <span>Tables</span>
        </button>
        <button className={`m-tab ${view === 'documents' ? 'active' : ''}`} onClick={() => setView('documents')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="21 8 21 21 3 21 3 8" />
            <rect x="1" y="3" width="22" height="5" />
            <line x1="10" y1="12" x2="14" y2="12" />
          </svg>
          <span>Docs</span>
        </button>
        <button className={`m-tab ${view === 'links' ? 'active' : ''}`} onClick={() => setView('links')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          </svg>
          <span>Links</span>
        </button>
        <button className={`m-tab ${view === 'diagrams' ? 'active' : ''}`} onClick={() => setView('diagrams')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /><rect x="3" y="14" width="7" height="7" />
          </svg>
          <span>Diagrams</span>
        </button>
        <button className={`m-tab ${view === 'scripts' ? 'active' : ''}`} onClick={() => setView('scripts')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" />
          </svg>
          <span>Scripts</span>
        </button>
        <button className={`m-tab ${view === 'categories' ? 'active' : ''}`} onClick={() => setView('categories')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
          <span>Categories</span>
        </button>
        <button className={`m-tab ${view === 'agent-tasks' ? 'active' : ''}`} onClick={() => setView('agent-tasks')}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 11l3 3L22 4" />
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
          </svg>
          <span>Tasks</span>
        </button>
      </nav>
      {showHelp && <MobileHelpView onClose={() => setShowHelp(false)} />}
      <GlobalSearch
        open={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        universeId={currentUniverseId}
        universes={universes}
        onSelectResult={handleMobileSearchResult}
      />
    </div>
  )
}

export default MobileApp
