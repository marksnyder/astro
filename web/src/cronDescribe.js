/**
 * Human-readable descriptions for standard 5-field cron expressions
 * (minute hour day-of-month month day-of-week).
 */

const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = [
  '', 'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatClock(hour, minute) {
  const h = Number(hour)
  const m = Number(minute)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null
  const ampm = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 || 12
  return m === 0 ? `${h12}:00 ${ampm}` : `${h12}:${pad2(m)} ${ampm}`
}

function parseList(field, min, max) {
  if (field === '*') return null
  const out = []
  for (const part of field.split(',')) {
    if (part.includes('-')) {
      const [a, b] = part.split('-').map(Number)
      if (!Number.isFinite(a) || !Number.isFinite(b) || a > b) return undefined
      for (let i = a; i <= b; i++) {
        if (i < min || i > max) return undefined
        out.push(i)
      }
    } else {
      const n = Number(part)
      if (!Number.isFinite(n) || n < min || n > max) return undefined
      out.push(n)
    }
  }
  return out
}

function parseStep(field, min, max) {
  const m = /^\*\/(\d+)$/.exec(field)
  if (!m) return null
  const step = Number(m[1])
  if (!Number.isFinite(step) || step < 1 || step > max) return null
  return step
}

function joinNames(names) {
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
}

function describeDow(field) {
  if (field === '*') return null
  if (field === '1-5') return 'weekdays (Monday–Friday)'
  if (field === '0,6' || field === '6,0') return 'weekends'
  const vals = parseList(field, 0, 7)
  if (!vals) return field === '*' ? null : undefined
  // cron often allows 7 as Sunday
  const normalized = vals.map((d) => (d === 7 ? 0 : d))
  const unique = [...new Set(normalized)].sort((a, b) => a - b)
  if (unique.length === 5 && unique.join(',') === '1,2,3,4,5') return 'weekdays (Monday–Friday)'
  if (unique.length === 2 && unique[0] === 0 && unique[1] === 6) return 'weekends'
  return joinNames(unique.map((d) => DOW[d]))
}

function describeDom(field) {
  if (field === '*') return null
  const vals = parseList(field, 1, 31)
  if (!vals) return undefined
  const ordinal = (n) => {
    const j = n % 10
    const k = n % 100
    if (j === 1 && k !== 11) return `${n}st`
    if (j === 2 && k !== 12) return `${n}nd`
    if (j === 3 && k !== 13) return `${n}rd`
    return `${n}th`
  }
  return `on the ${joinNames(vals.map(ordinal))}`
}

function describeMonth(field) {
  if (field === '*') return null
  const vals = parseList(field, 1, 12)
  if (!vals) return undefined
  return `in ${joinNames(vals.map((m) => MONTHS[m]))}`
}

/**
 * @param {string} expr
 * @returns {string|null} Human description, or null if empty / invalid.
 */
export function describeCron(expr) {
  const raw = (expr || '').trim()
  if (!raw) return null
  const parts = raw.split(/\s+/)
  if (parts.length !== 5) return null
  const [minute, hour, dom, month, dow] = parts

  // Every N minutes
  const minStep = parseStep(minute, 0, 59)
  if (minStep && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return minStep === 1 ? 'Every minute' : `Every ${minStep} minutes`
  }

  // Every N hours at :MM
  const hourStep = parseStep(hour, 0, 23)
  if (hourStep && !minute.includes('/') && !minute.includes('*') && minute !== '' && dom === '*' && month === '*' && dow === '*') {
    const m = Number(minute)
    if (!Number.isFinite(m)) return null
    const at = m === 0 ? '' : ` at :${pad2(m)}`
    return hourStep === 1 ? `Every hour${at}` : `Every ${hourStep} hours${at}`
  }

  // Specific minute + hour patterns
  const minuteVals = minute === '*' ? null : parseList(minute, 0, 59)
  const hourVals = hour === '*' ? null : parseList(hour, 0, 23)
  if (minuteVals === undefined || hourVals === undefined) return null

  let timePart = null
  if (minuteVals && hourVals && minuteVals.length === 1 && hourVals.length === 1) {
    timePart = `At ${formatClock(hourVals[0], minuteVals[0])}`
  } else if (minuteVals && hour === '*' && minuteVals.length === 1) {
    const m = minuteVals[0]
    timePart = m === 0 ? 'Every hour at :00' : `Every hour at :${pad2(m)}`
  } else if (minuteVals && hourVals) {
    const clocks = []
    for (const h of hourVals) {
      for (const m of minuteVals) clocks.push(formatClock(h, m))
    }
    timePart = `At ${joinNames(clocks)}`
  } else if (!minuteVals && hourVals) {
    timePart = `Every minute during hour ${joinNames(hourVals.map(String))}`
  } else if (minute === '*' && hour === '*') {
    timePart = 'Every minute'
  } else {
    return null
  }

  const dowPart = describeDow(dow)
  if (dowPart === undefined) return null
  const domPart = describeDom(dom)
  if (domPart === undefined) return null
  const monthPart = describeMonth(month)
  if (monthPart === undefined) return null

  // Conflicting DOM + DOW both constrained is ambiguous in cron; still describe both.
  const bits = [timePart]
  if (dowPart) bits.push(`on ${dowPart}`)
  if (domPart) bits.push(domPart)
  if (monthPart) bits.push(monthPart)
  const coversAllHours = hour === '*'
  if (!dowPart && !domPart && month === '*' && !coversAllHours && (hourVals || minuteVals)) {
    bits.push('every day')
  }

  return bits.join(' ')
}

/**
 * Schedule summary for list/edit: prefers human cron text when available.
 * @param {{ schedule_mode?: string, cron_expr?: string, run_at?: string }} t
 * @param {(iso: string) => string} fmtTs
 */
export function scheduleSummary(t, fmtTs) {
  if (t.schedule_mode === 'manual') return 'Manual'
  if (t.schedule_mode === 'cron') {
    const expr = (t.cron_expr || '').trim()
    if (!expr) return 'Cron'
    const human = describeCron(expr)
    return human ? `Cron · ${human}` : `Cron · ${expr}`
  }
  if (t.schedule_mode === 'once') {
    if (!t.run_at) return 'One-time'
    return `One-time · ${fmtTs(t.run_at)}`
  }
  return t.schedule_mode || '—'
}

/** Presets shown in Agent / Python task editors (times are in the schedule timezone). */
export const CRON_PRESETS = [
  { label: 'Every 15 minutes', expr: '*/15 * * * *' },
  { label: 'Every hour at :00', expr: '0 * * * *' },
  { label: 'Every day at 9:00', expr: '0 9 * * *' },
  { label: 'Every day at midnight', expr: '0 0 * * *' },
  { label: 'Weekdays at 9:00 (Mon–Fri)', expr: '0 9 * * 1-5' },
  { label: 'Every Monday at 9:00', expr: '0 9 * * 1' },
  { label: '1st of month at midnight', expr: '0 0 1 * *' },
]
