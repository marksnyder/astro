async function request(url, body, method = 'POST') {
  const multipart = body instanceof FormData
  const response = await fetch(url, {
    method,
    headers: multipart ? undefined : { 'Content-Type': 'application/json' },
    body: multipart ? body : JSON.stringify(body),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(typeof error?.detail === 'string' ? error.detail : `Request failed (${response.status})`)
  }
  return response.json()
}

export async function createItem(type, universeId, form, linkId = null) {
  const category_id = Number(form.get('category')) || null
  const scope = `?universe_id=${encodeURIComponent(universeId)}`
  if (type === 'document') {
    const upload = new FormData()
    upload.append('file', form.get('file'))
    const file = await request(`/api/documents/upload${scope}`, upload)
    const item = { ...file, type, id: file.path, title: file.name, category_id }
    if (category_id) {
      try {
        await request(`/api/documents/category?path=${encodeURIComponent(file.path)}`, { category_id }, 'PUT')
      } catch (error) {
        return { ...item, category_id: null, warning: `File uploaded, but category assignment failed: ${error.message}` }
      }
    }
    return item
  }
  const data = { title: form.get('title').trim(), category_id }
  if (type === 'markdown') data.body = ''
  if (type === 'link') {
    data.url = form.get('url').trim()
    if (linkId != null) return request(`/api/links/${linkId}`, data, 'PUT')
  }
  // The API supplies the initial script, diagram scene and table schema.
  const result = await request(`/api/${type}s${scope}`, data)
  return { ...data, ...result, type }
}
