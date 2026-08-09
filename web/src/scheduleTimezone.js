/**
 * Wall-clock helpers for the schedule timezone setting.
 * datetime-local values are treated as wall time in `timeZone` (IANA name).
 */

function pad2(n) {
  return String(n).padStart(2, '0')
}

function partsInTimeZone(date, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const map = {}
  for (const p of dtf.formatToParts(date)) {
    if (p.type !== 'literal') map[p.type] = p.value
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
  }
}

/**
 * Convert a datetime-local wall string in `timeZone` to a UTC ISO string.
 * @param {string} wallLocal "YYYY-MM-DDTHH:mm"
 * @param {string} timeZone IANA timezone
 * @returns {string|null}
 */
export function wallTimeInTzToIso(wallLocal, timeZone) {
  if (!wallLocal) return null
  const tz = (timeZone || 'UTC').trim() || 'UTC'
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(wallLocal)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])

  // Guess: treat wall components as UTC, then correct by the TZ offset at that instant.
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0)
  for (let i = 0; i < 3; i++) {
    const parts = partsInTimeZone(new Date(utc), tz)
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
    const target = Date.UTC(year, month - 1, day, hour, minute, 0)
    const diff = asUtc - target
    if (diff === 0) break
    utc -= diff
  }
  return new Date(utc).toISOString()
}

/**
 * Convert a UTC ISO timestamp to a datetime-local wall string in `timeZone`.
 * @param {string} iso
 * @param {string} timeZone
 * @returns {string}
 */
export function isoToWallTimeInTz(iso, timeZone) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const tz = (timeZone || 'UTC').trim() || 'UTC'
  const p = partsInTimeZone(d, tz)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`
}

/**
 * Format an ISO timestamp for display in the schedule timezone.
 * @param {string|null|undefined} iso
 * @param {string} timeZone
 */
export function formatInTimeZone(iso, timeZone) {
  if (!iso) return '—'
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return '—'
    const tz = (timeZone || 'UTC').trim() || 'UTC'
    return new Intl.DateTimeFormat(undefined, {
      timeZone: tz,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(d)
  } catch {
    return '—'
  }
}
