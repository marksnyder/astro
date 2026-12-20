// Keep the point under the pointer fixed unless the enlarged edge would be clipped.
function offset(pointer, start, size, scale, low, high) {
  const ideal = pointer - (pointer - start) * scale
  return Math.max(low, Math.min(ideal, high - size * scale)) - start
}

export function enableHoverReading(viewport, zoom, collapseTree) {
  const events = new AbortController()
  const options = {signal: events.signal, capture:true}
  const root = target => target?.closest?.('.city-world > .city-district')
  let exitTimer, timer, candidate, reading, held, x, y

  function clear() {
    clearTimeout(exitTimer)
    if (candidate && !candidate.hasAttribute('data-focus-pin')) collapseTree(candidate)
    clearTimeout(timer)
    candidate = null
    reading?.removeAttribute('data-reading')
    reading = null
  }

  function move(event) {
    if (event.pointerType !== 'mouse' || event.buttons || held) return
    x = event.clientX
    y = event.clientY
    const card = root(event.target)
    if (card === candidate && card) {
      clearTimeout(exitTimer)
      return
    }
    if (candidate && !card) return
    clear()
    if (!card || card.hasAttribute('data-focus-pin')) return
    candidate = card
    timer = setTimeout(() => {
      if (card.hasAttribute('data-focus-pin') || !card.contains(document.elementFromPoint(x, y))) return clear()
      const box = card.getBoundingClientRect()
      const vp = viewport.getBoundingClientRect()
      const scale = Math.min(Math.max(1.15, 1.18 / zoom), vp.width / box.width, vp.height / box.height)
      if (scale <= 1) return
      const dx = offset(x, box.left, box.width, scale, vp.left, vp.right)
      const dy = offset(y, box.top, box.height, scale, vp.top, vp.bottom)
      // Dragging uses the independent CSS translate property in world coordinates.
      card.style.setProperty('--reading-transform', `translate(${dx / zoom}px, ${dy / zoom}px) scale(${scale})`)
      card.setAttribute('data-reading', '')
      reading = card
    }, 220)
  }

  function release(event) {
    if (event.type !== 'pointerup' || (held && (reading?.classList.contains('is-dragging-category') ||
        !reading?.contains(document.elementFromPoint(event.clientX, event.clientY))))) clear()
    held = false
  }
  viewport.addEventListener('pointermove', move, options)
  viewport.addEventListener('pointerout', event => {
    if (held || !candidate || candidate.contains(event.relatedTarget)) return
    clearTimeout(exitTimer)
    exitTimer = setTimeout(() => {
      if (!held && !candidate?.contains(document.elementFromPoint(x, y))) clear()
    }, 160)
    x = event.clientX
    y = event.clientY
  }, options)
  viewport.addEventListener('pointerdown', event => {
    clearTimeout(timer)
    if (event.pointerType !== 'mouse') return clear()
    if (!reading || !reading.hasAttribute('data-reading')) return
    // Freeze even a partially completed transition at the exact grab position.
    reading.style.setProperty('--reading-transform', getComputedStyle(reading).transform)
    held = true
  }, options)
  for (const name of ['pointerup','pointercancel']) window.addEventListener(name, release, options)
  // Capturing blur would also dismiss the card when focus moves between buttons.
  window.addEventListener('blur', release, {signal: events.signal})
  window.addEventListener('resize', clear, options)
  window.addEventListener('keydown', event => { if (event.key === 'Escape') clear() }, options)
  return () => {
    events.abort()
    candidate = null
    clear()
  }
}
