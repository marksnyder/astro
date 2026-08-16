import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import CodeMirror from '@uiw/react-codemirror'
import { markdown as markdownLang } from '@codemirror/lang-markdown'
import { EditorView } from '@codemirror/view'
import { vscodeDark } from '@uiw/codemirror-theme-vscode'
import { CategoryPicker, EmojiPopover } from './CategoryTree'
import { MoveToUniverseButton } from './MoveToUniverseButton'
import ContentCanvasShell from './categoryCanvas/ContentCanvasShell'
import { ActionIconButton, CanvasItemRow } from './categoryCanvas/CanvasItemRow'

// ── MCP tool templates ────────────────────────────────

const MD_MCP_DIRECT = {
  search: (uid) => `> Use the \`search\` tool to find "<query>" in the knowledge base${uid ? ` (universe_id: ${uid})` : ''}\n`,
  search_markdowns: (uid) => `> Use the \`search_markdowns\` tool to search for markdowns matching "<query>"${uid ? ` (universe_id: ${uid})` : ''}\n`,
  write_markdown: (uid) => `> Use the \`write_markdown\` tool to create a new markdown with title: "<title>", body: "<content>"${uid ? ` (universe_id: ${uid})` : ''}\n`,
  list_all_categories: (uid) => `> Use the \`list_all_categories\` tool to list all categories${uid ? ` (universe_id: ${uid})` : ''}\n`,
  write_category: (uid) => `> Use the \`write_category\` tool to create a category with name: "<name>"${uid ? ` (universe_id: ${uid})` : ''}\n`,
  search_links: (uid) => `> Use the \`search_links\` tool to search for bookmarks matching "<query>"${uid ? ` (universe_id: ${uid})` : ''}\n`,
  write_link: (uid) => `> Use the \`write_link\` tool to save a bookmark with title: "<title>", url: "<url>"${uid ? ` (universe_id: ${uid})` : ''}\n`,
  list_documents: (uid) => `> Use the \`list_documents\` tool to list all uploaded documents${uid ? ` (universe_id: ${uid})` : ''}\n`,
  upload_document: (uid) => `> Use the \`upload_document\` tool to upload a document with filename: "<filename>", content: "<content>"${uid ? ` (universe_id: ${uid})` : ''}\n`,
  list_all_universes: () => '> Use the `list_all_universes` tool to list all available universes\n',
  set_default_universe: () => '> Use the `set_default_universe` tool to set the default universe (universe_id: <id>)\n',
  get_stats: () => '> Use the `get_stats` tool to get vector store statistics\n',
}

const MD_UNIVERSE_TOOLS = new Set([
  'search', 'search_markdowns', 'write_markdown',
  'list_all_categories', 'write_category',
  'search_links', 'write_link', 'list_documents', 'upload_document',
])

