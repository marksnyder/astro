import { createContext, createElement, useContext, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import './WorkspaceLinks.css'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import CodeMirror from '@uiw/react-codemirror'
import { EditorState } from '@codemirror/state'
import { Decoration, EditorView, MatchDecorator, ViewPlugin } from '@codemirror/view'

const Links = createContext(null)
const keyOf = item => `${item.type}:${encodeURIComponent(item.id)}`
const matches = (items, query) => items.filter(item =>
  `${item.title} ${item.type} ${item.id}`.toLowerCase().includes(query.trim().toLowerCase()))

export function WorkspaceLinksProvider({ items, onOpen, active, universeId, children }) {
  const index = useMemo(() => new Map(items.map(item => [keyOf(item), item])), [items])
  return <Links.Provider value={{ items, index, onOpen, active, universeId }}>{children}</Links.Provider>
}

export function RelatedLinks() {
  const links = useContext(Links)
  if (links?.active?.id == null) return null
  const storageKey = `astro.related:${links.universeId}:${keyOf(links.active)}`
  return <RelatedList key={storageKey} storageKey={storageKey} {...links} />
}

function RelatedList({ storageKey, items, active, index, onOpen }) {
  const [keys, setKeys] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey))
      if (Array.isArray(saved)) return saved.filter(k => typeof k === 'string')
    } catch { /* Storage may be blocked. */ }
    return []
  })
  function save(next) {
    setKeys(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* Session only */ }
  }
  const options = items.filter(item => keyOf(item) !== keyOf(active) && !keys.includes(keyOf(item)))
  return <div className="ws-related">
    {keys.map(key => <span key={key}>
      <button type="button" disabled={!index.has(key)} onClick={() => onOpen(index.get(key))}>{index.get(key)?.title ?? key}</button>
      <button type="button" aria-label={`Remove ${key}`} onClick={() => save(keys.filter(k => k !== key))}>×</button>
    </span>)}
    <PickerInput options={options} onPick={item => save([...keys, keyOf(item)])} placeholder="[[ Link item" aria-label="Add related link" />
  </div>
}

const token = item => `[[${keyOf(item)}]]`
const reference = /\[\[([^\][\n]+)\]\]/g
const unfinished = /\[\[([^\][\n]*)$/

function editorLinks({ items, index, onOpen }) {
  const autocomplete = context => {
    const match = context.matchBefore(unfinished)
    if (!match) return null
    // CodeMirror can auto-close one or both brackets.
    const closing = context.state.sliceDoc(context.pos, context.pos + 2).match(/^\]*/)[0]
    return {
      from: match.from, to: context.pos + closing.length, filter: false,
      options: matches(items, match.text.slice(2)).map(item => ({
        label: item.title, detail: `${item.type} #${item.id}`, apply: token(item),
      })),
    }
  }
  const marker = new MatchDecorator({
    regexp: new RegExp(reference),
    decoration: ([, key]) => {
      const item = index.get(key)
      return item && Decoration.mark({class:'ws-ref', attributes:{ 'data-ws-key':key, title:item.title }})
    },
  })
  return [
    EditorState.languageData.of(() => [{ autocomplete }]),
    ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = marker.createDeco(view) }
      update(update) { this.decorations = marker.updateDeco(update, this.decorations) }
    }, { decorations: plugin => plugin.decorations }),
    EditorView.domEventHandlers({ click(event) {
      const item = index.get(event.target.closest('[data-ws-key]')?.dataset.wsKey)
      if (!item) return false
      onOpen(item)
      return true
    }}),
  ]
}

export function LinkedCodeMirror({ extensions, ...props }) {
  const links = useContext(Links)
  const combined = useMemo(() => links ? [...extensions, editorLinks(links)] : extensions, [links, extensions])
  return <CodeMirror {...props} extensions={combined} />
}

// Transform only prose nodes after markdown parsing, never code or existing anchors.
function markReferences() {
  return function visit(node) {
    if (['code','pre','a'].includes(node.tagName)) return
    if (node.type === 'text' && node.value.includes('[[')) {
      Object.assign(node, { type:'element', tagName:'workspace-text', properties:{}, children:[{ ...node }] })
    } else node.children?.forEach(visit)
  }
}

export function LinkedMarkdown({ children, components }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[markReferences]} components={{
    a: ({ children, href, title }) => <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>,
    ...components,
    'workspace-text': ({ children }) => <LinkedText text={children} />,
  }}>{children}</ReactMarkdown>
}

export function LinkedText({ text }) {
  const links = useContext(Links)
  if (!links) return text
  return text.split(reference).map((part, i) => {
    if (!(i % 2)) return part
    const item = links.index.get(part)
    if (!item) return `[[${part}]]`
    return <button type="button" key={i} className="ws-ref" onClick={event => {
      event.stopPropagation()
      links.onOpen(item)
    }}>{item.title}</button>
  })
}

export function PickerInput({ as: Field = 'input', options, onPick, onKeyDown, onBlur, ...props }) {
  const links = useContext(Links)
  const [popup, setPopup] = useState(null)
  const results = popup ? matches(options ?? links.items, popup.query) : []
  function pick(item) {
    const { input, from, to } = popup
    if (onPick) {
      onPick(item)
      input.setRangeText('', 0, input.value.length)
    } else {
      input.setRangeText(token(item), from, to, 'end')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    setPopup(null)
  }
  function update({ target: input }) {
    if (!links || input.type === 'number') return
    const to = input.selectionStart
    const match = unfinished.exec(input.value.slice(0, to))
    if (!match && !onPick) return setPopup(null)
    const rect = input.getBoundingClientRect()
    setPopup({ input, from: match?.index, to, query: match?.[1] ?? input.value, selected: 0,
      left: Math.max(0, Math.min(rect.left, window.innerWidth - 300)),
      top: rect.bottom + 220 > window.innerHeight ? Math.max(0, rect.top - 220) : rect.bottom })
  }
  function handleKey(event) {
    if (!popup || event.nativeEvent.isComposing) return onKeyDown?.(event)
    const { key } = event
    if (key === 'Escape') setPopup(null)
    else if (results.length && key === 'Enter') pick(results[popup.selected] ?? results[0])
    else if (results.length && ['ArrowUp','ArrowDown'].includes(key)) {
      const selected = (popup.selected + (key === 'ArrowUp' ? -1 : 1) + results.length) % results.length
      setPopup({ ...popup, selected })
    } else {
      if (['ArrowLeft','ArrowRight','Home','End'].includes(key)) setPopup(null)
      return onKeyDown?.(event)
    }
    event.preventDefault()
    event.stopPropagation()
  }
  return <>
    {createElement(Field, { ...props, onInput:update, onBlur:e => { setPopup(null); onBlur?.(e) }, onKeyDown:handleKey })}
    {popup && createPortal(<div role="listbox" className="ws-options" style={{ position:'fixed', top:popup.top, left:popup.left }}>
      {!results.length && 'No matches'}
      {results.map((item,i) => <button type="button" role="option" aria-selected={i === popup.selected}
        ref={el => { if (el && i === popup.selected) el.scrollIntoView({block:'nearest'}) }}
        key={keyOf(item)} onMouseDown={e => e.preventDefault()} onClick={() => pick(item)}>{item.title} · {item.type} #{item.id}</button>)}
    </div>, document.body)}
  </>
}
