import {useEffect, useRef, useState} from 'react'

export function useBoard(storageKey) {
  const key = `${storageKey}:cards`
  const [cards,setCards] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key)) || {}
      for (const card of Object.values(saved)) {
        if (card.mode === 'compact') {
          delete card.mode
          delete card.height
        }
      }
      return saved
    } catch { return {} }
  })
  useEffect(()=>{
    if (!Object.keys(cards).length) return
    try { localStorage.setItem(key,JSON.stringify(cards)) } catch { /* session only */ }
  },[key,cards])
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
    setCards(current=>({...current,[id]:{...current[id],...changes}}))
  }
  return {cards,path,setPath,open,close,update}
}

export function sizeCard(card,settings={}) {
  const widget = card.itemNodes[0]?.item.widget
  const folders = card.children.length
  const mode = widget ? 'widget' : settings.mode === 'expanded' ? 'expanded' : 'preview'
  const rows = Math.min(card.itemCount + folders, mode === 'expanded' ? 9 : 3)
  const defaultHeight = widget ? 258 : 88 + 46 * rows
  const height = Math.max(settings.height || defaultHeight, folders ? 88 + 46 * folders : 0)
  const accent = settings.accent || card.color.accent
  return {...card,mode,width:settings.width || card.width,height,color:{...card.color,accent}}
}
