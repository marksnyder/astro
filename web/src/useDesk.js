import { useCallback, useEffect, useRef, useState, useLayoutEffect } from 'react'
import { editors, itemKey, loadWorkspace, openTab, restore, snapshot } from './workspace'

export default function useDesk(uid, home, setQuickView, initialView) {
  const [saved] = useState(() => loadWorkspace(uid))
  const [tabs, setTabs] = useState([home, { id:'canvas', type:'canvas', title:'Canvas', closable:false }])
  const [activeTabId, setActiveTabId] = useState(initialView ?? home.id)
  const [items, setItems] = useState([])
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [favorites, setFavorites] = useState(Array.isArray(saved.favorites) ? saved.favorites : [])
  const [recent, setRecent] = useState(Array.isArray(saved.recent) ? saved.recent : [])
  const [categoryId, onCategory] = useState(saved.categoryId ?? null)
  const [createType, onCreate] = useState(null)
  const [markdownViewMode, setMarkdownViewMode] = useState(saved.mode === 'preview' ? 'preview' : 'edit')
  const [revision, refresh] = useState(0)
  const onRefresh = useCallback(() => refresh(n => n + 1), [])
  const first = useRef(true)
  const container = useRef(null)
  const scroll = useRef(saved.scroll || {})
  const activeTab = tabs.find(t => t.id === activeTabId)
  const active = items.find(i => i.type === activeTab?.type && i.id === (activeTab.data?.id ?? activeTab.itemId)) ?? null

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
        if (first.current) {
          first.current = false
          const restored = restore(saved, list, initialView)
          setTabs(prev => [...prev, ...restored.tabs.filter(t => !prev.some(x => x.id === t.id))])
          setActiveTabId(old => old === (initialView ?? home.id) ? restored.active : old)
          setReady(true)
        }
      }).catch(() => { if (!controller.signal.aborted) setError('Could not load Explorer.') })
    return () => controller.abort()
  }, [uid, revision, saved, home, initialView])

  useEffect(() => {
    if (!ready) return
    const persist = () => {
      try {
        localStorage.setItem(`astro:desk:${uid}`, JSON.stringify({
          ...snapshot(tabs, activeTabId), favorites, recent, categoryId, mode: markdownViewMode, scroll: scroll.current,
        }))
      } catch { /* storage may be disabled */ }
    }
    persist()
    window.addEventListener('pagehide', persist)
    return () => { window.removeEventListener('pagehide', persist); persist() }
  }, [uid, ready, tabs, activeTabId, favorites, recent, categoryId, markdownViewMode])

  const remember = useCallback(key => {
    setRecent(prev => [key, ...prev.filter(k => k !== key)].slice(0, 24))
  }, [])
  const currentKey = active && itemKey(active)
  useEffect(() => {
    if (currentKey) remember(currentKey)
  }, [currentKey, remember])

  const scrollers = '.markdown-preview, .cm-scroller, .markdown-inline-body, .dashboard-column, textarea, .table-scroll, .table-grid-wrap'
  const scrollKey = currentKey || activeTabId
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
  }, [scrollKey, activeTab?.data?.id, markdownViewMode, ready])
  function recordScroll({target}) {
    if (!target.offsetHeight) return
    const name = scrollers.split(', ').find(s => target.matches(s))
    if (name) (scroll.current[scrollKey] ??= {})[name] = target.scrollTop
  }

  // Hydrate only the visible editor; a late response cannot change selection.
  useEffect(() => {
    if (!activeTab?.itemId || activeTab.data) return
    const controller = new AbortController()
    const {type, itemId, id} = activeTab
    fetch(`/api/${type}s/${itemId}`, {signal:controller.signal})
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(data => {
        if (controller.signal.aborted) return
        if (data.universe_id != null && data.universe_id !== uid) throw Error()
        setTabs(prev => prev.map(t => t.id === id ? {...t, data, title:data.title || t.title} : t))
      }).catch(() => { if (!controller.signal.aborted) setError('Could not open this item.') })
    return () => controller.abort()
  }, [activeTab, revision, uid])

  function onOpen(item, preview = false) {
    if (!item) return
    if (item.type === 'link') {
      if (/^https?:\/\//i.test(item.url)) window.open(item.url, '_blank', 'noopener,noreferrer')
      else { setError('Only HTTP and HTTPS links can be opened.'); return }
      remember(itemKey(item))
    } else if (item.type === 'document') {
      remember(itemKey(item))
      fetch(`/api/documents?universe_id=${uid}`).then(r => r.json()).then(docs => {
        const doc = docs.find(d => d.path === (item.path || item.id))
        if (!doc) throw Error()
        setQuickView({...doc, type:'doc'})
      }).catch(() => setError('Could not open document.'))
    } else if (editors.includes(item.type)) {
      const id = tabs.find(t => t.type === item.type && t.data?.id === item.id)?.id ?? `${item.type}-${item.id}`
      const tab = {id, type:item.type, itemId:item.id, title:item.title || 'Untitled', closable:true}
      setTabs(prev => openTab(prev, tab, preview === true))
      setActiveTabId(id)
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
    setRecent(prev => prev.filter(k => k !== key))
    delete scroll.current[key]
    setTabs(prev => {
      const removed = prev.filter(t => t.type === item.type && (t.data?.id ?? t.itemId) === item.id)
      if (!removed.length) return prev
      setActiveTabId(id => removed.some(t => t.id === id) ? home.id : id)
      return prev.filter(t => !removed.includes(t))
    })
    onRefresh()
  }
  function keep(id) {
    if (tabs.some(t => t.id === id && t.preview)) setTabs(prev => prev.map(t => t.id === id ? {...t, preview:false} : t))
  }
  return {tabs, setTabs, activeTabId, setActiveTabId, activeTab, markdownViewMode, setMarkdownViewMode,
    error, setError, keep, forget, container, recordScroll,
    explorer:{universeId:uid, items, active, onOpen, onFavorite, favorites, recent, categoryId, onCategory, createType, onCreate, onRefresh}}
}
