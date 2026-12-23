export const itemKey = item => `${item.type}:${item.id}`
export const editors = ['markdown', 'script', 'table', 'diagram']

export function loadWorkspace(uid) {
  try { return JSON.parse(localStorage.getItem(`astro:desk:${uid}`)) || {} }
  catch { return {} }
}
