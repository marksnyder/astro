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
  const mode = settings.mode || (widget ? 'widget' : 'preview')
  const rows = card.itemCount + card.children.length
  const height = mode === 'compact' ? 84 : widget ? 258 : 88 + 46 * Math.min(rows, mode === 'expanded' ? 9 : 3)
  const accent = settings.accent || card.color.accent
  return {...card,mode,width:settings.width || card.width,height:settings.height || height,color:{...card.color,accent}}
}