function MdUniversePicker({ tool, onConfirm, onClose }) {
  const [universes, setUniverses] = useState([])
  const [selected, setSelected] = useState('')
  useEffect(() => { fetch('/api/universes').then(r => r.json()).then(setUniverses).catch(() => {}) }, [])
  return (
    <div className="feed-key-modal-overlay">
      <div className="feed-key-modal" style={{ maxWidth: 380 }}>
        <div className="feed-key-modal-header">
          <h3>Select Universe</h3>
          <button type="button" className="feed-key-modal-close" onClick={onClose}>&times;</button>
        </div>
        <p className="feed-post-modal-desc">Choose a universe for the <code>{tool}</code> tool, or use the default.</p>
        <select className="prompt-form-input" value={selected} onChange={e => setSelected(e.target.value)} style={{ margin: '8px 16px', width: 'calc(100% - 32px)' }}>
          <option value="">Default Universe</option>
          {universes.map(u => <option key={u.id} value={u.id}>{u.name} (#{u.id})</option>)}
        </select>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 16px' }}>
          <button type="button" className="prompt-form-cancel" onClick={onClose}>Cancel</button>
          <button type="button" className="prompt-form-save" onClick={() => { onConfirm(selected ? Number(selected) : null); onClose(); }}>Insert</button>
        </div>
      </div>
    </div>
  )
}

function MdMcpLookup({ tool, onInsert, onClose }) {
  const [items, setItems] = useState([])
  const [search, setSearch] = useState('')

  const endpoints = {
    read_markdown: '/api/markdowns', update_markdown: '/api/markdowns', delete_markdown: '/api/markdowns',
    update_category: '/api/categories', delete_category: '/api/categories',
    update_link: '/api/links', delete_link: '/api/links',
    delete_document: '/api/documents',
  }
  const titles = {
    read_markdown: 'Read Markdown', update_markdown: 'Update Markdown', delete_markdown: 'Delete Markdown',
    update_category: 'Update Category', delete_category: 'Delete Category',
    update_link: 'Update Link', delete_link: 'Delete Link',
    delete_document: 'Delete Document',
  }
  const descs = {
    read_markdown: 'Select a markdown to read.', update_markdown: 'Select a markdown to update.', delete_markdown: 'Select a markdown to delete.',
    update_category: 'Select a category to update.', delete_category: 'Select a category to delete.',
    update_link: 'Select a link to update.', delete_link: 'Select a link to delete.',
    delete_document: 'Select a document to delete.',
  }

  useEffect(() => {
    const url = endpoints[tool]
    if (url) fetch(url).then(r => r.json()).then(setItems).catch(() => {})
  }, [tool])

  const filtered = items.filter(i => {
    if (!search) return true
    return (i.title || i.name || '').toLowerCase().includes(search.toLowerCase())
  })

  const handleSelect = (item) => {
    const name = item.title || item.name || 'Untitled'
    const id = item.id
    const path = item.path || ''
    const tpls = {
      read_markdown: `> Use the \`read_markdown\` tool to read markdown "${name}" (markdown_id: ${id})\n`,
      update_markdown: `> Use the \`update_markdown\` tool to update markdown "${name}" (markdown_id: ${id}) with title: "<title>", body: "<body>"\n`,
      delete_markdown: `> Use the \`delete_markdown\` tool to delete markdown "${name}" (markdown_id: ${id})\n`,
      update_category: `> Use the \`update_category\` tool to update category "${name}" (category_id: ${id}) with name: "<name>"\n`,
      delete_category: `> Use the \`delete_category\` tool to delete category "${name}" (category_id: ${id})\n`,
      update_link: `> Use the \`update_link\` tool to update link "${name}" (link_id: ${id}) with title: "<title>", url: "<url>"\n`,
      delete_link: `> Use the \`delete_link\` tool to delete link "${name}" (link_id: ${id})\n`,
      delete_document: `> Use the \`delete_document\` tool to delete document "${name}" (path: "${path}")\n`,
    }
    onInsert(tpls[tool] || '')
    onClose()
  }

  return (
    <div className="feed-key-modal-overlay">
      <div className="feed-key-modal">
        <div className="feed-key-modal-header"><h3>{titles[tool]}</h3><button type="button" className="feed-key-modal-close" onClick={onClose}>&times;</button></div>
        <p className="feed-post-modal-desc">{descs[tool]}</p>
        <input className="prompt-form-input feed-key-modal-search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search..." autoFocus />
        <div className="feed-key-modal-list">
          {filtered.length === 0 && <div className="feed-key-lookup-empty">No items found</div>}
          {filtered.map(item => (
            <div key={item.id} className="feed-key-lookup-item" onClick={() => handleSelect(item)} style={{ cursor: 'pointer' }}>
              <span className="feed-key-lookup-title">{item.title || item.name || 'Untitled'}</span>
              <code className="feed-key-lookup-key">#{item.id}</code>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── Markdown Editor ───────────────────────────────────

function MarkdownEditor({ value, onChange, placeholder }) {
  const viewRef = useRef(null)
  const mcpBtnRef = useRef(null)
  const selectionRef = useRef({ from: 0, to: 0 })
  const [showInsertMenu, setShowInsertMenu] = useState(false)
  const [insertMenuPos, setInsertMenuPos] = useState(null)
  const [mcpLookup, setMcpLookup] = useState(null)
  const [universePicker, setUniversePicker] = useState(null)

  const extensions = useMemo(
    () => [markdownLang(), EditorView.lineWrapping],
    [],
  )

  const rememberSelection = () => {
    const view = viewRef.current
    if (!view) return
    const { from, to } = view.state.selection.main
    selectionRef.current = { from, to }
  }

  const insert = (before, after = '') => {
    const view = viewRef.current
    if (!view) return
    const { from, to } = view.state.selection.main
    const selected = view.state.sliceDoc(from, to)
    const replacement = before + (selected || 'text') + after
    const cursorFrom = selected ? from + replacement.length : from + before.length
    const cursorTo = selected ? cursorFrom : cursorFrom + 4
    view.dispatch({
      changes: { from, to, insert: replacement },
      selection: { anchor: cursorFrom, head: cursorTo },
    })
    view.focus()
    selectionRef.current = { from: cursorFrom, to: cursorTo }
  }

  const insertLine = (prefix) => {
    const view = viewRef.current
    if (!view) return
    const { from } = view.state.selection.main
    const line = view.state.doc.lineAt(from)
    const pos = line.from + prefix.length
    view.dispatch({
      changes: { from: line.from, insert: prefix },
      selection: { anchor: pos },
    })
    view.focus()
    selectionRef.current = { from: pos, to: pos }
  }

  const insertBlock = (block) => {
    const view = viewRef.current
    if (!view) return
    const { from } = view.state.selection.main
    const doc = view.state.doc.toString()
    const needsNewline = from > 0 && doc[from - 1] !== '\n' ? '\n' : ''
    const insertText = needsNewline + block + '\n'
    const pos = from + insertText.length
    view.dispatch({
      changes: { from, insert: insertText },
      selection: { anchor: pos },
    })
    view.focus()
    selectionRef.current = { from: pos, to: pos }
  }

  const insertTextAtCursor = (text) => {
    const view = viewRef.current
    if (!view) return
    const { from, to } = selectionRef.current
    const safeFrom = Math.min(from, view.state.doc.length)
    const safeTo = Math.min(to, view.state.doc.length)
    const pos = safeFrom + text.length
    view.dispatch({
      changes: { from: safeFrom, to: safeTo, insert: text },
      selection: { anchor: pos },
    })
    view.focus()
    selectionRef.current = { from: pos, to: pos }
  }

  return (
    <div className="md-editor-wrapper">
      <div className="md-toolbar">
        <div className="md-toolbar-group">
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertLine('# ')} title="Heading 1">H1</button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertLine('## ')} title="Heading 2">H2</button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertLine('### ')} title="Heading 3">H3</button>
        </div>
        <div className="md-toolbar-sep" />
        <div className="md-toolbar-group">
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insert('**', '**')} title="Bold">
            <strong>B</strong>
          </button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insert('*', '*')} title="Italic">
            <em>I</em>
          </button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insert('~~', '~~')} title="Strikethrough">
            <s>S</s>
          </button>
        </div>
        <div className="md-toolbar-sep" />
        <div className="md-toolbar-group">
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insert('`', '`')} title="Inline code">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
          </button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertBlock('```\n\n```')} title="Code block">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><polyline points="9 8 5 12 9 16"/><polyline points="15 8 19 12 15 16"/></svg>
          </button>
        </div>
        <div className="md-toolbar-sep" />
        <div className="md-toolbar-group">
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertLine('- ')} title="Bullet list">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3" cy="6" r="1.5" fill="currentColor"/><circle cx="3" cy="12" r="1.5" fill="currentColor"/><circle cx="3" cy="18" r="1.5" fill="currentColor"/></svg>
          </button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertLine('1. ')} title="Numbered list">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><text x="1" y="8" fontSize="7" fill="currentColor" stroke="none" fontFamily="sans-serif">1</text><text x="1" y="14" fontSize="7" fill="currentColor" stroke="none" fontFamily="sans-serif">2</text><text x="1" y="20" fontSize="7" fill="currentColor" stroke="none" fontFamily="sans-serif">3</text></svg>
          </button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertLine('- [ ] ')} title="Task list">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="6" height="6" rx="1"/><line x1="12" y1="8" x2="21" y2="8"/><rect x="3" y="14" width="6" height="6" rx="1"/><line x1="12" y1="17" x2="21" y2="17"/></svg>
          </button>
        </div>
        <div className="md-toolbar-sep" />
        <div className="md-toolbar-group">
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertLine('> ')} title="Blockquote">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="3" y1="4" x2="3" y2="20"/><line x1="8" y1="8" x2="21" y2="8"/><line x1="8" y1="16" x2="21" y2="16"/></svg>
          </button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insert('[', '](url)')} title="Link">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
          </button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertBlock('---')} title="Horizontal rule">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="2" y1="12" x2="22" y2="12"/></svg>
          </button>
          <button className="md-toolbar-btn" onMouseDown={e => e.preventDefault()} onClick={() => insertBlock('| Header | Header |\n| ------ | ------ |\n| Cell   | Cell   |')} title="Table">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="12" y1="3" x2="12" y2="21"/></svg>
          </button>
          <div className="md-toolbar-emoji" onMouseDown={rememberSelection}>
            <EmojiPopover
              triggerEmoji="😀"
              title="Insert emoji"
              showClear={false}
              preserveFocus
              onSelect={insertTextAtCursor}
            />
          </div>
        </div>
        <div className="md-toolbar-sep" />
        <div className="md-toolbar-group" style={{ position: 'relative' }}>
          <button ref={mcpBtnRef} className="md-toolbar-btn md-insert-btn" onMouseDown={e => e.preventDefault()} onClick={() => { if (!showInsertMenu && mcpBtnRef.current) { const r = mcpBtnRef.current.getBoundingClientRect(); const menuH = 400; const spaceBelow = window.innerHeight - r.bottom - 8; const top = spaceBelow >= menuH ? r.bottom + 4 : Math.max(8, r.top - menuH - 4); setInsertMenuPos({ top, left: Math.min(r.left, window.innerWidth - 240) }); } setShowInsertMenu(!showInsertMenu); }} title="MCP Tools">
            <span style={{ marginRight: 2, fontSize: '11px' }}>MCP</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
          </button>
          {showInsertMenu && insertMenuPos && (
            <div className="md-insert-menu" style={{ top: insertMenuPos.top, left: insertMenuPos.left }}>
              {[
                { type: 'direct', name: 'search' },
                { type: 'sep' },
                { type: 'direct', name: 'search_markdowns' }, { type: 'direct', name: 'write_markdown' },
                { type: 'lookup', name: 'read_markdown' }, { type: 'lookup', name: 'update_markdown' }, { type: 'lookup', name: 'delete_markdown' },
                { type: 'sep' },
                { type: 'direct', name: 'list_all_categories' }, { type: 'direct', name: 'write_category' },
                { type: 'lookup', name: 'update_category' }, { type: 'lookup', name: 'delete_category' },
                { type: 'sep' },
                { type: 'direct', name: 'search_links' }, { type: 'direct', name: 'write_link' },
                { type: 'lookup', name: 'update_link' }, { type: 'lookup', name: 'delete_link' },
                { type: 'sep' },
                { type: 'direct', name: 'list_documents' }, { type: 'direct', name: 'upload_document' },
                { type: 'lookup', name: 'delete_document' },
                { type: 'sep' },
                { type: 'direct', name: 'list_all_universes' }, { type: 'direct', name: 'set_default_universe' },
                { type: 'sep' },
                { type: 'direct', name: 'get_stats' },
              ].map((item, i) => item.type === 'sep' ? (
                <div key={`sep-${i}`} className="md-insert-menu-sep" />
              ) : item.type === 'lookup' ? (
                <div key={item.name} className="md-insert-menu-item" onClick={() => { setShowInsertMenu(false); setMcpLookup(item.name); }}>{item.name}</div>
              ) : (
                <div key={item.name} className="md-insert-menu-item" onClick={() => { setShowInsertMenu(false); if (MD_UNIVERSE_TOOLS.has(item.name)) { setUniversePicker(item.name); } else { insertBlock(MD_MCP_DIRECT[item.name]()); } }}>{item.name}</div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="md-codemirror-wrap">
        <CodeMirror
          value={value}
          height="100%"
          theme={vscodeDark}
          extensions={extensions}
          placeholder={placeholder}
          onChange={onChange}
          onCreateEditor={(view) => { viewRef.current = view }}
          onUpdate={(vu) => {
            if (vu.selectionSet) {
              const { from, to } = vu.state.selection.main
              selectionRef.current = { from, to }
            }
          }}
          basicSetup={{
            lineNumbers: false,
            foldGutter: false,
            highlightActiveLine: true,
            highlightActiveLineGutter: false,
            indentOnInput: true,
            tabSize: 2,
          }}
          className="md-codemirror"
        />
      </div>
      {mcpLookup && <MdMcpLookup tool={mcpLookup} onInsert={(text) => { insertBlock(text); setMcpLookup(null) }} onClose={() => setMcpLookup(null)} />}
      {universePicker && <MdUniversePicker tool={universePicker} onConfirm={(uid) => insertBlock(MD_MCP_DIRECT[universePicker](uid))} onClose={() => setUniversePicker(null)} />}
    </div>
  )
}

// ── Image gallery for markdown editor ─────────────────────

function MarkdownImageGallery({ markdownId }) {
  const [images, setImages] = useState([])
  const [uploading, setUploading] = useState(false)
  const [lightbox, setLightbox] = useState(null)
  const fileRef = useRef(null)

  const fetchImages = () => {
    if (!markdownId) return
    fetch(`/api/markdowns/${markdownId}/images`)
      .then(r => r.json())
      .then(setImages)
      .catch(() => {})
  }

  useEffect(() => { fetchImages() }, [markdownId])

  const handleUpload = async (e) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    setUploading(true)
    try {
      for (const file of files) {
        const form = new FormData()
        form.append('file', file)
        await fetch(`/api/markdowns/${markdownId}/images`, { method: 'POST', body: form })
      }
      fetchImages()
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const removeImage = async (imgId) => {
    if (!confirm('Remove this image?')) return
    await fetch(`/api/markdown-images/${imgId}`, { method: 'DELETE' })
    fetchImages()
  }

  if (!markdownId) return null

  return (
    <div className="markdown-images-section">
      <div className="markdown-images-header">
        <span className="markdown-images-label">Reference Images</span>
        <button
          className="markdown-images-add-btn"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          title="Add images"
        >
          {uploading ? (
            <svg className="spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2v4m0 12v4m-7.07-3.93l2.83-2.83m8.48-8.48l2.83-2.83M2 12h4m12 0h4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83"/></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          )}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={handleUpload}
        />
      </div>
      {images.length > 0 && (
        <div className="markdown-images-grid">
          {images.map(img => (
            <div key={img.id} className="markdown-image-thumb" onClick={() => setLightbox(img)}>
              <img src={`/api/markdown-images/file/${img.filename}`} alt={img.original_name} />
              <button
                className="markdown-image-remove"
                onClick={(e) => { e.stopPropagation(); removeImage(img.id) }}
                title="Remove image"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
              <div className="markdown-image-name">{img.original_name}</div>
            </div>
          ))}
        </div>
      )}
      {lightbox && (
        <div className="lightbox-overlay" onClick={() => setLightbox(null)}>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-header">
              <span className="lightbox-title">{lightbox.original_name}</span>
              <button className="lightbox-close" onClick={() => setLightbox(null)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
            <img className="lightbox-image" src={`/api/markdown-images/file/${lightbox.filename}`} alt={lightbox.original_name} />
          </div>
        </div>
      )}
    </div>
  )
}

// ── Markdowns panel ───────────────────────────────────────

export function MarkdownEditorView({ markdown, categories, onClose, onSaved, previewMode, viewMode }) {
  const resolvedMode = viewMode || (previewMode ? 'preview' : 'edit')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [categoryId, setCategoryId] = useState(null)
  const [createdId, setCreatedId] = useState(null)
  const titleRef = useRef(null)
  const isNew = !!markdown?._new
  const autosaveTimer = useRef(null)
  const initializedRef = useRef(false)
  const latestFieldsRef = useRef({ title: '', body: '', categoryId: null })
  const doAutosaveRef = useRef(null)
  const lastSavedRef = useRef(null)
  const onSavedRef = useRef(onSaved)
  // Only re-hydrate local state when the *document* changes, not when the parent passes a new object for the same id (e.g. after list refresh or autosave).
  // Include category for new docs so "new in category" from the sidebar updates the picker when reusing the same tab.
  const newDocCategoryKey =
    markdown?.category_id === undefined ? 'u' : markdown?.category_id === null ? 'n' : String(markdown.category_id)
  const markdownSyncKey = isNew ? `new:${markdown?._key ?? 'default'}:${newDocCategoryKey}` : markdown?.id

  // Parents typically pass a fresh `onSaved` on every render; keeping it in a ref stops autosave
  // from being rescheduled by renders that the save itself triggered.
  useEffect(() => { onSavedRef.current = onSaved })

  const htmlToMarkdownText = (html) => {
    if (!html) return ''
    let text = html
    text = text.replace(/<br\s*\/?>/gi, '\n')
    text = text.replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    text = text.replace(/<\/div>\s*<div[^>]*>/gi, '\n')
    const tmp = document.createElement('div')
    tmp.innerHTML = text
    return tmp.textContent || tmp.innerText || ''
  }

  useEffect(() => {
    if (markdown == null) return
    setCreatedId(null)
    initializedRef.current = false
    if (isNew) {
      const cat = markdown?.category_id === undefined ? null : markdown.category_id
      setTitle('')
      setBody('')
      setCategoryId(cat)
      lastSavedRef.current = { title: '', body: '', categoryId: cat }
    } else {
      const nextBody = htmlToMarkdownText(markdown.body)
      setTitle(markdown.title || '')
      setBody(nextBody)
      setCategoryId(markdown.category_id)
      lastSavedRef.current = { title: markdown.title || '', body: nextBody, categoryId: markdown.category_id }
    }
    if (isNew) setTimeout(() => titleRef.current?.focus(), 50)
    setTimeout(() => { initializedRef.current = true }, 0)
    return () => { if (autosaveTimer.current) clearTimeout(autosaveTimer.current) }
    // Intentionally depend on document identity only — `markdown` reference often changes without a real navigation.
  }, [markdownSyncKey])

  const doAutosave = useCallback(async (t, b, catId, opts = {}) => {
    const { silent } = opts
    if (!t.trim() && !b.trim()) return
    const lastSaved = lastSavedRef.current
    if (lastSaved && lastSaved.title === t && lastSaved.body === b && lastSaved.categoryId === catId) return
    lastSavedRef.current = { title: t, body: b, categoryId: catId }
    const payload = { title: t, body: b, category_id: catId }
    const effectiveId = createdId || (!isNew ? markdown.id : null)
    try {
      if (effectiveId) {
        await fetch(`/api/markdowns/${effectiveId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        onSavedRef.current?.(null, false)
      } else {
        const res = await fetch(`/api/markdowns?universe_id=${markdown.universeId || 1}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const created = await res.json()
        if (!silent) setCreatedId(created.id)
        onSavedRef.current?.(created, false)
      }
    } catch {
      lastSavedRef.current = lastSaved
    }
  }, [markdown?.id, markdown?.universeId, isNew, createdId])

  useEffect(() => {
    if (!initializedRef.current) return
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current)
    autosaveTimer.current = setTimeout(() => doAutosave(title, body, categoryId), 800)
    return () => { if (autosaveTimer.current) clearTimeout(autosaveTimer.current) }
  }, [title, body, categoryId, doAutosave])

  latestFieldsRef.current = { title, body, categoryId }
  doAutosaveRef.current = doAutosave

  useEffect(() => {
    return () => {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current)
      if (!initializedRef.current) return
      const { title: t, body: b, categoryId: c } = latestFieldsRef.current
      if (!t.trim() && !b.trim()) return
      const save = doAutosaveRef.current
      if (save) void save(t, b, c, { silent: true })
    }
  }, [])

  const currentId = createdId || (isNew ? null : markdown.id)

  return (
    <div className="markdown-inline-editor">
      <div className="markdown-inline-body">
        <input ref={titleRef} className="markdown-title-input" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <CategoryPicker categories={categories} value={categoryId} onChange={setCategoryId} />
        {resolvedMode === 'preview' ? (
          <div className="markdown-preview markdown-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" /> }}>{body}</ReactMarkdown>
          </div>
        ) : (
          <MarkdownEditor
            key={isNew ? 'new' : markdown.id}
            value={body}
            onChange={setBody}
            placeholder="Write your markdown..."
          />
        )}
        {currentId && <MarkdownImageGallery markdownId={currentId} />}
      </div>
    </div>
  )
}

function MarkdownsPanel({ categories, universeId, universes, onEditMarkdown, refreshKey, onLoaded }) {
  const [markdowns, setMarkdowns] = useState([])
  const [loading, setLoading] = useState(true)

  const fetchMarkdowns = useCallback(() => {
    const params = new URLSearchParams()
    if (universeId) params.set('universe_id', universeId)
    setLoading(true)
    fetch(`/api/markdowns?${params}`)
      .then(res => res.json())
      .then(data => setMarkdowns(data))
      .catch(() => setMarkdowns([]))
      .finally(() => {
        setLoading(false)
        onLoaded?.()
      })
  }, [onLoaded, universeId])

  useEffect(() => { fetchMarkdowns() }, [fetchMarkdowns, refreshKey])

  /** `presetCategoryId`: omit = no preset; `null` = Uncategorized */
  const startNew = (presetCategoryId) => {
    const payload = { _new: true, universeId }
    if (presetCategoryId !== undefined) payload.category_id = presetCategoryId
    onEditMarkdown?.(payload)
  }

  const remove = useCallback(async (markdownId) => {
    if (!confirm('Are you sure you want to delete this markdown?')) return
    await fetch(`/api/markdowns/${markdownId}`, { method: 'DELETE' })
    fetchMarkdowns()
  }, [fetchMarkdowns])


  const moveToUniverse = useCallback(async (markdown, targetUniverseId, categoryId) => {
    const res = await fetch(`/api/markdowns/${markdown.id}/move-universe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ universe_id: targetUniverseId, category_id: categoryId }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      const d = err.detail
      alert(typeof d === 'string' ? d : (d != null ? JSON.stringify(d) : 'Move failed'))
      return
    }
    fetchMarkdowns()
  }, [fetchMarkdowns])

  const getCategoryId = useCallback((item) => item.category_id ?? null, [])
  const getItemId = useCallback((item) => item.id, [])
  const getItemTitle = useCallback((item) => item.title || '', [])

  const renderCategoryActions = useCallback((category) => {
    if (category.isUncategorized) {
      return (
        <button
          type="button"
          className="city-district-open-all"
          title="New markdown in Uncategorized"
          onClick={(e) => { e.stopPropagation(); startNew(null) }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          + New
        </button>
      )
    }
    return (
      <button
        type="button"
        className="city-district-open-all"
        title="New markdown in this category"
        onClick={(e) => { e.stopPropagation(); startNew(Number(category.key)) }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        + New
      </button>
    )
  }, [universeId])

  const renderItem = useCallback(({ node, color, highlighted, dimmed }) => {
    const markdown = node.item
    return (
      <CanvasItemRow
        key={node.id}
        node={node}
        color={color}
        highlighted={highlighted}
        dimmed={dimmed}
        title={markdown.title || 'Untitled'}
        onOpen={() => onEditMarkdown?.(markdown)}
        actions={(
          <>
            <MoveToUniverseButton
              universes={universes}
              currentUniverseId={universeId}
              itemLabel={markdown.title || 'Untitled'}
              onMove={(uid, catId) => moveToUniverse(markdown, uid, catId)}
            />
            <ActionIconButton title="Delete markdown" onClick={() => remove(markdown.id)}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
              </svg>
            </ActionIconButton>
          </>
        )}
      />
    )
  }, [moveToUniverse, onEditMarkdown, remove, universeId, universes])

  return (
    <ContentCanvasShell
      contentType="markdowns"
      universeId={universeId}
      categories={categories}
      items={markdowns}
      loading={loading}
      getCategoryId={getCategoryId}
      getItemId={getItemId}
      getItemTitle={getItemTitle}
      renderItem={renderItem}
      renderCategoryActions={renderCategoryActions}
      emptyTitle="No markdowns yet"
      emptyBody="Click + to create one."
      toolbar={(
        <button type="button" className="browse-add-button" onClick={() => startNew()} title="New markdown">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
          Add markdown
        </button>
      )}
    />
  )
}

export default MarkdownsPanel
