// Keep the point under the pointer fixed unless the enlarged edge would be clipped.
function offset(pointer, start, size, scale, low, high) {
  const ideal = pointer - (pointer - start) * scale
  return Math.max(low, Math.min(ideal, high - size * scale)) - start
}

export function enableHoverReading(viewport, zoom, collapseTree) {
  const events = new AbortController()
  const options = {signal: events.signal, capture:true}
  const root = target => target?.closest?.('.city-world > .city-district')
  let exitTimer, timer, candidate, reading, lock, held, x, y

  // A scrollbar, pinned sibling or HUD control can receive the event even
  // when the pointer is still inside the enlarged card or one of its flyouts.
  function inside(target, px, py) {
    if (!candidate?.isConnected) return false
    if (candidate.contains(target)) return true
    function covers(node) {
      const r = node.getBoundingClientRect()
      return px >= r.left && px < r.right && py >= r.top && py < r.bottom
    }
    if (!covers(viewport)) return false
    // Own the final footprint from the first frame, even over another card.
    if (lock && px >= lock.left && px < lock.right && py >= lock.top && py < lock.bottom) return true
    if (covers(candidate)) return true
    return Array.from(candidate.querySelectorAll('.is-nested.is-expanded')).some(node =>
      covers(node) && getComputedStyle(node).visibility === 'visible')
  }

  function cancelExit() {
    clearTimeout(exitTimer)
    exitTimer = null
  }

  function scheduleExit() {
    if (exitTimer != null) return
    exitTimer = setTimeout(() => {
      exitTimer = null
      const target = document.elementFromPoint(x, y)
      if (held || inside(target, x, y)) return
      clear()
      // A direct handoff must also work when the mouse stops on the next card.
      start(viewport.contains(target) ? root(target) : null)
    }, 160)
  }

  function clear() {
    cancelExit()
    if (candidate && !candidate.hasAttribute('data-focus-pin')) collapseTree(candidate)
    clearTimeout(timer)
    candidate = null
    reading?.removeAttribute('data-reading')
    reading = null
    lock = null
  }

  function move(event) {
    if (event.pointerType !== 'mouse' || event.buttons || held) return
    x = event.clientX
    y = event.clientY
    if (inside(event.target, x, y)) return cancelExit()
    const card = viewport.contains(event.target) ? root(event.target) : null
    if (reading || (candidate && !card)) return scheduleExit()
    clear()
    start(card)
  }

  function start(card) {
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
      const left = box.left + dx, top = box.top + dy
      lock = {left, top, right:left + box.width * scale, bottom:top + box.height * scale}
      // Dragging uses the independent CSS translate property in world coordinates.
      card.style.setProperty('--reading-transform', `translate(${dx / zoom}px, ${dy / zoom}px) scale(${scale})`)
      card.setAttribute('data-reading', '')
      reading = card
    }, 220)
  }

  function release(event) {
    if (event.type !== 'pointerup' || (held && (reading?.classList.contains('is-dragging-category') ||
        !inside(document.elementFromPoint(event.clientX, event.clientY), event.clientX, event.clientY)))) clear()
    held = false
  }
  // Continue tracking across overlays outside the viewport's DOM subtree.
  window.addEventListener('pointermove', move, options)
  // Layout and scrolling can fire pointerout without physical movement.
  // Only track departures via mouse motion or leaving the document itself.
  document.addEventListener('pointerleave', event => {
    if (!held && event.pointerType === 'mouse') clear()
  }, {signal: events.signal})
  viewport.addEventListener('pointerdown', event => {
    clearTimeout(timer)
    if (event.pointerType !== 'mouse') return clear()
    if (!reading || !reading.hasAttribute('data-reading')) return
    // Freeze even a partially completed transition at the exact grab position.
    reading.style.setProperty('--reading-transform', getComputedStyle(reading).transform)
    lock = null
    held = true
  }, options)
  for (const name of ['pointerup','pointercancel']) window.addEventListener(name, release, options)
  // Capturing blur would also dismiss the card when focus moves between buttons.
  window.addEventListener('blur', release, {signal: events.signal})
  window.addEventListener('resize', () => {
    lock = null
    if (candidate && !held) scheduleExit()
  }, options)
  window.addEventListener('keydown', event => { if (event.key === 'Escape') clear() }, options)
  return () => {
    events.abort()
    candidate = null
    clear()
  }
}
