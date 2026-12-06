import { createContext, useContext, useSyncExternalStore } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { addDays, todayIn, zonedParts } from '../server/time.ts'
import type {
  AccountSummary, AppState, Brand, DateStr, ID, InboxKind, InboxStatus, MediaItem, PlannedStatus, PostSort, Range,
} from '../server/types.ts'
import { toast } from './toast.ts'

export {
  COMPETITOR_NETWORK_IDS, NETWORKS, NETWORK_IDS, POST_KIND_LABELS, composedText, countChars, extractHashtags, hashtagsInOrder, isManualNetwork, isNaverBlogPostUrl,
  naverWriteUrl, normalizeNaverBlogId, profileUrl, splitTitleBody,
} from '../server/networks.ts'
export type { Network, NetworkInfo, PostKind } from '../server/networks.ts'
export { WEEKDAYS_KO, addDays, dateRange, daysBetween, parseDateTime, todayIn, zonedParts, zonedToUtc } from '../server/time.ts'

// ───────────── 서버 통신 ─────────────

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** /api 아래 경로로 요청한다. 커스텀 헤더는 다른 사이트에서 몰래 보내는 요청(CSRF)을 막는다. */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { 'x-requested-with': 'ollim', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, '서버에 연결하지 못했습니다. 서버가 켜져 있는지 확인해 주세요.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, data?.error ?? '요청을 처리하지 못했습니다.')
  return data as T
}

/** 사진·영상 파일을 올리고 게시물에 붙일 수 있는 MediaItem을 돌려받는다. */
export async function uploadFile(file: File): Promise<MediaItem> {
  const form = new FormData()
  form.append('file', file)
  let response: Response
  try {
    response = await fetch('/api/media', { method: 'POST', headers: { 'x-requested-with': 'ollim' }, body: form })
  } catch {
    throw new ApiError(0, '서버에 연결하지 못했습니다.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, data?.error ?? '파일을 올리지 못했습니다.')
  return data as MediaItem
}

/** GET 요청. 다시 불러오는 동안에는 이전 데이터를 그대로 보여 준다(isPlaceholderData로 흐리게 표시). */
export function useApi<T>(path: string | null, options: { refetchInterval?: number } = {}) {
  return useQuery<T, ApiError>({
    queryKey: [path],
    queryFn: () => request<T>('GET', path!),
    enabled: path !== null,
    placeholderData: keepPreviousData,
    ...options,
  })
}

export interface Action {
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  path: string
  body?: unknown
  /** 성공하면 띄울 알림 */
  done?: string
}

/** 저장 요청을 보내고 화면의 데이터를 새로 불러온다. 실패하면 이유를 알림으로 알려 준다. */
export function useAction<T = unknown>(onSuccess?: (data: T, action: Action) => void) {
  const client = useQueryClient()
  return useMutation<T, ApiError, Action>({
    mutationFn: ({ method, path, body }) => request<T>(method, path, body),
    onSuccess: async (data, action) => {
      if (action.done) toast(action.done)
      onSuccess?.(data, action)
      await client.invalidateQueries()
    },
    onError: async (error) => {
      toast(error.message, 'error')
      if ([401, 403, 404, 409].includes(error.status)) await client.invalidateQueries()
    },
  })
}

/** 쿼리 문자열을 만든다. 빈 값은 뺀다. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '') continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

// ───────────── 현재 브랜드 ─────────────

export interface BrandContextValue {
  brand: Brand
  brands: Brand[]
  state: AppState
  setBrandId: (id: ID) => void
}

export const BrandContext = createContext<BrandContextValue | null>(null)

/** 지금 보고 있는 브랜드와 앱 상태. 로그인한 화면 안에서만 쓸 수 있다. */
export function useBrand(): BrandContextValue {
  const value = useContext(BrandContext)
  if (!value) throw new Error('브랜드를 고른 화면에서만 쓸 수 있습니다.')
  return value
}

const BRAND_KEY = 'ollim-brand'
export const savedBrandId = () => Number(localStorage.getItem(BRAND_KEY)) || null
export const saveBrandId = (id: ID) => localStorage.setItem(BRAND_KEY, String(id))

/** 지표를 모으는 계정(분석·인박스·리포트용). 직접 게시 계정(네이버 블로그)은 지표가 없어 뺀다. */
export function metricAccounts(brand: Brand): AccountSummary[] {
  return brand.accounts.filter((account) => account.mode !== 'manual')
}

export function accountOf(brand: Brand, id: ID | null | undefined): AccountSummary | undefined {
  return brand.accounts.find((account) => account.id === id)
}

/**
 * 차트에서 계정을 나타내는 색. 색은 순위가 아니라 계정을 따라간다:
 * 브랜드 안 계정 순서(만든 순)로 고정 칸을 주므로 필터로 일부를 빼도 남은 계정의 색이 바뀌지 않는다.
 * 9번째부터는 '기타' 회색이다.
 */
export function accountColor(brand: Brand, accountId: ID): string {
  const index = [...brand.accounts].sort((a, b) => a.id - b.id).findIndex((account) => account.id === accountId)
  return seriesColor(index)
}

export function seriesColor(index: number): string {
  return index >= 0 && index < 8 ? `var(--series-${index + 1})` : 'var(--series-other)'
}

// ───────────── 기간 필터(모든 페이지가 함께 쓴다) ─────────────

export type RangePreset = '7d' | '30d' | '90d' | 'month' | 'last-month' | 'custom'

export const RANGE_PRESETS: { id: RangePreset; label: string }[] = [
  { id: '7d', label: '최근 7일' },
  { id: '30d', label: '최근 30일' },
  { id: '90d', label: '최근 90일' },
  { id: 'month', label: '이번 달' },
  { id: 'last-month', label: '지난달' },
  { id: 'custom', label: '직접 선택' },
]

interface RangeState {
  preset: RangePreset
  from: DateStr
  to: DateStr
}

const RANGE_KEY = 'ollim-range'
let rangeState: RangeState = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(RANGE_KEY) ?? '')
    if (saved && typeof saved.preset === 'string') return saved as RangeState
  } catch {
    // 저장값이 없거나 망가졌으면 기본값을 쓴다.
  }
  return { preset: '30d', from: '', to: '' }
})()
const rangeListeners = new Set<() => void>()

