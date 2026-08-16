const DEFAULT_SERVER = 'http://localhost:8000'
const PINNED_ALARM = 'astro-refresh-pinned'
const PINNED_ALARM_MINUTES = 1
const LEGACY_ROOT_FOLDER_TITLES = ['Astro Sync', 'Astro Pinned']
const BOOKMARK_FOLDER_ID_KEY = 'astroBookmarkFolderId'
const UNIVERSE_FOLDER_IDS_KEY = 'astroUniverseFolderIds'
const MAX_BOOKMARK_TITLE = 120

async function getSettings() {
  const stored = await chrome.storage.local.get([
    'astroServer',
    'astroApiKey',
    'syncBookmarks',
  ])
  return {
    server: (stored.astroServer || DEFAULT_SERVER).replace(/\/+$/, ''),
    apiKey: (stored.astroApiKey || '').trim(),
    syncBookmarks: stored.syncBookmarks === true,
  }
}

async function getAppUrl() {
  const { server } = await getSettings()
  return new URL(`${server}/`)
}

function apiHeaders(apiKey) {
  const headers = { Accept: 'application/json' }
  if (apiKey) headers['x-api-key'] = apiKey
  return headers
}

function matchesAstroApp(tabUrl, appUrl) {
  try {
    const candidate = new URL(tabUrl)
    return candidate.origin === appUrl.origin
  } catch {
    return false
  }
}

function canOfferTab(tab, appUrl) {
  try {
    const candidate = new URL(tab?.url || '')
    return ['http:', 'https:'].includes(candidate.protocol)
      && candidate.origin !== appUrl.origin
  } catch {
    return false
  }
}

function chooseAstroTab(tabs, sourceWindowId) {
  return tabs.find((tab) => tab.windowId === sourceWindowId && tab.active)
    || tabs.find((tab) => tab.windowId === sourceWindowId)
    || tabs.find((tab) => tab.active)
    || tabs[0]
}

async function openOrFocusAstro(sourceTab, offerCurrentTab) {
  const appUrl = await getAppUrl()
  const tabs = await chrome.tabs.query({})
  const appTabs = tabs.filter((tab) => matchesAstroApp(tab.url, appUrl))
  const target = chooseAstroTab(appTabs, sourceTab?.windowId)
  const offeredLink = offerCurrentTab && canOfferTab(sourceTab, appUrl)
    ? { url: sourceTab.url, title: sourceTab.title || sourceTab.url }
    : null

  appUrl.searchParams.set('view', 'links')
  if (offeredLink) {
    appUrl.searchParams.set('offer', '1')
    appUrl.searchParams.set('url', offeredLink.url)
    appUrl.searchParams.set('title', offeredLink.title)
  }

  if (target) {
    await chrome.tabs.update(target.id, { active: true })
    await chrome.windows.update(target.windowId, { focused: true })

    const targetUrl = new URL(target.url)
    const targetPath = targetUrl.pathname.replace(/\/+$/, '') || '/'
    if (targetPath === '/' || targetPath === '/mobile') {
      try {
        await chrome.tabs.sendMessage(target.id, {
          type: 'open-links',
          link: offeredLink,
        })
        return
      } catch {
        // Reload below when the content script is unavailable.
      }
    }

    await chrome.tabs.update(target.id, { url: appUrl.toString() })
    return
  }

  await chrome.tabs.create({
    url: appUrl.toString(),
    windowId: sourceTab?.windowId,
    active: true,
  })
}

async function fetchPinnedFromServer() {
  const { server, apiKey } = await getSettings()
  const headers = apiHeaders(apiKey)
  const universesRes = await fetch(`${server}/api/universes`, { headers })
  if (!universesRes.ok) {
    const text = await universesRes.text().catch(() => '')
    throw new Error(text || `Universes request failed (${universesRes.status})`)
  }

  const universes = await universesRes.json()
  if (!Array.isArray(universes)) throw new Error('Universes response was not a list')

  // A single failing universe must not discard the whole payload, or one bad
  // response would leave every universe stale.
  return Promise.all(universes.map(async (universe) => {
    try {
      const params = new URLSearchParams({ universe_id: String(universe.id) })
      const res = await fetch(`${server}/api/synced?${params}`, { headers })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(text || `request failed (${res.status})`)
      }
      return { id: universe.id, name: universe.name, synced: await res.json(), error: null }
    } catch (error) {
      return {
        id: universe.id,
        name: universe.name,
        synced: null,
        error: error?.message || 'synced links request failed',
      }
    }
  }))
}

