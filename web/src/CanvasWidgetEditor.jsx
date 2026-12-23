import {createPortal} from 'react-dom'
import {WidgetEditorModal} from './Dashboard'

export default function CanvasWidgetEditor({widget, widgets, close, busy, save, error}) {
  const current = widgets.find(w => w.tag === widget.tag)
  const changed = widget.tag && (current?.title !== widget.title || current?.body !== widget.body || current?.bg_color !== widget.bg_color)
  async function submit(fields) {
    const {tag} = fields
    if (!widget.tag) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(tag) || /^\d+$/.test(tag) || tag === 'uncategorized') {
        throw new Error('Start with a letter or digit. Use letters, digits, hyphens or underscores, not just numbers or “uncategorized”.')
      }
      if (widgets.some(w => w.tag === tag)) throw new Error('Explorer already has a widget with that tag.')
    }
    if (!await save({action:'upsert', ...fields, create_only:!widget.tag})) throw new Error('Could not save this widget. Check the tag and try again.')
  }
  async function remove() {
    if (window.confirm(`Delete “${widget.title || widget.tag}” from Explorer?`) && await save({action:'remove',tag:widget.tag})) close()
  }
  return createPortal(<WidgetEditorModal canvas mode={widget.tag ? 'edit' : 'create'} initial={widget} widgets={widgets}
    onSave={submit} onClose={close} busy={busy} onDelete={widget.tag ? remove : undefined}
    blocked={changed ? 'This widget changed elsewhere. Copy your draft and reopen it.' : undefined}
    saveError={error} />, document.body)
}