function setRangeState(next: RangeState) {
  rangeState = next
  localStorage.setItem(RANGE_KEY, JSON.stringify(next))
  rangeListeners.forEach((listener) => listener())
}

export function resolveRange(state: RangeState, timeZone: string): Range {
  const today = todayIn(timeZone)
  switch (state.preset) {
    case '7d': return { from: addDays(today, -6), to: today }
    case '90d': return { from: addDays(today, -89), to: today }
    case 'month': return { from: `${today.slice(0, 8)}01`, to: today }
    case 'last-month': {
      const lastDay = addDays(`${today.slice(0, 8)}01`, -1)
      return { from: `${lastDay.slice(0, 8)}01`, to: lastDay }
    }
    case 'custom':
      if (state.from && state.to && state.from <= state.to) return { from: state.from, to: state.to }
      return { from: addDays(today, -29), to: today }
    default: return { from: addDays(today, -29), to: today }
  }
}

/** 현재 기간(브랜드 시간대 기준)과 바꾸는 함수 */
export function useRange() {
  const { brand } = useBrand()
  const state = useSyncExternalStore(
    (listener) => {
      rangeListeners.add(listener)
      return () => rangeListeners.delete(listener)
    },
    () => rangeState,
  )
  return {
    preset: state.preset,
    range: resolveRange(state, brand.timezone),
    setPreset: (preset: RangePreset) => setRangeState({ ...rangeState, preset }),
    setCustom: (from: DateStr, to: DateStr) => setRangeState({ preset: 'custom', from, to }),
  }
}

// ───────────── 표시 형식 ─────────────

const intFormat = new Intl.NumberFormat('ko-KR')
const compactFormat = new Intl.NumberFormat('ko-KR', { notation: 'compact', maximumFractionDigits: 1 })

/** 12,840 */
export const num = (value: number) => intFormat.format(Math.round(value))

/** 1만 미만은 그대로, 넘으면 1.3만·12만·1.2억 */
export const compact = (value: number) => (Math.abs(value) < 10_000 ? num(value) : compactFormat.format(value))

/** 3.4% */
export const pct = (value: number, digits = 1) => `${value.toFixed(digits)}%`

