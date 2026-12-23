import {useRef, useState} from 'react'

export function useBoard(storageKey) {
  const key = `${storageKey}:cards`
  const [cards,setCards] = useState(() => {
    try { return JSON.parse(localStorage.getItem(key)) || {} } catch { return {} }
  })
  const [path,setPath] = useState([])
  const trigger = useRef(null)
  function open(card,element) {
    trigger.current = element.querySelector('.city-district-landmark')
    setPath([card.id])
  }
  function close() {
    setPath([])
    trigger.current?.focus({preventScroll:true})
  }
  function update(id,changes) {
    const next = {...cards,[id]:{...cards[id],...changes}}
    setCards(next)
    try { localStorage.setItem(key,JSON.stringify(next)) } catch { /* session only */ }
  }
  return {cards,path,setPath,open,close,update}
}

export function sizeCard(card,settings={}) {
  const widget = card.itemNodes[0]?.item.widget
  const folders = card.children.length
  // Old compact preferences and short manual sizes must not hide folders.
  const mode = folders && settings.mode === 'compact' ? 'preview' : settings.mode || (widget ? 'widget' : 'preview')
  const rows = Math.min(card.itemCount + folders, mode === 'expanded' ? 9 : 3)
  const defaultHeight = mode === 'compact' ? 84 : widget ? 258 : 88 + 46 * rows
  const height = Math.max(settings.height || defaultHeight, folders ? 88 + 46 * folders : 0)
  const accent = settings.accent || card.color.accent
  return {...card,mode,width:settings.width || card.width,height,color:{...card.color,accent}}
}
