import {useEffect, useRef, useState} from 'react'

async function request(url, command) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    ...(command && {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(command)}),
  })
  if (!response.ok) throw new Error(`Explorer ${command ? 'save' : 'refresh'} failed (${response.status})`)
  const state = await response.json()
  if (!Array.isArray(state?.widgets) || !state.positions) throw new Error('Invalid Explorer response')
  return state
}

function legacyPositions(uid) {
  try {
    const old = JSON.parse(localStorage.getItem(`astro:canvas:positions:${uid}`))
    return Object.fromEntries(Object.entries(old || {}).filter(([key, pos]) =>
      /^(stars|views|changes|uncategorized|\d+)$/.test(key) && Number.isFinite(pos?.x) && Number.isFinite(pos?.y)))
  } catch { return {} }
}

// The parent keys the canvas by universe. Never send a complete local snapshot back on refresh.
export default function useCanvasWidgets(uid) {
  const url = `/api/canvas?universe_id=${uid}`
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const writes = useRef(Promise.resolve())
  const version = useRef(0)
  useEffect(() => {
    let disposed = false, reading = false
    async function refresh() {
      if (reading || document.hidden || busy) return
      reading = true
      const token = version.current
      try {
        let next = await request(url)
        if (disposed || token !== version.current) return
        if (!next.initialized) {
          const positions = legacyPositions(uid)
          if (Object.keys(positions).length) next = await request(url, {action:'import',positions})
        }
        if (!disposed && token === version.current) {
          setState(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next)
          setError(prev => prev.startsWith('Explorer refresh') ? '' : prev)
        }
      } catch {
        if (!disposed && token === version.current) setError('Explorer refresh failed. Retrying…')
      } finally { reading = false }
    }
    refresh()
    const interval = setInterval(refresh, 8000)
    document.addEventListener('visibilitychange', refresh)
    return () => { disposed = true; clearInterval(interval); document.removeEventListener('visibilitychange', refresh) }
  }, [uid, url, busy])

  function save(command) {
    const token = ++version.current
    setBusy(true)
    setError('')
    writes.current = writes.current.then(async () => {
      try {
        const next = await request(url, command)
        setState(next)
        return true
      } catch (e) {
        setError(e.message || 'Explorer save failed')
        return false
      } finally { if (token === version.current) setBusy(false) }
    })
    return writes.current
  }
  return {state, error, busy, save}
}