/** +120 / −45 (빼기는 유니코드 마이너스) */
export function signed(value: number, format: (n: number) => string = num): string {
  if (value > 0) return `+${format(value)}`
  if (value < 0) return `−${format(-value)}`
  return format(0)
}

/** 이전 값 대비 변화율(%). 이전 값이 0이면 비교할 수 없어 null */
export function changeRate(current: number, previous: number): number | null {
  if (!previous) return current === 0 ? 0 : null
  return ((current - previous) / Math.abs(previous)) * 100
}

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토']

function weekdayOf(date: DateStr): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

/** 12월 4일 (목) */
export function dayLabel(date: DateStr): string {
  const [, month, day] = date.split('-').map(Number)
  return `${month}월 ${day}일 (${DAY_NAMES[weekdayOf(date)]})`
}

/** 12. 4. — 차트 축처럼 좁은 곳에 쓴다 */
export function shortDay(date: DateStr): string {
  const [, month, day] = date.split('-').map(Number)
  return `${month}. ${day}.`
}

/** 11월 5일 ~ 12월 4일 */
export function rangeLabel(range: Range): string {
  const [fy, fm, fd] = range.from.split('-').map(Number)
  const [ty, tm, td] = range.to.split('-').map(Number)
  const from = fy === ty ? `${fm}월 ${fd}일` : `${fy}년 ${fm}월 ${fd}일`
  const to = fy === ty ? `${tm}월 ${td}일` : `${ty}년 ${tm}월 ${td}일`
  return range.from === range.to ? from : `${from} ~ ${to}`
}

/** 오전 9시 · 오후 7시 */
export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  if (h === 0) return '자정'
  if (h === 12) return '정오'
  return h < 12 ? `오전 ${h}시` : `오후 ${h - 12}시`
}

/** 오후 7:05 (브랜드 시간대) */
export function timeLabel(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone)
  const ampm = p.hour < 12 ? '오전' : '오후'
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12
  return `${ampm} ${h12}:${String(p.minute).padStart(2, '0')}`
}

/** 12월 4일 (목) 오후 7:05 (브랜드 시간대) */
export function dateTimeLabel(ms: number, timeZone: string): string {
  return `${dayLabel(zonedParts(ms, timeZone).date)} ${timeLabel(ms, timeZone)}`
}

/** 방금 · 5분 전 · 3시간 전 · 2일 전 · 그보다 오래되면 날짜 */
export function relativeTime(ms: number, now = Date.now()): string {
  const diff = now - ms
  const future = diff < 0
  const abs = Math.abs(diff)
  const minutes = Math.round(abs / 60_000)
  if (minutes < 1) return future ? '곧' : '방금'
  if (minutes < 60) return future ? `${minutes}분 후` : `${minutes}분 전`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return future ? `${hours}시간 후` : `${hours}시간 전`
  const days = Math.round(hours / 24)
  if (days < 7) return future ? `${days}일 후` : `${days}일 전`
  const date = new Date(ms)
  return `${date.getMonth() + 1}월 ${date.getDate()}일`
}

/** <input type="datetime-local"> 값(브랜드 시간대 벽시계) */
export function toLocalInput(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone)
  return `${p.date}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

// ───────────── 라벨 ─────────────

export const PLANNED_STATUS_LABELS: Record<PlannedStatus, string> = {
  draft: '초안',
  scheduled: '예약됨',
  publishing: '게시 중',
  manual: '직접 게시 대기',
  published: '게시됨',
  partial: '일부 실패',
  failed: '실패',
}

export const INBOX_KIND_LABELS: Record<InboxKind, string> = {
  comment: '댓글',
  mention: '멘션',
  reply: '답글',
  message: '메시지',
}

export const INBOX_STATUS_LABELS: Record<InboxStatus, string> = {
  new: '새 항목',
  read: '읽음',
  replied: '답장함',
  archived: '보관함',
}

export const SORT_LABELS: Record<PostSort, string> = {
  recent: '최신순',
  engagement: '참여 많은 순',
  engagement_rate: '참여율 높은 순',
  reach: '도달 많은 순',
  impressions: '노출 많은 순',
  likes: '좋아요 많은 순',
  comments: '댓글 많은 순',
  shares: '공유 많은 순',
}