async function refreshPinnedCache() {
  const existing = await chrome.storage.local.get('pinnedCache')
  const prev = existing.pinnedCache || {}
  try {
    const fetched = await fetchPinnedFromServer()
    const prevById = new Map((prev.universes || []).map((u) => [String(u.id), u]))
    // Universes we could not load keep their previous links so the sync leaves
    // their folders as they are instead of emptying them.
    const universes = fetched.map((u) => ({
      id: u.id,
      name: u.name,
      synced: u.synced || prevById.get(String(u.id))?.synced || null,
    }))
    const failed = fetched.filter((u) => u.error)
    const payload = {
      universes,
      fetchedAt: Date.now(),
      error: null,
      partialError: failed.length
        ? `Could not load ${failed.map((u) => u.name).join(', ')}`
        : null,
    }
    await chrome.storage.local.set({ pinnedCache: payload })
    return payload
  } catch (error) {
    const payload = {
      universes: prev.universes || null,
      fetchedAt: prev.fetchedAt || null,
      error: error?.message || 'Failed to load synced links',
      partialError: null,
    }
    await chrome.storage.local.set({ pinnedCache: payload })
    return payload
  }
}

function bookmarkTitle(value, fallback) {
  const text = String(value ?? '').trim() || fallback
  return text.length > MAX_BOOKMARK_TITLE ? `${text.slice(0, MAX_BOOKMARK_TITLE - 1)}…` : text
}

/** Flatten a universe's synced-links payload into bookmark entries. */
function syncedBookmarks(synced) {
  if (!synced || typeof synced !== 'object') return []
  const entries = []
  for (const l of synced.links || []) {
    const url = (l.url || '').trim()
    if (!url) continue
    entries.push({ title: bookmarkTitle(l.title || url, 'Link'), url })
  }
  return entries
}

async function hasBookmarksPermission() {
  try {
    return await chrome.permissions.contains({ permissions: ['bookmarks'] })
  } catch {
    return false
  }
}

async function findBookmarksBarId() {
  const [root] = await chrome.bookmarks.getTree()
  const children = root?.children || []
  const bar = children.find((node) => node.folderType === 'bookmarks-bar')
    || children.find((node) => node.id === '1')
    || children[0]
  return bar?.id || '1'
}

async function removeLegacyRootFolders(barId) {
  const children = await chrome.bookmarks.getChildren(barId)
  for (const child of children) {
    if (child.url) continue
    if (!LEGACY_ROOT_FOLDER_TITLES.includes(child.title)) continue
    try {
      await chrome.bookmarks.removeTree(child.id)
    } catch {
      // Already gone.
    }
  }
  await chrome.storage.local.remove(BOOKMARK_FOLDER_ID_KEY)
}

async function removeTrackedUniverseFolders() {
  const barId = await findBookmarksBarId()
  const knownFolders = await getKnownUniverseFolders()
  for (const { id } of Object.values(knownFolders)) {
    try {
      const [node] = await chrome.bookmarks.get(String(id))
      if (node && !node.url) await chrome.bookmarks.removeTree(node.id)
    } catch {
      // Already gone.
    }
  }
  await removeLegacyRootFolders(barId)
  await chrome.storage.local.remove([BOOKMARK_FOLDER_ID_KEY, UNIVERSE_FOLDER_IDS_KEY])
}

/**
 * Reconcile URL bookmarks in a universe folder in place so untouched entries
 * keep their ids and Chrome does not churn bookmark sync or favicon downloads.
 */
