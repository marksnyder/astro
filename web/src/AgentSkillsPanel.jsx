import { useState, useEffect, useCallback, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const SKILL_MD_TEMPLATE = `---
name: my-new-skill
description: Describe what this skill does and when an agent should use it.
license: MIT
metadata:
  author: team
  version: "1.0"
---

# My New Skill

## When to use
Explain when agents should activate this skill.

## Instructions
1. Step one
2. Step two
`

const TASK_STATUS_LABELS = {
  todo: 'To Do',
  in_progress: 'In Progress',
  done: 'Done',
}

function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`
}

function detectBrowserBaseUrl() {
  const { origin, pathname } = window.location
  const cleanPath = pathname
    .replace(/\/(mobile|index\.html)\/?$/i, '')
    .replace(/\/+$/, '')
  return `${origin}${cleanPath}`
}

function buildHermesInstallCommand(baseUrl, collectionId, agentSlug) {
  if (!baseUrl || !collectionId || !agentSlug) return ''
  const cleanBase = baseUrl.replace(/\/+$/, '')
  const installUrl = `${cleanBase}/api/agent-skills/hermes/install.sh`
  return `curl -fsSL ${shellQuote(installUrl)} | bash -s -- --url ${shellQuote(cleanBase)} --collection ${shellQuote(String(collectionId))} --agent ${shellQuote(agentSlug)}`
}

const AGENT_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/

function pickAgentSlug(prev, list) {
  if (prev && list.some((a) => a.slug === prev)) return prev
  return list.find((a) => a.is_default)?.slug || list[0]?.slug || 'default'
}

async function parseErrorResponse(res) {
  const text = await res.text()
  try {
    const j = JSON.parse(text)
    if (typeof j.detail === 'string') return j.detail
    if (Array.isArray(j.detail)) return j.detail.map((x) => x.msg || String(x)).join(', ')
  } catch {
    if (text && text.length < 400) return text
  }
  return `Request failed (${res.status})`
}

function emptySkillForm() {
  return {
    name: '',
    description: '',
    license: '',
    compatibility: '',
    allowed_tools: '',
    metadataRows: [],
    body: '',
  }
}

function skillToForm(skill) {
  const metaEntries = Object.entries(skill?.metadata || {}).map(([key, value]) => ({
    key,
    value: String(value ?? ''),
  }))
  return {
    name: skill?.name || '',
    description: skill?.description || '',
    license: skill?.license || '',
    compatibility: skill?.compatibility || '',
    allowed_tools: skill?.allowed_tools || '',
    metadataRows: metaEntries,
    body: skill?.body || '',
  }
}

function formToPayload(form) {
  const metadata = {}
  for (const row of form.metadataRows || []) {
    const k = (row.key || '').trim()
    if (k) metadata[k] = row.value ?? ''
  }
  return {
    name: (form.name || '').trim(),
    description: (form.description || '').trim(),
    license: (form.license || '').trim() || null,
    compatibility: (form.compatibility || '').trim() || null,
    allowed_tools: (form.allowed_tools || '').trim() || null,
    metadata,
    body: form.body || '',
  }
}

function emptyTaskForm(defaultSkillId = '') {
  return {
    title: '',
    description: '',
    status: 'todo',
    skill_id: defaultSkillId ? String(defaultSkillId) : '',
    linked_task_type: '',
    linked_task_id: '',
  }
}

export default function AgentSkillsPanel() {
  const [sectionView, setSectionView] = useState('registry') // 'registry' | 'tasks'

  // Registry state
  const [skills, setSkills] = useState([])
  const [skillsLoading, setSkillsLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedSkillId, setSelectedSkillId] = useState(null)
  const [selectedSkill, setSelectedSkill] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailMode, setDetailMode] = useState('view') // 'view' | 'edit-form' | 'edit-md' | 'files'
  const [showRawMdInView, setShowRawMdInView] = useState(false)
  const [copiedMd, setCopiedMd] = useState(false)
  const [banner, setBanner] = useState(null) // { type: 'ok' | 'err', text: string }

  // Edit form / Raw SKILL.md state
  const [editForm, setEditForm] = useState(emptySkillForm)
  const [editRawMd, setEditRawMd] = useState('')
  const [mdValidation, setMdValidation] = useState(null)
  const [savingSkill, setSavingSkill] = useState(false)
  const [skillFormError, setSkillFormError] = useState(null)

  // Files state
  const [selectedFilePath, setSelectedFilePath] = useState(null)
  const [fileContentDraft, setFileContentDraft] = useState('')
  const [newFilePath, setNewFilePath] = useState('')
  const [savingFile, setSavingFile] = useState(false)
  const [fileError, setFileError] = useState(null)

  // Tasks state
  const [tasks, setTasks] = useState([])
  const [tasksLoading, setTasksLoading] = useState(true)
  const [taskSkillFilter, setTaskSkillFilter] = useState('all') // 'all' | 'unassigned' | '<skillId>'
  const [taskStatusFilter, setTaskStatusFilter] = useState('all')
  const [astroAgentTasks, setAstroAgentTasks] = useState([])
  const [astroPythonTasks, setAstroPythonTasks] = useState([])

  // Modals
  const [newSkillModalOpen, setNewSkillModalOpen] = useState(false)
  const [newSkillTab, setNewSkillTab] = useState('form') // 'form' | 'md'
  const [newSkillForm, setNewSkillForm] = useState(emptySkillForm)
  const [newSkillMd, setNewSkillMd] = useState(SKILL_MD_TEMPLATE)
  const [newSkillError, setNewSkillError] = useState(null)
  const [creatingSkill, setCreatingSkill] = useState(false)

  const [importMdOpen, setImportMdOpen] = useState(false)
  const [importMdText, setImportMdText] = useState('')
  const [importMdOverwrite, setImportMdOverwrite] = useState(true)
  const [importMdError, setImportMdError] = useState(null)
  const [importingMd, setImportingMd] = useState(false)

  const [taskModalOpen, setTaskModalOpen] = useState(false)
  const [editingTaskId, setEditingTaskId] = useState(null)
  const [taskForm, setTaskForm] = useState(() => emptyTaskForm())
  const [taskFormError, setTaskFormError] = useState(null)
  const [savingTask, setSavingTask] = useState(false)

  // Collections, Hermes connect dialog, and sync conflicts
  const [collections, setCollections] = useState([])
  const [selectedCollectionFilter, setSelectedCollectionFilter] = useState('all')
  const [agents, setAgents] = useState([])
  const [selectedAgentFilter, setSelectedAgentFilter] = useState('all')
  const [skillAgentSlug, setSkillAgentSlug] = useState('default') // owner for create/import
  const [hermesAgentSlug, setHermesAgentSlug] = useState('default')
  const [newAgentSlug, setNewAgentSlug] = useState('')
  const [creatingAgent, setCreatingAgent] = useState(false)
  const [conflicts, setConflicts] = useState([])
  const [resolvingConflictId, setResolvingConflictId] = useState(null)
  const [hermesModalOpen, setHermesModalOpen] = useState(false)
  const [hermesCollectionId, setHermesCollectionId] = useState('')
  const [hermesBaseUrl, setHermesBaseUrl] = useState(() => detectBrowserBaseUrl())
  const [hermesAuthEnabled, setHermesAuthEnabled] = useState(false)
  const [newCollectionName, setNewCollectionName] = useState('')
  const [creatingCollection, setCreatingCollection] = useState(false)
  const [hermesError, setHermesError] = useState(null)
  const [copiedCommand, setCopiedCommand] = useState(false)

  const zipInputRef = useRef(null)
  const mdFileInputRef = useRef(null)

  const showBanner = useCallback((type, text) => {
    setBanner({ type, text })
  }, [])

  useEffect(() => {
    if (!banner) return
    const timer = setTimeout(() => setBanner(null), 5000)
    return () => clearTimeout(timer)
  }, [banner])

  const loadCollections = useCallback(async () => {
    try {
      const res = await fetch('/api/agent-skill-collections')
      if (!res.ok) return
      const data = await res.json()
      const list = Array.isArray(data) ? data : []
      setCollections(list)
      setHermesCollectionId((prev) => {
        if (prev && list.some((c) => String(c.id) === String(prev))) return prev
        return list.length > 0 ? String(list[0].id) : ''
      })
    } catch {
      // ignore
    }
  }, [])

  const loadAgents = useCallback(async () => {
    try {
      const res = await fetch('/api/agents')
      if (!res.ok) return
      const data = await res.json()
      const list = Array.isArray(data) ? data : []
      setAgents(list)
      setSkillAgentSlug((prev) => pickAgentSlug(prev, list))
      setHermesAgentSlug((prev) => pickAgentSlug(prev, list))
    } catch {
      // ignore
    }
  }, [])

  const loadConflicts = useCallback(async () => {
    try {
      const res = await fetch('/api/agent-skill-conflicts')
      if (!res.ok) return
      const data = await res.json()
      setConflicts(Array.isArray(data) ? data : [])
    } catch {
      // ignore
    }
  }, [])

  const loadSkills = useCallback(async (q = '', collFilter = 'all', agentFilter = 'all') => {
    setSkillsLoading(true)
    try {
      const params = new URLSearchParams()
      if (q.trim()) params.set('q', q.trim())
      if (collFilter && collFilter !== 'all') params.set('collection_id', collFilter)
      if (agentFilter && agentFilter !== 'all') params.set('agent', agentFilter)
      const qs = params.toString()
      const url = qs ? `/api/agent-skills?${qs}` : '/api/agent-skills'
      const res = await fetch(url)
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const data = await res.json()
      const list = Array.isArray(data) ? data : []
      setSkills(list)
      setSelectedSkillId((prev) => {
        if (prev && list.some((s) => s.id === prev)) return prev
        return list.length > 0 ? list[0].id : null
      })
    } catch (e) {
      showBanner('err', e.message || 'Failed to load skills')
    } finally {
      setSkillsLoading(false)
    }
  }, [showBanner])

  const loadSkillDetail = useCallback(async (skillId) => {
    if (!skillId) {
      setSelectedSkill(null)
      return
    }
    setDetailLoading(true)
    try {
      const res = await fetch(`/api/agent-skills/${skillId}`)
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const data = await res.json()
      setSelectedSkill(data)
      setEditForm(skillToForm(data))
      setEditRawMd(data.skill_md || '')
      setMdValidation(null)
      setSkillFormError(null)
      const files = data.files || []
      setSelectedFilePath((prev) => {
        if (prev && files.some((f) => f.path === prev)) {
          const found = files.find((f) => f.path === prev)
          setFileContentDraft(found?.content || '')
          return prev
        }
        if (files.length > 0) {
          setFileContentDraft(files[0].content || '')
          return files[0].path
        }
        setFileContentDraft('')
        return null
      })
    } catch (e) {
      showBanner('err', e.message || 'Failed to load skill details')
    } finally {
      setDetailLoading(false)
    }
  }, [showBanner])

  const loadTasks = useCallback(async () => {
    setTasksLoading(true)
    try {
      const res = await fetch('/api/agent-skill-tasks')
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const data = await res.json()
      setTasks(Array.isArray(data) ? data : [])
    } catch (e) {
      showBanner('err', e.message || 'Failed to load skill tasks')
    } finally {
      setTasksLoading(false)
    }
  }, [showBanner])

  const loadAstroTasksForLinking = useCallback(() => {
    fetch('/api/agent-tasks')
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => setAstroAgentTasks(Array.isArray(list) ? list : []))
      .catch(() => setAstroAgentTasks([]))
    fetch('/api/python-tasks')
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => setAstroPythonTasks(Array.isArray(list) ? list : []))
      .catch(() => setAstroPythonTasks([]))
  }, [])

  useEffect(() => {
    loadCollections()
    loadAgents()
    loadConflicts()
    loadTasks()
    loadAstroTasksForLinking()
  }, [loadCollections, loadAgents, loadConflicts, loadTasks, loadAstroTasksForLinking])

  useEffect(() => {
    const timer = setTimeout(() => {
      loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
    }, 180)
    return () => clearTimeout(timer)
  }, [searchQuery, selectedCollectionFilter, selectedAgentFilter, loadSkills])

  const openHermesModal = async () => {
    setHermesError(null)
    setCopiedCommand(false)
    setNewCollectionName('')
    setNewAgentSlug('')
    setHermesModalOpen(true)
    await loadCollections()
    await loadAgents()
    try {
      const res = await fetch('/api/agent-skills/hermes/connect-info')
      if (res.ok) {
        const info = await res.json()
        const detected = info.configured_url || detectBrowserBaseUrl() || info.public_url
        if (detected) setHermesBaseUrl(detected)
        setHermesAuthEnabled(Boolean(info.auth_enabled))
      } else {
        setHermesBaseUrl(detectBrowserBaseUrl())
      }
    } catch {
      setHermesBaseUrl(detectBrowserBaseUrl())
    }
  }

  const handleCreateCollection = async (e) => {
    e.preventDefault()
    const clean = newCollectionName.trim()
    if (!clean) return
    setCreatingCollection(true)
    setHermesError(null)
    try {
      const res = await fetch('/api/agent-skill-collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: clean }),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const created = await res.json()
      setNewCollectionName('')
      await loadCollections()
      setHermesCollectionId(String(created.id))
      showBanner('ok', `Created collection "${created.name}"`)
    } catch (err) {
      setHermesError(err.message || 'Failed to create collection')
    } finally {
      setCreatingCollection(false)
    }
  }

  const hermesCommand = buildHermesInstallCommand(hermesBaseUrl, hermesCollectionId, hermesAgentSlug)

  const handleCreateAgent = async (e) => {
    e.preventDefault()
    const slug = newAgentSlug.trim().toLowerCase()
    if (!slug) return
    if (!AGENT_SLUG_PATTERN.test(slug) || /^[0-9]+$/.test(slug) || slug.length > 64) {
      setHermesError('Agent names use lowercase letters, digits, and single hyphens.')
      return
    }
    setCreatingAgent(true)
    setHermesError(null)
    try {
      const res = await fetch('/api/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, name: slug }),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const created = await res.json()
      setNewAgentSlug('')
      await loadAgents()
      setHermesAgentSlug(created.slug)
      setSkillAgentSlug(created.slug)
      showBanner('ok', `Created agent "${created.slug}"`)
    } catch (err) {
      setHermesError(err.message || 'Failed to create agent')
    } finally {
      setCreatingAgent(false)
    }
  }

  const handleCopyHermesCommand = async () => {
    if (!hermesCommand) return
    try {
      await navigator.clipboard.writeText(hermesCommand)
      setCopiedCommand(true)
      setTimeout(() => setCopiedCommand(false), 1800)
    } catch {
      setHermesError('Could not copy command to clipboard')
    }
  }

  const handleResolveConflict = async (conflictId, resolution) => {
    setResolvingConflictId(conflictId)
    try {
      const res = await fetch(`/api/agent-skill-conflicts/${conflictId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution }),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      await loadConflicts()
      showBanner(
        'ok',
        resolution === 'keep_astro'
          ? 'Choice saved: Keep Astro (will apply on next Hermes sync if unchanged).'
          : 'Choice saved: Keep local (will apply on next Hermes sync if unchanged).'
      )
    } catch (err) {
      showBanner('err', err.message || 'Failed to save conflict choice')
    } finally {
      setResolvingConflictId(null)
    }
  }

  const handleToggleSkillCollection = async (skillId, collectionId, isMember) => {
    try {
      const url = isMember
        ? `/api/agent-skill-collections/${collectionId}/skills/${skillId}`
        : `/api/agent-skill-collections/${collectionId}/skills`
      const res = await fetch(url, {
        method: isMember ? 'DELETE' : 'POST',
        headers: isMember ? undefined : { 'Content-Type': 'application/json' },
        body: isMember ? undefined : JSON.stringify({ skill_id: skillId }),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      await loadCollections()
      await loadSkillDetail(skillId)
      await loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
    } catch (err) {
      showBanner('err', err.message || 'Failed to update collection membership')
    }
  }

  useEffect(() => {
    if (selectedSkillId) {
      loadSkillDetail(selectedSkillId)
    } else {
      setSelectedSkill(null)
    }
  }, [selectedSkillId, loadSkillDetail])

  // ── Skill Actions ────────────────────────────────────────────────────────

  const handleSelectSkill = (id) => {
    setSelectedSkillId(id)
    setDetailMode('view')
    setShowRawMdInView(false)
    setSkillFormError(null)
    setFileError(null)
  }

  const handleSaveSkillForm = async (e) => {
    e.preventDefault()
    if (!selectedSkill) return
    setSavingSkill(true)
    setSkillFormError(null)
    try {
      const res = await fetch(`/api/agent-skills/${selectedSkill.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formToPayload(editForm)),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const updated = await res.json()
      setSelectedSkill(updated)
      setEditForm(skillToForm(updated))
      setEditRawMd(updated.skill_md || '')
      setDetailMode('view')
      loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      loadTasks()
      showBanner('ok', `Saved skill "${updated.name}"`)
    } catch (err) {
      setSkillFormError(err.message || 'Failed to save skill')
    } finally {
      setSavingSkill(false)
    }
  }

  const handleValidateRawMd = async () => {
    setMdValidation(null)
    try {
      const res = await fetch('/api/agent-skills/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skill_md: editRawMd }),
      })
      const data = await res.json()
      setMdValidation(data)
    } catch (err) {
      setMdValidation({ valid: false, error: err.message || 'Validation failed' })
    }
  }

  const handleSaveRawMd = async () => {
    if (!selectedSkill) return
    setSavingSkill(true)
    setSkillFormError(null)
    try {
      const res = await fetch(`/api/agent-skills/${selectedSkill.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skill_md: editRawMd }),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const updated = await res.json()
      setSelectedSkill(updated)
      setEditForm(skillToForm(updated))
      setEditRawMd(updated.skill_md || '')
      setMdValidation({ valid: true })
      setDetailMode('view')
      loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      loadTasks()
      showBanner('ok', `Saved SKILL.md for "${updated.name}"`)
    } catch (err) {
      setSkillFormError(err.message || 'Failed to save SKILL.md')
    } finally {
      setSavingSkill(false)
    }
  }

  const handleDeleteSkill = async () => {
    if (!selectedSkill) return
    if (!window.confirm(`Delete skill "${selectedSkill.name}"? Assigned tasks will become unassigned.`)) {
      return
    }
    try {
      const res = await fetch(`/api/agent-skills/${selectedSkill.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const deletedName = selectedSkill.name
      setSelectedSkill(null)
      setSelectedSkillId(null)
      await loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      await loadTasks()
      showBanner('ok', `Deleted skill "${deletedName}"`)
    } catch (err) {
      showBanner('err', err.message || 'Failed to delete skill')
    }
  }

  const handleCopySkillMd = async () => {
    if (!selectedSkill?.skill_md) return
    try {
      await navigator.clipboard.writeText(selectedSkill.skill_md)
      setCopiedMd(true)
      setTimeout(() => setCopiedMd(false), 1800)
    } catch {
      showBanner('err', 'Could not copy to clipboard')
    }
  }

  // ── Create / Import Skill Actions ────────────────────────────────────────

  const openNewSkillModal = () => {
    setNewSkillTab('form')
    setNewSkillForm(emptySkillForm())
    setNewSkillMd(SKILL_MD_TEMPLATE)
    setNewSkillError(null)
    setNewSkillModalOpen(true)
  }

  const handleCreateSkill = async (e) => {
    e.preventDefault()
    setCreatingSkill(true)
    setNewSkillError(null)
    try {
      const body = newSkillTab === 'md'
        ? { skill_md: newSkillMd }
        : formToPayload(newSkillForm)
      const res = await fetch(`/api/agent-skills?agent=${encodeURIComponent(skillAgentSlug)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const created = await res.json()
      setNewSkillModalOpen(false)
      setSectionView('registry')
      await loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      setSelectedSkillId(created.id)
      setSelectedSkill(created)
      setDetailMode('view')
      showBanner('ok', `Created skill "${created.name}"`)
    } catch (err) {
      setNewSkillError(err.message || 'Failed to create skill')
    } finally {
      setCreatingSkill(false)
    }
  }

  const handleImportMd = async (e) => {
    e.preventDefault()
    setImportingMd(true)
    setImportMdError(null)
    try {
      const res = await fetch(`/api/agent-skills/import-md?agent=${encodeURIComponent(skillAgentSlug)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skill_md: importMdText, overwrite: importMdOverwrite }),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const data = await res.json()
      setImportMdOpen(false)
      setImportMdText('')
      setSectionView('registry')
      await loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      if (data.skill?.id) {
        setSelectedSkillId(data.skill.id)
        setSelectedSkill(data.skill)
        setDetailMode('view')
      }
      showBanner('ok', `${data.created ? 'Imported' : 'Updated'} skill "${data.skill?.name}"`)
    } catch (err) {
      setImportMdError(err.message || 'Failed to import SKILL.md')
    } finally {
      setImportingMd(false)
    }
  }

  const handlePickLocalMdFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    setImportMdText(text)
    e.target.value = ''
  }

  const handleImportZip = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    const formData = new FormData()
    formData.append('file', file)
    formData.append('overwrite', 'true')
    try {
      const res = await fetch(`/api/agent-skills/import-zip?agent=${encodeURIComponent(skillAgentSlug)}`, {
        method: 'POST',
        body: formData,
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const data = await res.json()
      await loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      if (data.imported?.length > 0) {
        setSectionView('registry')
        setSelectedSkillId(data.imported[0].id)
      }
      showBanner(
        'ok',
        `Imported ${data.count} skill${data.count === 1 ? '' : 's'} from zip (${(data.imported || []).map((x) => x.name).join(', ')})`
      )
    } catch (err) {
      showBanner('err', err.message || 'Failed to import zip archive')
    }
  }

  // ── Skill Files Actions ──────────────────────────────────────────────────

  const handleSelectFile = (f) => {
    setSelectedFilePath(f.path)
    setFileContentDraft(f.content || '')
    setFileError(null)
  }

  const handleAddFile = async (e) => {
    e.preventDefault()
    if (!selectedSkill || !newFilePath.trim()) return
    setSavingFile(true)
    setFileError(null)
    try {
      const cleanPath = newFilePath.trim()
      const res = await fetch(
        `/api/agent-skills/${selectedSkill.id}/files/${encodeURIComponent(cleanPath).replace(/%2F/g, '/')}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: '' }),
        }
      )
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      const saved = await res.json()
      setNewFilePath('')
      await loadSkillDetail(selectedSkill.id)
      setSelectedFilePath(saved.path)
      setFileContentDraft(saved.content || '')
      loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      showBanner('ok', `Added file "${saved.path}"`)
    } catch (err) {
      setFileError(err.message || 'Failed to add file')
    } finally {
      setSavingFile(false)
    }
  }

  const handleSaveFile = async () => {
    if (!selectedSkill || !selectedFilePath) return
    setSavingFile(true)
    setFileError(null)
    try {
      const res = await fetch(
        `/api/agent-skills/${selectedSkill.id}/files/${encodeURIComponent(selectedFilePath).replace(/%2F/g, '/')}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: fileContentDraft }),
        }
      )
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      await loadSkillDetail(selectedSkill.id)
      showBanner('ok', `Saved "${selectedFilePath}"`)
    } catch (err) {
      setFileError(err.message || 'Failed to save file')
    } finally {
      setSavingFile(false)
    }
  }

  const handleDeleteFile = async (path) => {
    if (!selectedSkill) return
    if (!window.confirm(`Delete file "${path}" from "${selectedSkill.name}"?`)) return
    setFileError(null)
    try {
      const res = await fetch(
        `/api/agent-skills/${selectedSkill.id}/files/${encodeURIComponent(path).replace(/%2F/g, '/')}`,
        { method: 'DELETE' }
      )
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      await loadSkillDetail(selectedSkill.id)
      loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      showBanner('ok', `Deleted "${path}"`)
    } catch (err) {
      setFileError(err.message || 'Failed to delete file')
    }
  }

  // ── Skill Tasks Actions ──────────────────────────────────────────────────

  const openCreateTaskModal = (defaultSkillId = '') => {
    setEditingTaskId(null)
    setTaskForm(emptyTaskForm(defaultSkillId))
    setTaskFormError(null)
    setTaskModalOpen(true)
  }

  const openEditTaskModal = (t) => {
    setEditingTaskId(t.id)
    setTaskForm({
      title: t.title || '',
      description: t.description || '',
      status: t.status || 'todo',
      skill_id: t.skill_id != null ? String(t.skill_id) : '',
      linked_task_type: t.linked_task_type || '',
      linked_task_id: t.linked_task_id != null ? String(t.linked_task_id) : '',
    })
    setTaskFormError(null)
    setTaskModalOpen(true)
  }

  const handleSaveTask = async (e) => {
    e.preventDefault()
    setSavingTask(true)
    setTaskFormError(null)
    try {
      const payload = {
        title: (taskForm.title || '').trim(),
        description: taskForm.description || '',
        status: taskForm.status || 'todo',
        skill_id: taskForm.skill_id ? Number(taskForm.skill_id) : null,
        linked_task_type: taskForm.linked_task_type || null,
        linked_task_id:
          taskForm.linked_task_type && taskForm.linked_task_id
            ? Number(taskForm.linked_task_id)
            : null,
      }
      const url = editingTaskId
        ? `/api/agent-skill-tasks/${editingTaskId}`
        : '/api/agent-skill-tasks'
      const res = await fetch(url, {
        method: editingTaskId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      setTaskModalOpen(false)
      await loadTasks()
      await loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      if (selectedSkillId) await loadSkillDetail(selectedSkillId)
      showBanner('ok', editingTaskId ? 'Updated task' : 'Created task')
    } catch (err) {
      setTaskFormError(err.message || 'Failed to save task')
    } finally {
      setSavingTask(false)
    }
  }

  const handleQuickUpdateTask = async (taskId, patch) => {
    try {
      const res = await fetch(`/api/agent-skill-tasks/${taskId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      await loadTasks()
      await loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      if (selectedSkillId) await loadSkillDetail(selectedSkillId)
    } catch (err) {
      showBanner('err', err.message || 'Failed to update task')
    }
  }

  const handleDeleteTask = async (taskId) => {
    if (!window.confirm('Delete this task?')) return
    try {
      const res = await fetch(`/api/agent-skill-tasks/${taskId}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await parseErrorResponse(res))
      await loadTasks()
      await loadSkills(searchQuery, selectedCollectionFilter, selectedAgentFilter)
      if (selectedSkillId) await loadSkillDetail(selectedSkillId)
      showBanner('ok', 'Deleted task')
    } catch (err) {
      showBanner('err', err.message || 'Failed to delete task')
    }
  }

  const filteredTasks = tasks.filter((t) => {
    if (taskSkillFilter === 'unassigned' && t.skill_id != null) return false
    if (
      taskSkillFilter !== 'all' &&
      taskSkillFilter !== 'unassigned' &&
      String(t.skill_id) !== taskSkillFilter
    ) {
      return false
    }
    if (taskStatusFilter !== 'all' && t.status !== taskStatusFilter) return false
    return true
  })

  const unassignedOrOtherTasks = selectedSkill
    ? tasks.filter((t) => t.skill_id !== selectedSkill.id)
    : []

  // ── Metadata Rows Helper ─────────────────────────────────────────────────

  const renderMetadataRowsEditor = (rows, setRows) => (
    <div className="agent-skills-meta-editor">
      <div className="agent-skills-meta-editor-head">
        <span>Metadata (optional key-value pairs)</span>
        <button
          type="button"
          className="agent-skills-mini-btn"
          onClick={() => setRows([...rows, { key: '', value: '' }])}
        >
          + Add Field
        </button>
      </div>
      {rows.map((row, idx) => (
        <div key={idx} className="agent-skills-meta-row">
          <input
            type="text"
            placeholder="key (e.g. author)"
            value={row.key}
            onChange={(e) => {
              const next = [...rows]
              next[idx] = { ...next[idx], key: e.target.value }
              setRows(next)
            }}
          />
          <input
            type="text"
            placeholder="value (e.g. 1.0)"
            value={row.value}
            onChange={(e) => {
              const next = [...rows]
              next[idx] = { ...next[idx], value: e.target.value }
              setRows(next)
            }}
          />
          <button
            type="button"
            className="agent-skills-mini-btn danger"
            onClick={() => setRows(rows.filter((_, i) => i !== idx))}
            title="Remove metadata field"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )

  return (
    <div className="agent-skills-panel">
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip"
        style={{ display: 'none' }}
        onChange={handleImportZip}
      />
      <input
        ref={mdFileInputRef}
        type="file"
        accept=".md,text/markdown,text/plain"
        style={{ display: 'none' }}
        onChange={handlePickLocalMdFile}
      />

      {/* Top Header */}
      <div className="agent-skills-header">
        <div className="agent-skills-title-group">
          <h2>Agent Skills</h2>
          <a
            href="https://agentskills.io/specification"
            target="_blank"
            rel="noreferrer"
            className="agent-skills-spec-badge"
            title="Open Agent Skills Specification"
          >
            agentskills.io spec
          </a>
          <span className="agent-skills-global-note">Global registry</span>
        </div>

        <div className="agent-skills-view-tabs">
          <button
            type="button"
            className={`agent-skills-view-tab ${sectionView === 'registry' ? 'active' : ''}`}
            onClick={() => setSectionView('registry')}
          >
            Skills ({skills.length})
          </button>
          <button
            type="button"
            className={`agent-skills-view-tab ${sectionView === 'tasks' ? 'active' : ''}`}
            onClick={() => setSectionView('tasks')}
          >
            Tasks ({tasks.length})
          </button>
        </div>

        <div className="agent-skills-header-actions">
          <button
            type="button"
            className="agent-skills-btn"
            onClick={openHermesModal}
            title="Connect a Hermes VM to sync skills two-way with a collection"
          >
            Connect Hermes
          </button>
          <button type="button" className="agent-skills-btn primary" onClick={openNewSkillModal}>
            + New Skill
          </button>
          <button
            type="button"
            className="agent-skills-btn"
            onClick={() => {
              setImportMdError(null)
              setImportMdOpen(true)
            }}
          >
            Import SKILL.md
          </button>
          <button
            type="button"
            className="agent-skills-btn"
            onClick={() => zipInputRef.current?.click()}
          >
            Import .zip
          </button>
          <a
            href="/api/agent-skills/export.zip"
            className="agent-skills-btn"
            download="agent-skills-registry.zip"
          >
            Export .zip
          </a>
          <button
            type="button"
            className="agent-skills-btn"
            onClick={() => openCreateTaskModal(selectedSkill?.id || '')}
          >
            + New Task
          </button>
        </div>
      </div>

      {banner && (
        <div className={`agent-skills-banner ${banner.type}`}>
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)}>×</button>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="agent-skills-conflicts-bar">
          <div className="agent-skills-conflicts-head">
            <strong>
              Sync Conflicts ({conflicts.length}) — Choose which copy to keep (applied on next Hermes sync if unchanged)
            </strong>
          </div>
          <div className="agent-skills-conflicts-list">
            {conflicts.map((c) => (
              <div key={c.id} className="agent-skills-conflict-row">
                <div className="agent-skills-conflict-info">
                  <code>{c.skill_name}</code>
                  {c.agent && <span className="agent-skills-pill">agent: {c.agent}</span>}
                  <span className="agent-skills-pill">{c.collection_name}</span>
                  <span className="agent-skills-muted" title={c.local_path}>
                    {c.local_path}
                  </span>
                </div>
                <div className="agent-skills-conflict-actions">
                  <button
                    type="button"
                    className="agent-skills-mini-btn primary"
                    disabled={resolvingConflictId === c.id}
                    onClick={() => handleResolveConflict(c.id, 'keep_astro')}
                  >
                    Keep Astro
                  </button>
                  <button
                    type="button"
                    className="agent-skills-mini-btn"
                    disabled={resolvingConflictId === c.id}
                    onClick={() => handleResolveConflict(c.id, 'keep_local')}
                  >
                    Keep local
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Registry View */}
      {sectionView === 'registry' ? (
        <div className="agent-skills-body">
          {/* Left Skill List */}
          <div className="agent-skills-sidebar">
            <div className="agent-skills-search-wrap">
              <select
                className="agent-skills-select agent-skills-collection-select"
                value={selectedAgentFilter}
                onChange={(e) => setSelectedAgentFilter(e.target.value)}
                aria-label="Filter by agent"
              >
                <option value="all">All Agents</option>
                {agents.map((a) => (
                  <option key={a.slug} value={a.slug}>
                    {a.name} ({a.skill_count})
                  </option>
                ))}
              </select>
              <select
                className="agent-skills-select agent-skills-collection-select"
                value={selectedCollectionFilter}
                onChange={(e) => setSelectedCollectionFilter(e.target.value)}
                aria-label="Filter by collection"
              >
                <option value="all">All Collections</option>
                {collections.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name} ({c.skill_count})
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="agent-skills-search"
                placeholder="Search skills by name or description..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="agent-skills-list">
              {skillsLoading && skills.length === 0 ? (
                <div className="agent-skills-empty">Loading skills...</div>
              ) : skills.length === 0 ? (
                <div className="agent-skills-empty">
                  No skills in registry yet.
                  <br />
                  Create one or import a <code>SKILL.md</code> / <code>.zip</code> bundle.
                </div>
              ) : (
                skills.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`agent-skills-list-item ${selectedSkillId === s.id ? 'active' : ''}`}
                    onClick={() => handleSelectSkill(s.id)}
                  >
                    <div className="agent-skills-item-name">{s.name}</div>
                    <div className="agent-skills-item-desc">{s.description}</div>
                    <div className="agent-skills-item-meta">
                      <span>{s.file_count} {s.file_count === 1 ? 'file' : 'files'}</span>
                      <span>{s.task_count} {s.task_count === 1 ? 'task' : 'tasks'}</span>
                      {s.owner_agent && <span className="agent-skills-pill">agent: {s.owner_agent}</span>}
                      {s.license && <span className="agent-skills-pill">{s.license}</span>}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Right Skill Detail / Editor */}
          <div className="agent-skills-detail">
            {detailLoading && !selectedSkill ? (
              <div className="agent-skills-empty">Loading skill...</div>
            ) : !selectedSkill ? (
              <div className="agent-skills-empty">
                Select a skill from the registry or create a new one.
              </div>
            ) : (
              <>
                <div className="agent-skills-detail-header">
                  <div className="agent-skills-detail-title">
                    <h3>{selectedSkill.name}</h3>
                    {selectedSkill.owner_agent && (
                      <span className="agent-skills-pill" title="Owning agent">
                        agent: {selectedSkill.owner_agent}
                      </span>
                    )}
                    <div className="agent-skills-mode-tabs">
                      <button
                        type="button"
                        className={detailMode === 'view' ? 'active' : ''}
                        onClick={() => setDetailMode('view')}
                      >
                        View
                      </button>
                      <button
                        type="button"
                        className={detailMode === 'edit-form' ? 'active' : ''}
                        onClick={() => {
                          setEditForm(skillToForm(selectedSkill))
                          setSkillFormError(null)
                          setDetailMode('edit-form')
                        }}
                      >
                        Edit Form
                      </button>
                      <button
                        type="button"
                        className={detailMode === 'edit-md' ? 'active' : ''}
                        onClick={() => {
                          setEditRawMd(selectedSkill.skill_md || '')
                          setMdValidation(null)
                          setSkillFormError(null)
                          setDetailMode('edit-md')
                        }}
                      >
                        Edit SKILL.md
                      </button>
                      <button
                        type="button"
                        className={detailMode === 'files' ? 'active' : ''}
                        onClick={() => {
                          setFileError(null)
                          setDetailMode('files')
                        }}
                      >
                        Files ({(selectedSkill.files || []).length})
                      </button>
                    </div>
                  </div>
                  <div className="agent-skills-detail-actions">
                    <button type="button" className="agent-skills-mini-btn" onClick={handleCopySkillMd}>
                      {copiedMd ? 'Copied!' : 'Copy SKILL.md'}
                    </button>
                    <a
                      href={`/api/agent-skills/${encodeURIComponent(selectedSkill.name)}/export.zip`}
                      className="agent-skills-mini-btn"
                      download={`${selectedSkill.name}.zip`}
                    >
                      Download .zip
                    </a>
                    <button
                      type="button"
                      className="agent-skills-mini-btn danger"
                      onClick={handleDeleteSkill}
                    >
                      Delete
                    </button>
                  </div>
                </div>

                {/* VIEW MODE */}
                {detailMode === 'view' && (
                  <div className="agent-skills-detail-scroll">
                    <div className="agent-skills-spec-card">
                      <p className="agent-skills-description">{selectedSkill.description}</p>
                      <div className="agent-skills-spec-grid">
                        <div>
                          <span className="agent-skills-spec-label">Pull URL</span>
                          <code className="agent-skills-pull-url">
                            /api/agent-skills/{selectedSkill.name}/SKILL.md
                          </code>
                        </div>
                        {selectedSkill.license && (
                          <div>
                            <span className="agent-skills-spec-label">License</span>
                            <span>{selectedSkill.license}</span>
                          </div>
                        )}
                        {selectedSkill.compatibility && (
                          <div>
                            <span className="agent-skills-spec-label">Compatibility</span>
                            <span>{selectedSkill.compatibility}</span>
                          </div>
                        )}
                        {selectedSkill.allowed_tools && (
                          <div>
                            <span className="agent-skills-spec-label">Allowed Tools</span>
                            <code>{selectedSkill.allowed_tools}</code>
                          </div>
                        )}
                        {selectedSkill.metadata && Object.keys(selectedSkill.metadata).length > 0 && (
                          <div>
                            <span className="agent-skills-spec-label">Metadata</span>
                            <div className="agent-skills-meta-pills">
                              {Object.entries(selectedSkill.metadata).map(([k, v]) => (
                                <span key={k} className="agent-skills-pill">
                                  {k}: {v}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                        {collections.length > 0 && (
                          <div>
                            <span className="agent-skills-spec-label">Collections</span>
                            <div className="agent-skills-meta-pills">
                              {collections.map((c) => {
                                const isMember = (selectedSkill.collection_ids || []).includes(c.id)
                                return (
                                  <button
                                    key={c.id}
                                    type="button"
                                    className={`agent-skills-coll-chip ${isMember ? 'active' : ''}`}
                                    onClick={() =>
                                      handleToggleSkillCollection(selectedSkill.id, c.id, isMember)
                                    }
                                    title={
                                      isMember
                                        ? `Remove from ${c.name}`
                                        : `Add to ${c.name}`
                                    }
                                  >
                                    {isMember ? '✓ ' : '+ '}
                                    {c.name}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Bundled Files Quick Links */}
                    {(selectedSkill.files || []).length > 0 && (
                      <div className="agent-skills-section">
                        <div className="agent-skills-section-head">
                          <h4>Bundled Files</h4>
                          <button
                            type="button"
                            className="agent-skills-mini-btn"
                            onClick={() => setDetailMode('files')}
                          >
                            Manage Files
                          </button>
                        </div>
                        <div className="agent-skills-file-chips">
                          {selectedSkill.files.map((f) => (
                            <button
                              key={f.path}
                              type="button"
                              className="agent-skills-file-chip"
                              onClick={() => {
                                handleSelectFile(f)
                                setDetailMode('files')
                              }}
                            >
                              {f.path}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Instructions Body / Raw SKILL.md */}
                    <div className="agent-skills-section">
                      <div className="agent-skills-section-head">
                        <h4>{showRawMdInView ? 'Raw SKILL.md' : 'Instructions'}</h4>
                        <button
                          type="button"
                          className="agent-skills-mini-btn"
                          onClick={() => setShowRawMdInView((v) => !v)}
                        >
                          {showRawMdInView ? 'Rendered View' : 'View Raw SKILL.md'}
                        </button>
                      </div>
                      {showRawMdInView ? (
                        <pre className="agent-skills-raw-pre">{selectedSkill.skill_md}</pre>
                      ) : selectedSkill.body?.trim() ? (
                        <div className="agent-skills-markdown">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {selectedSkill.body}
                          </ReactMarkdown>
                        </div>
                      ) : (
                        <div className="agent-skills-muted">No instructions body yet.</div>
                      )}
                    </div>

                    {/* Assigned Tasks */}
                    <div className="agent-skills-section">
                      <div className="agent-skills-section-head">
                        <h4>Assigned Tasks ({(selectedSkill.tasks || []).length})</h4>
                        <div className="agent-skills-inline-controls">
                          {unassignedOrOtherTasks.length > 0 && (
                            <select
                              className="agent-skills-select"
                              value=""
                              onChange={(e) => {
                                const tid = Number(e.target.value)
                                if (tid) handleQuickUpdateTask(tid, { skill_id: selectedSkill.id })
                              }}
                            >
                              <option value="">Assign existing task...</option>
                              {unassignedOrOtherTasks.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.title} {t.skill_name ? `(from ${t.skill_name})` : '(unassigned)'}
                                </option>
                              ))}
                            </select>
                          )}
                          <button
                            type="button"
                            className="agent-skills-mini-btn primary"
                            onClick={() => openCreateTaskModal(selectedSkill.id)}
                          >
                            + Add Task
                          </button>
                        </div>
                      </div>

                      {(selectedSkill.tasks || []).length === 0 ? (
                        <div className="agent-skills-muted">
                          No tasks assigned to this skill yet.
                        </div>
                      ) : (
                        <div className="agent-skills-assigned-list">
                          {selectedSkill.tasks.map((t) => (
                            <div key={t.id} className="agent-skills-task-card">
                              <div className="agent-skills-task-card-main">
                                <div className="agent-skills-task-card-title">
                                  <span>{t.title}</span>
                                  {t.linked_task_type && (
                                    <span className="agent-skills-pill">
                                      {t.linked_task_type === 'agent_task' ? 'Agent Task' : 'Python Task'}
                                      {t.linked_task_title ? `: ${t.linked_task_title}` : ` #${t.linked_task_id}`}
                                    </span>
                                  )}
                                </div>
                                {t.description && (
                                  <div className="agent-skills-task-card-desc">{t.description}</div>
                                )}
                              </div>
                              <div className="agent-skills-task-card-actions">
                                <select
                                  className={`agent-skills-status-select status-${t.status}`}
                                  value={t.status}
                                  onChange={(e) =>
                                    handleQuickUpdateTask(t.id, { status: e.target.value })
                                  }
                                >
                                  {Object.entries(TASK_STATUS_LABELS).map(([k, lbl]) => (
                                    <option key={k} value={k}>{lbl}</option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="agent-skills-mini-btn"
                                  onClick={() => openEditTaskModal(t)}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  className="agent-skills-mini-btn"
                                  onClick={() => handleQuickUpdateTask(t.id, { skill_id: null })}
                                  title="Unassign from this skill"
                                >
                                  Unassign
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* EDIT FORM MODE */}
                {detailMode === 'edit-form' && (
                  <form className="agent-skills-edit-form" onSubmit={handleSaveSkillForm}>
                    {skillFormError && (
                      <div className="agent-skills-form-error">{skillFormError}</div>
                    )}
                    <div className="agent-skills-form-grid">
                      <label>
                        <span>Name * (lowercase letters, digits, hyphens; 1–64 chars)</span>
                        <input
                          type="text"
                          required
                          value={editForm.name}
                          onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                          placeholder="e.g. pdf-processing"
                        />
                      </label>
                      <label>
                        <span>License (optional)</span>
                        <input
                          type="text"
                          value={editForm.license}
                          onChange={(e) => setEditForm({ ...editForm, license: e.target.value })}
                          placeholder="e.g. Apache-2.0"
                        />
                      </label>
                    </div>
                    <label>
                      <span>Description * (what the skill does &amp; when to use it; max 1024 chars)</span>
                      <textarea
                        rows={3}
                        required
                        value={editForm.description}
                        onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                      />
                    </label>
                    <div className="agent-skills-form-grid">
                      <label>
                        <span>Compatibility (optional, max 500 chars)</span>
                        <input
                          type="text"
                          value={editForm.compatibility}
                          onChange={(e) => setEditForm({ ...editForm, compatibility: e.target.value })}
                          placeholder="e.g. Requires git, docker, python 3.12+"
                        />
                      </label>
                      <label>
                        <span>Allowed Tools (optional, space-separated)</span>
                        <input
                          type="text"
                          value={editForm.allowed_tools}
                          onChange={(e) => setEditForm({ ...editForm, allowed_tools: e.target.value })}
                          placeholder="e.g. Bash(git:*) Read"
                        />
                      </label>
                    </div>

                    {renderMetadataRowsEditor(editForm.metadataRows, (rows) =>
                      setEditForm({ ...editForm, metadataRows: rows })
                    )}

                    <label className="agent-skills-body-label">
                      <span>Instructions Body (Markdown)</span>
                      <textarea
                        className="agent-skills-code-textarea"
                        rows={14}
                        value={editForm.body}
                        onChange={(e) => setEditForm({ ...editForm, body: e.target.value })}
                        placeholder="# Instructions&#10;Write step-by-step instructions for agents..."
                      />
                    </label>

                    <div className="agent-skills-form-actions">
                      <button
                        type="button"
                        className="agent-skills-btn"
                        onClick={() => setDetailMode('view')}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="agent-skills-btn primary"
                        disabled={savingSkill}
                      >
                        {savingSkill ? 'Saving...' : 'Save Skill'}
                      </button>
                    </div>
                  </form>
                )}

                {/* EDIT RAW SKILL.md MODE */}
                {detailMode === 'edit-md' && (
                  <div className="agent-skills-raw-editor">
                    {skillFormError && (
                      <div className="agent-skills-form-error">{skillFormError}</div>
                    )}
                    {mdValidation && (
                      <div
                        className={`agent-skills-validation-msg ${
                          mdValidation.valid ? 'valid' : 'invalid'
                        }`}
                      >
                        {mdValidation.valid
                          ? 'Valid agentskills.io SKILL.md format'
                          : `Spec error: ${mdValidation.error}`}
                      </div>
                    )}
                    <textarea
                      className="agent-skills-code-textarea full"
                      value={editRawMd}
                      onChange={(e) => {
                        setEditRawMd(e.target.value)
                        setMdValidation(null)
                      }}
                      spellCheck={false}
                    />
                    <div className="agent-skills-form-actions">
                      <button
                        type="button"
                        className="agent-skills-btn"
                        onClick={handleValidateRawMd}
                      >
                        Validate Spec
                      </button>
                      <button
                        type="button"
                        className="agent-skills-btn"
                        onClick={() => setDetailMode('view')}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="agent-skills-btn primary"
                        disabled={savingSkill}
                        onClick={handleSaveRawMd}
                      >
                        {savingSkill ? 'Saving...' : 'Save SKILL.md'}
                      </button>
                    </div>
                  </div>
                )}

                {/* FILES MODE */}
                {detailMode === 'files' && (
                  <div className="agent-skills-files-pane">
                    <div className="agent-skills-files-sidebar">
                      <form className="agent-skills-add-file-form" onSubmit={handleAddFile}>
                        <div className="agent-skills-prefix-row">
                          <button
                            type="button"
                            className="agent-skills-mini-btn"
                            onClick={() => setNewFilePath('scripts/')}
                          >
                            scripts/
                          </button>
                          <button
                            type="button"
                            className="agent-skills-mini-btn"
                            onClick={() => setNewFilePath('references/')}
                          >
                            references/
                          </button>
                          <button
                            type="button"
                            className="agent-skills-mini-btn"
                            onClick={() => setNewFilePath('assets/')}
                          >
                            assets/
                          </button>
                        </div>
                        <div className="agent-skills-add-file-row">
                          <input
                            type="text"
                            placeholder="scripts/run.py"
                            value={newFilePath}
                            onChange={(e) => setNewFilePath(e.target.value)}
                          />
                          <button
                            type="submit"
                            className="agent-skills-mini-btn primary"
                            disabled={savingFile || !newFilePath.trim()}
                          >
                            Add
                          </button>
                        </div>
                      </form>

                      <div className="agent-skills-files-list">
                        {(selectedSkill.files || []).length === 0 ? (
                          <div className="agent-skills-muted" style={{ padding: 12 }}>
                            No bundled files yet. Add files under <code>scripts/</code>,{' '}
                            <code>references/</code>, or <code>assets/</code>.
                          </div>
                        ) : (
                          selectedSkill.files.map((f) => (
                            <div
                              key={f.path}
                              className={`agent-skills-file-row ${
                                selectedFilePath === f.path ? 'active' : ''
                              }`}
                            >
                              <button
                                type="button"
                                className="agent-skills-file-select"
                                onClick={() => handleSelectFile(f)}
                              >
                                {f.path}
                              </button>
                              <button
                                type="button"
                                className="agent-skills-mini-btn danger"
                                onClick={() => handleDeleteFile(f.path)}
                                title="Delete file"
                              >
                                ×
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="agent-skills-file-editor">
                      {fileError && <div className="agent-skills-form-error">{fileError}</div>}
                      {selectedFilePath ? (
                        <>
                          <div className="agent-skills-file-editor-head">
                            <code>
                              {selectedSkill.name}/{selectedFilePath}
                            </code>
                            <button
                              type="button"
                              className="agent-skills-btn primary"
                              disabled={savingFile}
                              onClick={handleSaveFile}
                            >
                              {savingFile ? 'Saving...' : 'Save File'}
                            </button>
                          </div>
                          <textarea
                            className="agent-skills-code-textarea full"
                            value={fileContentDraft}
                            onChange={(e) => setFileContentDraft(e.target.value)}
                            spellCheck={false}
                          />
                        </>
                      ) : (
                        <div className="agent-skills-empty">
                          Select or add a file on the left to edit its contents.
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        /* TASKS VIEW */
        <div className="agent-skills-tasks-view">
          <div className="agent-skills-tasks-toolbar">
            <div className="agent-skills-inline-controls">
              <label className="agent-skills-filter-label">
                <span>Skill</span>
                <select
                  className="agent-skills-select"
                  value={taskSkillFilter}
                  onChange={(e) => setTaskSkillFilter(e.target.value)}
                >
                  <option value="all">All Skills</option>
                  <option value="unassigned">Unassigned Only</option>
                  {skills.map((s) => (
                    <option key={s.id} value={String(s.id)}>{s.name}</option>
                  ))}
                </select>
              </label>

              <label className="agent-skills-filter-label">
                <span>Status</span>
                <select
                  className="agent-skills-select"
                  value={taskStatusFilter}
                  onChange={(e) => setTaskStatusFilter(e.target.value)}
                >
                  <option value="all">All Statuses</option>
                  {Object.entries(TASK_STATUS_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
              </label>
            </div>

            <button
              type="button"
              className="agent-skills-btn primary"
              onClick={() =>
                openCreateTaskModal(
                  taskSkillFilter !== 'all' && taskSkillFilter !== 'unassigned'
                    ? taskSkillFilter
                    : ''
                )
              }
            >
              + Create Task
            </button>
          </div>

          <div className="agent-tasks-table-wrap">
            {tasksLoading && tasks.length === 0 ? (
              <div className="agent-skills-empty">Loading tasks...</div>
            ) : filteredTasks.length === 0 ? (
              <div className="agent-skills-empty">
                No tasks match the current filter. Create a task and assign it to any skill.
              </div>
            ) : (
              <table className="agent-tasks-table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Assigned Skill</th>
                    <th>Linked Astro Task</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTasks.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <div className="agent-skills-task-table-title">{t.title}</div>
                        {t.description && (
                          <div className="agent-skills-task-table-desc">{t.description}</div>
                        )}
                      </td>
                      <td>
                        <select
                          className="agent-skills-select"
                          value={t.skill_id != null ? String(t.skill_id) : ''}
                          onChange={(e) =>
                            handleQuickUpdateTask(t.id, {
                              skill_id: e.target.value ? Number(e.target.value) : null,
                            })
                          }
                        >
                          <option value="">Unassigned</option>
                          {skills.map((s) => (
                            <option key={s.id} value={String(s.id)}>{s.name}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        {t.linked_task_type ? (
                          <span className="agent-skills-pill">
                            {t.linked_task_type === 'agent_task' ? 'Agent Task' : 'Python Task'}
                            {t.linked_task_title ? `: ${t.linked_task_title}` : ` #${t.linked_task_id}`}
                          </span>
                        ) : (
                          <span className="agent-skills-muted">—</span>
                        )}
                      </td>
                      <td>
                        <select
                          className={`agent-skills-status-select status-${t.status}`}
                          value={t.status}
                          onChange={(e) =>
                            handleQuickUpdateTask(t.id, { status: e.target.value })
                          }
                        >
                          {Object.entries(TASK_STATUS_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>{lbl}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <div className="agent-tasks-actions">
                          <button
                            type="button"
                            className="agent-tasks-edit-btn"
                            onClick={() => openEditTaskModal(t)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="agent-tasks-del-btn"
                            onClick={() => handleDeleteTask(t.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* NEW SKILL MODAL */}
      {newSkillModalOpen && (
        <div className="br-modal" onClick={() => setNewSkillModalOpen(false)}>
          <div
            className="br-modal-content agent-skills-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="agent-skills-modal-head">
              <h2>New Agent Skill</h2>
              <div className="agent-skills-mode-tabs">
                <button
                  type="button"
                  className={newSkillTab === 'form' ? 'active' : ''}
                  onClick={() => setNewSkillTab('form')}
                >
                  Structured Form
                </button>
                <button
                  type="button"
                  className={newSkillTab === 'md' ? 'active' : ''}
                  onClick={() => setNewSkillTab('md')}
                >
                  Raw SKILL.md
                </button>
              </div>
            </div>

            {newSkillError && <div className="agent-skills-form-error">{newSkillError}</div>}

            <form className="agent-skills-modal-form" onSubmit={handleCreateSkill}>
              <label>
                <span>Agent (owner)</span>
                <select
                  value={skillAgentSlug}
                  onChange={(e) => setSkillAgentSlug(e.target.value)}
                >
                  {agents.map((a) => (
                    <option key={a.slug} value={a.slug}>
                      {a.name} ({a.slug})
                    </option>
                  ))}
                </select>
              </label>
              {newSkillTab === 'form' ? (
                <>
                  <div className="agent-skills-form-grid">
                    <label>
                      <span>Name * (lowercase, hyphens only)</span>
                      <input
                        type="text"
                        required
                        value={newSkillForm.name}
                        onChange={(e) =>
                          setNewSkillForm({ ...newSkillForm, name: e.target.value })
                        }
                        placeholder="e.g. code-review"
                      />
                    </label>
                    <label>
                      <span>License (optional)</span>
                      <input
                        type="text"
                        value={newSkillForm.license}
                        onChange={(e) =>
                          setNewSkillForm({ ...newSkillForm, license: e.target.value })
                        }
                        placeholder="e.g. Apache-2.0"
                      />
                    </label>
                  </div>
                  <label>
                    <span>Description *</span>
                    <textarea
                      rows={2}
                      required
                      value={newSkillForm.description}
                      onChange={(e) =>
                        setNewSkillForm({ ...newSkillForm, description: e.target.value })
                      }
                      placeholder="Describe what this skill does and when agents should activate it."
                    />
                  </label>
                  <div className="agent-skills-form-grid">
                    <label>
                      <span>Compatibility (optional)</span>
                      <input
                        type="text"
                        value={newSkillForm.compatibility}
                        onChange={(e) =>
                          setNewSkillForm({ ...newSkillForm, compatibility: e.target.value })
                        }
                        placeholder="e.g. Requires Python 3.12+"
                      />
                    </label>
                    <label>
                      <span>Allowed Tools (optional)</span>
                      <input
                        type="text"
                        value={newSkillForm.allowed_tools}
                        onChange={(e) =>
                          setNewSkillForm({ ...newSkillForm, allowed_tools: e.target.value })
                        }
                        placeholder="e.g. Bash(git:*) Read"
                      />
                    </label>
                  </div>
                  {renderMetadataRowsEditor(newSkillForm.metadataRows, (rows) =>
                    setNewSkillForm({ ...newSkillForm, metadataRows: rows })
                  )}
                  <label>
                    <span>Instructions (Markdown)</span>
                    <textarea
                      className="agent-skills-code-textarea"
                      rows={8}
                      value={newSkillForm.body}
                      onChange={(e) =>
                        setNewSkillForm({ ...newSkillForm, body: e.target.value })
                      }
                    />
                  </label>
                </>
              ) : (
                <label>
                  <span>SKILL.md (YAML frontmatter + Markdown body)</span>
                  <textarea
                    className="agent-skills-code-textarea"
                    rows={16}
                    value={newSkillMd}
                    onChange={(e) => setNewSkillMd(e.target.value)}
                    spellCheck={false}
                  />
                </label>
              )}

              <div className="agent-skills-form-actions">
                <button
                  type="button"
                  className="agent-skills-btn"
                  onClick={() => setNewSkillModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="agent-skills-btn primary"
                  disabled={creatingSkill}
                >
                  {creatingSkill ? 'Creating...' : 'Create Skill'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* IMPORT SKILL.MD MODAL */}
      {importMdOpen && (
        <div className="br-modal" onClick={() => setImportMdOpen(false)}>
          <div
            className="br-modal-content agent-skills-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="agent-skills-modal-head">
              <h2>Import SKILL.md</h2>
              <button
                type="button"
                className="agent-skills-mini-btn"
                onClick={() => mdFileInputRef.current?.click()}
              >
                Load from File...
              </button>
            </div>
            {importMdError && <div className="agent-skills-form-error">{importMdError}</div>}
            <form className="agent-skills-modal-form" onSubmit={handleImportMd}>
              <label>
                <span>Agent (owner)</span>
                <select
                  value={skillAgentSlug}
                  onChange={(e) => setSkillAgentSlug(e.target.value)}
                >
                  {agents.map((a) => (
                    <option key={a.slug} value={a.slug}>
                      {a.name} ({a.slug})
                    </option>
                  ))}
                </select>
              </label>
              <textarea
                className="agent-skills-code-textarea"
                rows={15}
                placeholder="Paste SKILL.md contents with YAML frontmatter..."
                value={importMdText}
                onChange={(e) => setImportMdText(e.target.value)}
                spellCheck={false}
              />
              <label className="agent-skills-checkbox-row">
                <input
                  type="checkbox"
                  checked={importMdOverwrite}
                  onChange={(e) => setImportMdOverwrite(e.target.checked)}
                />
                <span>Update existing skill if name already exists</span>
              </label>
              <div className="agent-skills-form-actions">
                <button
                  type="button"
                  className="agent-skills-btn"
                  onClick={() => setImportMdOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="agent-skills-btn primary"
                  disabled={importingMd || !importMdText.trim()}
                >
                  {importingMd ? 'Importing...' : 'Import Skill'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE / EDIT TASK MODAL */}
      {taskModalOpen && (
        <div className="br-modal" onClick={() => setTaskModalOpen(false)}>
          <div
            className="br-modal-content agent-skills-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="agent-skills-modal-head">
              <h2>{editingTaskId ? 'Edit Task' : 'New Skill Task'}</h2>
            </div>
            {taskFormError && <div className="agent-skills-form-error">{taskFormError}</div>}
            <form className="agent-skills-modal-form" onSubmit={handleSaveTask}>
              <label>
                <span>Title *</span>
                <input
                  type="text"
                  required
                  value={taskForm.title}
                  onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })}
                  placeholder="e.g. Add error handling to extraction script"
                />
              </label>
              <label>
                <span>Description / Instructions</span>
                <textarea
                  rows={4}
                  value={taskForm.description}
                  onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })}
                  placeholder="Optional details or instructions for this task..."
                />
              </label>
              <div className="agent-skills-form-grid">
                <label>
                  <span>Assign to Skill</span>
                  <select
                    value={taskForm.skill_id}
                    onChange={(e) => setTaskForm({ ...taskForm, skill_id: e.target.value })}
                  >
                    <option value="">Unassigned</option>
                    {skills.map((s) => (
                      <option key={s.id} value={String(s.id)}>{s.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Status</span>
                  <select
                    value={taskForm.status}
                    onChange={(e) => setTaskForm({ ...taskForm, status: e.target.value })}
                  >
                    {Object.entries(TASK_STATUS_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>{lbl}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="agent-skills-form-grid">
                <label>
                  <span>Link to Existing Astro Task (optional)</span>
                  <select
                    value={taskForm.linked_task_type}
                    onChange={(e) =>
                      setTaskForm({
                        ...taskForm,
                        linked_task_type: e.target.value,
                        linked_task_id: '',
                      })
                    }
                  >
                    <option value="">None</option>
                    <option value="agent_task">Agent Task</option>
                    <option value="python_task">Python Task</option>
                  </select>
                </label>
                {taskForm.linked_task_type && (
                  <label>
                    <span>
                      Select {taskForm.linked_task_type === 'agent_task' ? 'Agent Task' : 'Python Task'}
                    </span>
                    <select
                      required
                      value={taskForm.linked_task_id}
                      onChange={(e) =>
                        setTaskForm({ ...taskForm, linked_task_id: e.target.value })
                      }
                    >
                      <option value="">Choose task...</option>
                      {(taskForm.linked_task_type === 'agent_task'
                        ? astroAgentTasks
                        : astroPythonTasks
                      ).map((at) => (
                        <option key={at.id} value={String(at.id)}>
                          {at.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <div className="agent-skills-form-actions">
                <button
                  type="button"
                  className="agent-skills-btn"
                  onClick={() => setTaskModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="agent-skills-btn primary"
                  disabled={savingTask}
                >
                  {savingTask ? 'Saving...' : editingTaskId ? 'Save Task' : 'Create Task'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* CONNECT HERMES MODAL */}
      {hermesModalOpen && (
        <div className="br-modal" onClick={() => setHermesModalOpen(false)}>
          <div
            className="br-modal-content agent-skills-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="agent-skills-modal-head">
              <h2>Connect Hermes</h2>
              <button
                type="button"
                className="agent-skills-mini-btn"
                onClick={() => setHermesModalOpen(false)}
              >
                ×
              </button>
            </div>
            <p className="agent-skills-muted" style={{ marginTop: 0 }}>
              Run this command on your Hermes VM as the Hermes user to sync existing and future
              skills two-way with the selected collection. Skills on this VM are owned by the
              selected agent.
            </p>

            {hermesError && <div className="agent-skills-form-error">{hermesError}</div>}

            <div className="agent-skills-modal-form">
              <label>
                <span>Agent (owner of this VM's skills)</span>
                <select
                  value={hermesAgentSlug}
                  onChange={(e) => {
                    setHermesAgentSlug(e.target.value)
                    setCopiedCommand(false)
                  }}
                >
                  {agents.map((a) => (
                    <option key={a.slug} value={a.slug}>
                      {a.name} ({a.slug})
                    </option>
                  ))}
                </select>
              </label>

              <form className="agent-skills-new-coll-row" onSubmit={handleCreateAgent}>
                <input
                  type="text"
                  placeholder="Or create a new agent (e.g. hermes-main)..."
                  value={newAgentSlug}
                  onChange={(e) => setNewAgentSlug(e.target.value)}
                />
                <button
                  type="submit"
                  className="agent-skills-btn"
                  disabled={creatingAgent || !newAgentSlug.trim()}
                >
                  {creatingAgent ? 'Creating...' : 'Create'}
                </button>
              </form>

              <label>
                <span>Collection</span>
                <select
                  value={hermesCollectionId}
                  onChange={(e) => {
                    setHermesCollectionId(e.target.value)
                    setCopiedCommand(false)
                  }}
                >
                  {collections.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name} ({c.skill_count} {c.skill_count === 1 ? 'skill' : 'skills'})
                    </option>
                  ))}
                </select>
              </label>

              <form className="agent-skills-new-coll-row" onSubmit={handleCreateCollection}>
                <input
                  type="text"
                  placeholder="Or create a new collection..."
                  value={newCollectionName}
                  onChange={(e) => setNewCollectionName(e.target.value)}
                />
                <button
                  type="submit"
                  className="agent-skills-btn"
                  disabled={creatingCollection || !newCollectionName.trim()}
                >
                  {creatingCollection ? 'Creating...' : 'Create'}
                </button>
              </form>

              <label>
                <span>Install &amp; Sync Command</span>
                <pre className="agent-skills-cmd-box">{hermesCommand || 'Select a collection to generate command.'}</pre>
              </label>

              {hermesAuthEnabled && (
                <p className="agent-skills-muted" style={{ margin: 0 }}>
                  API key authentication is enabled on this Astro instance. The installer will
                  prompt for your API key in the terminal without placing it in the command.
                </p>
              )}

              <div className="agent-skills-form-actions">
                <button
                  type="button"
                  className="agent-skills-btn"
                  onClick={() => setHermesModalOpen(false)}
                >
                  Close
                </button>
                <button
                  type="button"
                  className="agent-skills-btn primary"
                  disabled={!hermesCommand}
                  onClick={handleCopyHermesCommand}
                >
                  {copiedCommand ? 'Copied!' : 'Copy command'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
