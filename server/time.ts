// 시간대 계산. 서버와 화면이 함께 쓰므로 Node 전용 API를 쓰지 않는다.
// 날짜 문자열(DateStr)은 늘 'YYYY-MM-DD'이고, 브랜드 시간대 기준의 하루를 뜻한다.

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

export const WEEKDAYS_KO = ['월', '화', '수', '목', '금', '토', '일'] as const

export interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  /** 0 = 월요일 … 6 = 일요일 */
  weekday: number
  date: string
}

const formatters = new Map<string, Intl.DateTimeFormat>()
const WEEKDAY_INDEX: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone)
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', weekday: 'short',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    formatters.set(timeZone, found)
  }
  return found
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone)
    return true
  } catch {
    return false
  }
}

export function zonedParts(ms: number, timeZone: string): ZonedParts {
  const parts: Record<string, string> = {}
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) parts[part.type] = part.value
  const year = Number(parts.year)
  const month = Number(parts.month)
  const day = Number(parts.day)
  return {
    year, month, day,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAY_INDEX[parts.weekday] ?? 0,
    date: `${parts.year}-${parts.month}-${parts.day}`,
  }
}

/** 그 순간 그 시간대의 시계가 UTC보다 얼마나 앞서는지(ms) */
function offsetAt(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, new Date(ms).getUTCSeconds())
  return asUtc - Math.floor(ms / 1000) * 1000
}

/** 시간대의 벽시계 시각(날짜 + 'HH:mm')을 UTC 밀리초로 바꾼다. */
export function zonedToUtc(date: string, time: string, timeZone: string): number {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const guess = Date.UTC(y, m - 1, d, hh || 0, mm || 0)
  // 시간대 차이를 두 번 보정하면 서머타임 경계에서도 맞는다.
  let result = guess - offsetAt(guess, timeZone)
  result = guess - offsetAt(result, timeZone)
  return result
}

export function dateOf(ms: number, timeZone: string): string {
  return zonedParts(ms, timeZone).date
}

export function todayIn(timeZone: string, now = Date.now()): string {
  return dateOf(now, timeZone)
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`)
  const b = Date.parse(`${to}T00:00:00Z`)
  return Math.round((b - a) / DAY)
}

/** from부터 to까지(양 끝 포함) 날짜 목록 */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = []
  for (let date = from; date <= to; date = addDays(date, 1)) out.push(date)
  return out
}

/** 같은 길이의 바로 앞 기간 */
export function previousRange(from: string, to: string): { from: string; to: string } {
  const length = daysBetween(from, to) + 1
  return { from: addDays(from, -length), to: addDays(from, -1) }
}

/** 그 날짜가 시작되는 순간(시간대 기준 00:00)의 UTC 밀리초 */
export function startOfDay(date: string, timeZone: string): number {
  return zonedToUtc(date, '00:00', timeZone)
}

export function isDateStr(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
}

/**
 * ISO 8601 시각을 밀리초로 바꾼다. 시간대 표시(Z, +09:00)가 없으면 브랜드 시간대의 벽시계로 본다.
 * 'YYYY-MM-DD HH:mm'처럼 T 대신 공백을 써도 받아 준다.
 */
export function parseDateTime(value: string, timeZone: string): number | null {
  const text = value.trim().replace(' ', 'T')
  const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(text)
  if (local) return zonedToUtc(local[1], local[2], timeZone)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const ms = Date.parse(text)
    return Number.isNaN(ms) ? null : ms
  }
  return null
}

/** 사람이 읽기 좋은 시간대 표시(예: Asia/Seoul → UTC+09:00) */
export function offsetLabel(timeZone: string, at = Date.now()): string {
  const minutes = Math.round(offsetAt(at, timeZone) / MINUTE)
  const sign = minutes >= 0 ? '+' : '-'
  const abs = Math.abs(minutes)
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
}

/** 화면·응답용 ISO 문자열(시간대 오프셋 포함) */
export function toZonedIso(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone)
  const label = offsetLabel(timeZone, ms).slice(3)
  return `${p.date}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:00${label}`
}