async function reconcileBookmarkItems(folderId, desired) {
  let existing = await chrome.bookmarks.getChildren(folderId)
  const strays = existing.filter((node) => !node.url)
  for (const stray of strays) {
    await chrome.bookmarks.removeTree(stray.id)
  }
  if (strays.length) existing = await chrome.bookmarks.getChildren(folderId)

  for (let i = 0; i < desired.length; i += 1) {
    const want = desired[i]
    const have = existing[i]
    if (!have) {
      await chrome.bookmarks.create({ parentId: folderId, index: i, ...want })
      continue
    }
    if (have.url !== want.url || have.title !== want.title) {
      await chrome.bookmarks.update(have.id, want)
    }
  }
  for (let i = existing.length - 1; i >= desired.length; i -= 1) {
    await chrome.bookmarks.remove(existing[i].id)
  }
}

/**
 * Tracked folders are stored as { universeId: { id, title } }. Older versions
 * stored a bare id string, so those are upgraded on read.
 */
async function getKnownUniverseFolders() {
  const stored = await chrome.storage.local.get(UNIVERSE_FOLDER_IDS_KEY)
  const raw = stored[UNIVERSE_FOLDER_IDS_KEY]
  const known = {}
  if (!raw || typeof raw !== 'object') return known
  for (const [universeId, value] of Object.entries(raw)) {
    if (typeof value === 'string' || typeof value === 'number') {
      known[universeId] = { id: String(value), title: null }
    } else if (value && typeof value === 'object' && value.id != null) {
      known[universeId] = {
        id: String(value.id),
        title: typeof value.title === 'string' ? value.title : null,
      }
    }
  }
  return known
}

async function folderOnBar(id, barId) {
  if (!id) return null
  try {
    const [node] = await chrome.bookmarks.get(String(id))
    return node && !node.url && node.parentId === barId ? node : null
  } catch {
    return null
  }
}

/**
 * Pick the bar folder for one universe.
 *
 * Bookmark ids are not dependable long term — Chrome reassigns them when
 * bookmarks are restored or merged by profile sync — so a tracked id is only
 * trusted while the folder still carries the title we wrote. Each folder is
 * also claimed by at most one universe per run; without that, two universes
 * whose stored ids point at the same folder would both write into it and only
 * the last one would end up on the bar.
 */
async function resolveUniverseFolder({ universeId, title, known, barId, claimed }) {
  const tracked = known[universeId]
  if (tracked && !claimed.has(tracked.id)) {
    const node = await folderOnBar(tracked.id, barId)
    const expected = tracked.title == null ? title : tracked.title
    if (node && (node.title === expected || node.title === title)) return node
  }

  // Adopt a folder we lost track of (after a reinstall, say) rather than
  // creating a second folder with the same name. Folders another universe
  // tracks are off limits.
  const trackedIds = new Set(Object.values(known).map((entry) => entry.id))
  const siblings = await chrome.bookmarks.getChildren(barId)
  const adopted = siblings.find((node) => !node.url
    && node.title === title
    && !claimed.has(node.id)
    && !trackedIds.has(node.id))
  if (adopted) return adopted

  return chrome.bookmarks.create({ parentId: barId, title })
}

/**
 * Reconcile one top-level bookmarks-bar folder per universe. Only folders we
 * previously created (tracked by universe id) are moved/renamed/removed — never
 * other favorites-bar content.
 */
