export function openTab(tabs, tab, preview = false) {
  const existing = tabs.find(t => t.id === tab.id || (tab.data?.id && t.type === tab.type && t.data?.id === tab.data.id))
  if (existing) {
    return tabs.map(t => t === existing ? {
      ...t, data: t.data ?? tab.data, preview: Boolean(t.preview && preview),
    } : t)
  }
  return [...tabs.filter(t => !preview || !t.preview), { ...tab, preview }]
}

export const itemKey = item => `${item.type}:${item.id}`
export const editors = ['markdown', 'script', 'table', 'diagram']

export function snapshot(tabs, id) {
  const result = { tabs: [], active: id === 'canvas' ? 'canvas' : 'dashboard' }
  for (const t of tabs) {
    const itemId = t.data?.id ?? t.itemId
    if (!itemId || !editors.includes(t.type)) continue
    const key = `${t.type}:${itemId}`
    result.tabs.push(key)
    if (t.id === id) result.active = key
  }
  return result
}

export function restore(state, items, view) {
  const index = new Map(items.map(i => [itemKey(i), i]))
  const tabs = []
  let active = state.active === 'canvas' ? 'canvas' : 'dashboard'
  for (const key of new Set(Array.isArray(state.tabs) ? state.tabs : [])) {
    const item = index.get(key)
    if (!item || !editors.includes(item.type)) continue
    const id = `${item.type}-${item.id}`
    tabs.push({ id, type: item.type, itemId: item.id, title: item.title, closable: true })
    if (key === state.active) active = id
  }
  return { tabs, active: view === 'dashboard' || view === 'canvas' ? view : active }
}

export function loadWorkspace(uid) {
  try { return JSON.parse(localStorage.getItem(`astro:desk:${uid}`)) || {} }
  catch { return {} }
}
