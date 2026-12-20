import {useState} from 'react'
import {PickerInput} from './WorkspaceLinks'

export default function CanvasWidgetEditor({widget, current, close, busy, save}) {
  const [title, setTitle] = useState(widget.title)
  const [body, setBody] = useState(widget.body)
  const changed = widget.tag && (current?.title !== widget.title || current?.body !== widget.body)
  async function submit(event) {
    event.preventDefault()
    if (!title.trim() || busy || changed) return
    const tag = widget.tag || `widget-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`
    if (await save({action:'upsert', tag, title:title.trim(), body})) close()
  }
  async function remove() {
    if (window.confirm(`Delete “${widget.title}” from this Canvas?`) && await save({action:'remove',tag:widget.tag})) close()
  }
  return <form className="canvas-editor" onSubmit={submit} onKeyDown={e => { if (e.key === 'Escape' && !busy) close() }}>
    <input aria-label="Widget title" placeholder="Widget title" value={title} autoFocus required onChange={e => setTitle(e.target.value)} />
    <PickerInput as="textarea" aria-label="Markdown content" placeholder="Markdown content · type [[ to link an item" rows={6} value={body} onChange={e => setBody(e.target.value)} />
    {changed && <span role="alert">This widget changed elsewhere. Copy your draft and reopen it.</span>}
    <div>
      <button disabled={busy || !title.trim() || changed}>Save</button>
      <button type="button" disabled={busy} onClick={close}>Cancel</button>
      {widget.tag && <button type="button" disabled={busy || changed} onClick={remove}>Delete</button>}
    </div>
  </form>
}