async function syncPinnedBookmarks() {
  const { syncBookmarks } = await getSettings()
  if (!syncBookmarks) return { ok: true, disabled: true }
  if (!(await hasBookmarksPermission())) {
    return { ok: false, error: 'Bookmarks permission has not been granted' }
  }

  const cached = await chrome.storage.local.get('pinnedCache')
  const cache = cached.pinnedCache || {}
  if (!Array.isArray(cache.universes)) {
    return { ok: false, error: cache.error || 'No synced links loaded yet' }
  }

  const barId = await findBookmarksBarId()
  // Drop the old Astro Sync / Astro Pinned wrappers so universes sit on the bar.
  await removeLegacyRootFolders(barId)

  const known = await getKnownUniverseFolders()
  const nextFolders = {}
  const claimed = new Set()
  let count = 0
  let skipped = 0

  for (const universe of cache.universes) {
    const universeId = String(universe.id)
    const title = bookmarkTitle(universe.name, `Universe ${universeId}`)
    const folder = await resolveUniverseFolder({ universeId, title, known, barId, claimed })
    claimed.add(folder.id)
    if (folder.title !== title) await chrome.bookmarks.update(folder.id, { title })
    nextFolders[universeId] = { id: folder.id, title }

    // A universe whose links could not be loaded keeps whatever is already in
    // its folder; reconciling against nothing would wipe it.
    if (!universe.synced) {
      skipped += 1
      continue
    }
    const desired = syncedBookmarks(universe.synced)
    await reconcileBookmarkItems(folder.id, desired)
    count += desired.length
  }

  // Remove folders for universes that no longer exist, but only when the folder
  // still has the title we gave it — a reassigned id could otherwise point at
  // one of the user's own folders.
  for (const [universeId, entry] of Object.entries(known)) {
    if (nextFolders[universeId] || claimed.has(entry.id) || entry.title == null) continue
    const node = await folderOnBar(entry.id, barId)
    if (node && node.title === entry.title) await chrome.bookmarks.removeTree(node.id)
  }

  await chrome.storage.local.set({ [UNIVERSE_FOLDER_IDS_KEY]: nextFolders })

  return {
    ok: true,
    count,
    universeCount: cache.universes.length,
    folderCount: Object.keys(nextFolders).length,
    skipped,
  }
}

/**
 * Serialize syncs: two overlapping runs would both see an empty folder and
 * each create the full set of bookmarks.
 */
let syncQueue = Promise.resolve({ ok: true })
function queueSync() {
  syncQueue = syncQueue.then(
    () => syncPinnedBookmarks().catch((error) => {
      console.error('Could not sync pinned bookmarks', error)
      return { ok: false, error: error?.message || String(error) }
    }),
  )
  return syncQueue
}

async function refreshAndSync() {
  const payload = await refreshPinnedCache()
  if (payload.error) return { ok: false, error: payload.error }
  const result = await queueSync()
  if (result.ok && payload.partialError) return { ...result, warning: payload.partialError }
  return result
}

function ensurePinnedAlarm() {
  chrome.alarms.create(PINNED_ALARM, { periodInMinutes: PINNED_ALARM_MINUTES })
}

chrome.runtime.onInstalled.addListener(() => {
  ensurePinnedAlarm()
  void refreshAndSync()
})

chrome.runtime.onStartup.addListener(() => {
  ensurePinnedAlarm()
  void refreshAndSync()
})

ensurePinnedAlarm()
void refreshAndSync()

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === PINNED_ALARM) void refreshAndSync()
})

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if (changes.astroServer || changes.astroApiKey || changes.syncBookmarks) {
    void refreshAndSync()
  }
})

chrome.action.onClicked.addListener(async (sourceTab) => {
  try {
    await openOrFocusAstro(sourceTab, true)
  } catch (error) {
    console.error('Could not open Astro Links', error)
  }
})

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'open-astro-links') {
    ;(async () => {
      try {
        const sourceTab = message.sourceTabId != null
          ? await chrome.tabs.get(message.sourceTabId)
          : sender.tab || null
        await openOrFocusAstro(sourceTab, Boolean(message.offerCurrentTab))
        sendResponse({ ok: true })
      } catch (error) {
        console.error('Could not open Astro Links', error)
        sendResponse({ ok: false })
      }
    })()
    return true
  }

  if (message?.type === 'open-urls' && Array.isArray(message.urls)) {
    let opened = 0
    for (const url of message.urls) {
      if (typeof url !== 'string' || !url.trim()) continue
      chrome.tabs.create({ url, active: false })
      opened += 1
    }
    sendResponse({ ok: true, opened })
    return true
  }

  if (message?.type === 'refresh-pinned') {
    ;(async () => {
      sendResponse(await refreshAndSync())
    })()
    return true
  }

  if (message?.type === 'disable-pinned-bookmarks') {
    ;(async () => {
      try {
        await removeTrackedUniverseFolders()
        sendResponse({ ok: true })
      } catch (error) {
        console.error('Could not remove synced bookmark folders', error)
        sendResponse({ ok: false, error: error?.message || String(error) })
      }
    })()
    return true
  }

  return undefined
})
