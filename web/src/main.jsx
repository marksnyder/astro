import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import MobileApp from './MobileApp.jsx'
import BackendGate from './BackendGate.jsx'
import './index.css'

const _originalFetch = window.fetch
window.fetch = function (url, opts = {}) {
  const key = localStorage.getItem('astro_api_key')
  if (key && typeof url === 'string' && (url.startsWith('/api/') || url.startsWith('/mcp'))) {
    opts = { ...opts, headers: { ...(opts.headers || {}), 'x-api-key': key } }
  }
  const pending = _originalFetch.call(this, url, opts)
  if (/^\/api\/(markdowns|links|scripts|diagrams|tables|documents|categories)(?:[/?]|$)/.test(url) &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(opts.method?.toUpperCase())) {
    pending.then(response => {
      if (response.ok) window.dispatchEvent(new Event('astro:content-change'))
    }, () => {})
  }
  return pending
}

const path = window.location.pathname
if (path.startsWith('/browse')) {
  const params = new URLSearchParams(window.location.search)
  params.set('view', 'links')
  const query = params.toString()
  window.location.replace(`/${query ? `?${query}` : ''}${window.location.hash}`)
} else {
  const isMobile = path.startsWith('/mobile')

  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <BackendGate>
        {isMobile ? <MobileApp /> : <App />}
      </BackendGate>
    </StrictMode>,
  )
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
