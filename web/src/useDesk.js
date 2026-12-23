import { useCallback, useEffect, useRef, useState, useLayoutEffect } from 'react'
import { editors, itemKey, loadWorkspace } from './workspace'

export default function useDesk(uid, setQuickView, initialView) {
  const [saved] = useState(() => loadWorkspace(uid))
  const [view, setView] = useState(initialView ?? (saved.active === 'canvas' ? 'canvas' : 'dashboard'))
  const [modal, setModal] = useState(null)
  const [items, setItems] = useState([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [favorites, setFavorites] = useState(Array.isArray(saved.favorites) ? saved.favorites : [])
  const [categoryId, onCategory] = useState(saved.categoryId ?? null)
  const [createType, onCreate] = useState(null)
  const [markdownViewMode, setMarkdownViewMode] = useState(saved.mode === 'preview' ? 'preview' : 'edit')
  const [revision, refresh] = useState(0)
  const onRefresh = useCallback(() => refresh(n => n + 1), [])
  const container = useRef(null)
  const scroll = useRef(saved.scroll || {})
  const active = items.find(i => i.type === modal?.type && i.id === (modal.data?.id ?? modal.itemId)) ?? null

  useEffect(() => {
    let timer
    const changed = () => {
      clearTimeout(timer)
      timer = setTimeout(onRefresh, 350)
    }
    window.addEventListener('astro:content-change', changed)
    window.addEventListener('focus', changed)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('astro:content-change', changed)
      window.removeEventListener('focus', changed)
    }
  }, [onRefresh])

  useEffect(() => {
    const controller = new AbortController()
    fetch(`/api/explorer?universe_id=${uid}`, {signal: controller.signal})
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(list => {
        if (controller.signal.aborted) return
        setItems(list)
        setError('')
        setReady(true)
      }).catch(() => { if (!controller.signal.aborted) setError('Could not load Explorer.') })
    return () => controller.abort()
  }, [uid, revision])

  useEffect(() => {
    if (!ready) return
    const persist = () => {
      try {
        localStorage.setItem(`astro:desk:${uid}`, JSON.stringify({
          active:view, favorites, categoryId, mode: markdownViewMode, scroll: scroll.current,
        }))
      } catch { /* storage may be disabled */ }
    }
    persist()
    window.addEventListener('pagehide', persist)
    return () => { window.removeEventListener('pagehide', persist); persist() }
  }, [uid, ready, view, favorites, categoryId, markdownViewMode])

  const currentKey = active && itemKey(active)
  const scrollers = '.markdown-preview, .cm-scroller, .markdown-inline-body, .dashboard-column, textarea, .table-scroll, .table-grid-wrap'
  const scrollKey = currentKey || view
  useLayoutEffect(() => {
    const root = container.current
    const offsets = scroll.current[scrollKey]
    if (!root || !offsets) return
    let frames = 0, frame
    function apply() {
      let pending = false
      for (const [name, top] of Object.entries(offsets)) {
        if (!scrollers.split(', ').includes(name)) continue
        const el = [...root.querySelectorAll(name)].find(e => e.offsetHeight)
        if (el) el.scrollTop = top
        if (!el || el.scrollTop < top) pending = true
      }
      if (pending && ++frames < 45) frame = requestAnimationFrame(apply)
    }
    frame = requestAnimationFrame(apply)
    return () => cancelAnimationFrame(frame)
  }, [scrollKey, modal?.data?.id, markdownViewMode, ready])
  function recordScroll({target}) {
    if (!target.offsetHeight) return
    const name = scrollers.split(', ').find(s => target.matches(s))
    if (name) (scroll.current[scrollKey] ??= {})[name] = target.scrollTop
  }

  // Hydrate only the visible editor; a late response cannot change selection.
  useEffect(() => {
    if (!modal?.itemId || modal.data) return
    const controller = new AbortController()
    const {type, itemId} = modal
    fetch(`/api/${type}s/${itemId}`, {signal:controller.signal})
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(data => {
        if (controller.signal.aborted) return
        if (data.universe_id != null && data.universe_id !== uid) throw Error()
        setModal(prev => prev === modal ? {...prev, data, title:data.title || prev.title} : prev)
      }).catch(() => { if (!controller.signal.aborted) setError('Could not open this item.') })
    return () => controller.abort()
  }, [modal, revision, uid])

  function onOpen(item) {
    if (!item) return
    if (item.type === 'link') {
      if (/^https?:\/\//i.test(item.url)) window.open(item.url, '_blank', 'noopener,noreferrer')
      else { setError('Only HTTP and HTTPS links can be opened.'); return }
    } else if (item.type === 'document') {
      fetch(`/api/documents?universe_id=${uid}`).then(r => r.json()).then(docs => {
        const doc = docs.find(d => d.path === (item.path || item.id))
        if (!doc) throw Error()
        setQuickView({...doc, type:'doc'})
      }).catch(() => setError('Could not open document.'))
    } else if (editors.includes(item.type)) {
      setModal({id:itemKey(item), type:item.type, itemId:item.id, title:item.title || 'Untitled'})
      onCategory(item.category_id ?? null)
    }
  }
  function onFavorite(item) {
    const key = itemKey(item)
    setFavorites(prev => prev.includes(key) ? prev.filter(k => k !== key) : [key, ...prev])
  }
  function forget(item) {
    const key = itemKey(item)
    setItems(prev => prev.filter(i => itemKey(i) !== key))
    setFavorites(prev => prev.filter(k => k !== key))
    delete scroll.current[key]
    setModal(prev => prev?.type === item.type && (prev.data?.id ?? prev.itemId) === item.id ? null : prev)
    onRefresh()
  }
  return {view, setView, modal, setModal, markdownViewMode, setMarkdownViewMode,
    error, setError, forget, container, recordScroll,
    explorer:{universeId:uid, items, active, onOpen, onFavorite, favorites, categoryId, onCategory, createType, onCreate, onRefresh}}
}
