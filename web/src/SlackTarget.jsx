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

export function SlackTarget({ form, setForm, slackChannels, slackUsers, userLabel = 'Mention user' }) {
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
    </>
  )
}
