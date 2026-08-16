const DEFAULT_SERVER = 'http://localhost:8000'
const $server = document.getElementById('server')
const $apiKey = document.getElementById('apiKey')
const $syncBookmarks = document.getElementById('syncBookmarks')
const $syncStatus = document.getElementById('syncStatus')
const $syncNow = document.getElementById('syncNow')
const $saved = document.getElementById('saved')

function flashSaved() {
  $saved.classList.add('show')
  setTimeout(() => $saved.classList.remove('show'), 1200)
}

function setStatus(text, isError = false) {
  $syncStatus.textContent = text
  $syncStatus.classList.toggle('error', Boolean(isError))
}

function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      void chrome.runtime.lastError
      resolve(response || null)
    })
  })
}

async function syncNow({ manual = false } = {}) {
  $syncNow.disabled = true
  setStatus('Syncing…')
  try {
    const response = await sendMessage({ type: 'refresh-pinned' })
    if (!response) {
      setStatus('Could not reach the extension background worker', true)
      return
    }
    if (response.disabled) {
      setStatus(manual ? 'Turn on mirroring above to sync bookmarks.' : '', manual)
      return
    }
    if (!response.ok) {
      setStatus(response.error || 'Sync failed', true)
      return
    }
    const count = response.count || 0
    const folderCount = response.folderCount || response.universeCount || 0
    const at = new Date().toLocaleTimeString()
    const summary = `Synced ${count} link${count === 1 ? '' : 's'} across `
      + `${folderCount} universe${folderCount === 1 ? '' : 's'} at ${at}.`
    setStatus(response.warning ? `${summary} ${response.warning}.` : summary, Boolean(response.warning))
  } finally {
    $syncNow.disabled = false
  }
}

$syncNow.addEventListener('click', () => {
  void syncNow({ manual: true })
})

async function init() {
  const stored = await chrome.storage.local.get(['astroServer', 'astroApiKey', 'syncBookmarks'])
  $server.value = stored.astroServer || DEFAULT_SERVER
  $apiKey.value = stored.astroApiKey || ''

  const granted = await chrome.permissions.contains({ permissions: ['bookmarks'] })
  const enabled = stored.syncBookmarks === true && granted
  $syncBookmarks.checked = enabled

  if (stored.syncBookmarks === true && !granted) {
    await chrome.storage.local.set({ syncBookmarks: false })
    setStatus('Bookmarks permission was revoked, so syncing is off.', true)
  } else if (enabled) {
    void syncNow()
  }
}

void init()

let debounce
function scheduleSave(mutator) {
  clearTimeout(debounce)
  debounce = setTimeout(async () => {
    await mutator()
    flashSaved()
    if ($syncBookmarks.checked) void syncNow()
  }, 400)
}

$server.addEventListener('input', () => {
  scheduleSave(async () => {
    const value = $server.value.trim() || DEFAULT_SERVER
    await chrome.storage.local.set({ astroServer: value.replace(/\/+$/, '') })
  })
})

$apiKey.addEventListener('input', () => {
  scheduleSave(async () => {
    await chrome.storage.local.set({ astroApiKey: $apiKey.value.trim() })
  })
})

// Requesting an optional permission needs the user gesture, so this must run
// before any await in the handler.
$syncBookmarks.addEventListener('change', () => {
  if (!$syncBookmarks.checked) {
    void (async () => {
      await chrome.storage.local.set({ syncBookmarks: false })
      await sendMessage({ type: 'disable-pinned-bookmarks' })
      setStatus('Removed synced universe folders from the bookmarks bar.')
      flashSaved()
    })()
    return
  }

  chrome.permissions.request({ permissions: ['bookmarks'] }, (granted) => {
    void (async () => {
      if (!granted) {
        $syncBookmarks.checked = false
        setStatus('Bookmarks permission is required to sync.', true)
        return
      }
      await chrome.storage.local.set({ syncBookmarks: true })
      flashSaved()
      await syncNow()
    })()
  })
})
