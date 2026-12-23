import {useEffect, useRef, useState} from 'react'

const palette = ['#94d9ff','#72e6c2','#d2adff','#ffc37d','#ff9ab2','#c9df88']

function Resize({card,board}) {
  const drag = useRef(null)
  function resize(dx,dy) {
    board.update(card.id,{width:Math.min(1200,Math.max(270,card.width+dx)),height:Math.min(1200,Math.max(84,card.height+dy))})
  }
  return <button className="board-grip" aria-label={`Resize ${card.name}`} title="Drag or use arrow keys to resize"
    onPointerDown={e=>{
      if (e.button !== 0) return
      e.stopPropagation()
      const el = e.currentTarget.closest('.city-district')
      drag.current = {el,x:e.clientX,y:e.clientY,scale:el.getBoundingClientRect().width/card.width}
      e.currentTarget.setPointerCapture(e.pointerId)
    }} onPointerMove={e=>{
      const d = drag.current
      if (!d) return
      d.el.style.width = `${Math.min(1200,Math.max(270,card.width+(e.clientX-d.x)/d.scale))}px`
      d.el.style.height = `${Math.min(1200,Math.max(84,card.height+(e.clientY-d.y)/d.scale))}px`
    }} onLostPointerCapture={e=>{
      const d = drag.current
      if (!d) return
      drag.current = null
      if (e.type === 'lostpointercapture') resize(d.el.offsetWidth-card.width,d.el.offsetHeight-card.height)
    }} onKeyDown={e=>{
      const step = {ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowDown:[0,16],ArrowUp:[0,-16]}[e.key]
      if (step) { e.preventDefault(); resize(...step) }
    }}>◢</button>
}

function Rows({card,board,renderItem,matchIds,detail=false,filter=''}) {
  const query = filter.trim().toLowerCase()
  const folders = card.children.filter(c=>c.name.toLowerCase().includes(query))
  const nodes = card.itemNodes.filter(n=>!query || (n.item.item?.title || n.item.hint || '').toLowerCase().includes(query))
  const preview = !detail && card.mode === 'preview' && !matchIds
  return <>
    {folders.slice(0,preview ? 3 : undefined).map(child=><button key={child.id} aria-label={child.name} className="board-folder"
      title={child.itemNodes.slice(0,3).map(n=>n.item.item?.title).join(' · ') || child.name}
      onClick={e=>{
        if (!detail) board.open(card,e.currentTarget.closest('.city-district'))
        board.setPath([...(detail ? board.path : [card.id]),child.id])
      }}>▸ {child.name}<span>›</span></button>)}
    {nodes.slice(0,preview ? Math.max(0,3-folders.length) : undefined).map(node=>renderItem({node,category:card,color:card.color,highlighted:matchIds?.has(node.id),dimmed:matchIds && !matchIds.has(node.id)}))}
    {!folders.length && !nodes.length && <p>No matching items</p>}
  </>
}

export function BoardBody(props) {
  return <>
    {props.card.mode !== 'compact' && <div className="city-district-items has-overflow board-rows"><Rows {...props}/></div>}
    <Resize {...props}/>
  </>
}

export function Details({board,groups,renderItem,renderCategoryActions}) {
  const [filter,setFilter] = useState('')
  const title = useRef(null)
  const root = groups.find(c=>c.id===board.path[0])
  let card = root
  const trail = []
  for (const id of board.path.slice(1)) {
    trail.push(card)
    card = card?.children.find(c=>c.id===id)
  }
  useEffect(()=>{ title.current?.focus({preventScroll:true}) },[])
  useEffect(()=>{ if (!card) board.close() },[card,board])
  if (!card) return null
  const widget = root.itemNodes[0]?.item.widget
  return <div className="board-shade" onClick={e=>{if(e.target===e.currentTarget) board.close()}}>
    <section className="board-details" role="dialog" aria-modal="true" aria-label="Container details" style={{'--district-accent':root.color.accent}}>
    <div className="board-heading"><h2 tabIndex={-1} ref={title}>{card.name}</h2>{renderCategoryActions?.(card)}<button aria-label="Close details" onClick={board.close}>×</button></div>
    {trail.map((ancestor,i)=><button key={ancestor.id} onClick={()=>board.setPath(board.path.slice(0,i+1))}>‹ {ancestor.name}</button>)}
    {!trail.length && <div className="board-settings">
      <select aria-label="Display mode" value={root.mode} onChange={e=>board.update(root.id,{mode:e.target.value,height:null})}>
        <option value="compact">Compact</option>{widget ? <option value="widget">Widget</option> : <><option value="preview">Preview</option><option value="expanded">Expanded</option></>}
      </select>
      {palette.map(color=><button key={color} aria-label={`Accent ${color}`} aria-pressed={root.color.accent===color} style={{background:color}} onClick={()=>board.update(root.id,{accent:color})}/>)}
    </div>}
    {!widget && <input type="search" aria-label="Filter container" placeholder={`Filter ${card.name}`} value={filter} onChange={e=>setFilter(e.target.value)}/>}
    <div className="board-rows"><Rows {...{card,board,renderItem,filter}} detail/></div>
    </section>
  </div>
}
