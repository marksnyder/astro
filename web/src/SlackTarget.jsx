import { useState, useEffect } from 'react'

export function useSlackTargets() {
  const [slackChannels, setSlackChannels] = useState([])
  const [slackUsers, setSlackUsers] = useState([])
  const [defaultChannelId, setDefaultChannelId] = useState('')
  useEffect(() => {
    fetch('/api/settings/slack_default_channel_id')
      .then((r) => r.json())
      .then((cfg) => { if (cfg.value) setDefaultChannelId(cfg.value) })
      .catch(() => {})
    fetch('/api/slack/channels')
      .then(async (r) => (r.ok ? r.json() : []))
      .then((list) => setSlackChannels(Array.isArray(list) ? list : []))
      .catch(() => setSlackChannels([]))
    fetch('/api/slack/users')
      .then(async (r) => (r.ok ? r.json() : []))
      .then((list) => setSlackUsers(Array.isArray(list) ? list : []))
      .catch(() => setSlackUsers([]))
  }, [])
  return { slackChannels, slackUsers, defaultChannelId }
}

export function SlackTarget({ form, setForm, slackChannels, slackUsers, multiple = false, userLabel = 'Mention user' }) {
  const labels = multiple ? new Map(slackUsers.map(u => [u.id, u.label])) : null
  return (
    <>
      <label className="agent-task-label">
        Slack channel
        {slackChannels.length > 0 ? (
          <select
            className="prompt-form-input"
            value={form.channel}
            onChange={(e) => setForm((f) => ({ ...f, channel: e.target.value }))}
          >
            <option value="">Select a channel…</option>
            {slackChannels.map((ch) => (
              <option key={ch.id} value={ch.id}>{ch.label}</option>
            ))}
          </select>
        ) : (
          <input
            className="prompt-form-input"
            value={form.channel}
            onChange={(e) => setForm((f) => ({ ...f, channel: e.target.value }))}
            placeholder="Slack channel ID"
          />
        )}
        {slackChannels.length === 0 && (
          <span className="agent-task-cron-hint">
            Configure Slack in Settings, or paste a channel ID (open channel → copy channel ID).
          </span>
        )}
      </label>
      {multiple ? (
        <div className="agent-task-label" role="group" aria-label="Mention users">
          Mention users
          {slackUsers.length ? (
            <div style={{ maxHeight: '9rem', overflowY: 'auto' }}>
              {[...new Set([...labels.keys(), ...form.slack_user_ids])].map(id => (
                <label key={id} style={{ display: 'block' }}>
                  <input type="checkbox" checked={form.slack_user_ids.includes(id)}
                    onChange={({ target: { checked } }) => setForm(f => ({ ...f,
                      slack_user_ids: checked ? [...f.slack_user_ids, id] : f.slack_user_ids.filter(x => x !== id),
                    }))} /> {labels.get(id) || id}
                </label>
              ))}
            </div>
          ) : (
            <input className="prompt-form-input" aria-label="Slack user IDs" placeholder="Comma-separated Slack user IDs"
              value={form.slack_user_ids.join(',')}
              onChange={({ target: { value } }) => setForm(f => ({ ...f, slack_user_ids: value ? value.split(',') : [] }))} />
          )}
        </div>
      ) : (
        <label className="agent-task-label">
          {userLabel}
          {slackUsers.length > 0 ? (
            <select
              className="prompt-form-input"
              value={form.slack_user_id}
              onChange={(e) => setForm((f) => ({ ...f, slack_user_id: e.target.value }))}
            >
              <option value="">Select a user…</option>
              {slackUsers.map((u) => (
                <option key={u.id} value={u.id}>{u.label}</option>
              ))}
            </select>
          ) : (
            <input
              className="prompt-form-input"
              value={form.slack_user_id}
              onChange={(e) => setForm((f) => ({ ...f, slack_user_id: e.target.value }))}
              placeholder="Slack user ID (U…)"
            />
          )}
          {slackUsers.length === 0 && (
            <span className="agent-task-cron-hint">
              Configure Slack in Settings so users can be listed, or paste a user ID (profile → copy member ID).
            </span>
          )}
        </label>
      )}
    </>
  )
}
