// 플래너: 예약·초안·게시 결과를 달력(월·주)과 목록으로 본다.
// 날짜 칸은 모두 브랜드 시간대 기준이다.

import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  AlertTriangle, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock, Copy, FileEdit, Hand, Loader2, Plug, Plus, Trash2, XCircle,
} from 'lucide-react'
import type { DateStr, ID, Millis, PlannedPost, PlannedStatus, PostTarget } from '../../server/types.ts'
import {
  NETWORKS, PLANNED_STATUS_LABELS, WEEKDAYS_KO, addDays, dateRange, dateTimeLabel, qs, rangeLabel, relativeTime, request, todayIn,
  useApi, useBrand, zonedParts, zonedToUtc,
} from '../lib.ts'
import { toast } from '../toast.ts'
import { AccountSelect, Empty, NetworkIcon, PageHead, Pending, Segmented, StatusBadge, Tabs, confirmDialog } from '../ui.tsx'
import { Composer } from './Composer.tsx'
import './Planner.css'

type View = 'month' | 'week' | 'list'
type ListTab = 'scheduled' | 'manual' | 'draft' | 'failed' | 'published'

const VIEW_KEY = 'ollim-planner-view'

const STATUS_FILTERS: { id: string; label: string }[] = [
  { id: '', label: '모든 상태' },
  { id: 'scheduled,publishing', label: '예약됨' },
  { id: 'manual', label: '직접 게시 대기' },
  { id: 'draft', label: '초안' },
  { id: 'published', label: '게시됨' },
  { id: 'partial,failed', label: '실패·일부 실패' },
]

const LIST_TABS: { id: ListTab; label: string; status: string }[] = [
  { id: 'scheduled', label: '예약', status: 'scheduled,publishing' },
  { id: 'manual', label: '직접 게시 대기', status: 'manual' },
  { id: 'draft', label: '초안', status: 'draft' },
  { id: 'failed', label: '실패', status: 'partial,failed' },
  { id: 'published', label: '게시됨', status: 'published' },
]

const LIST_EMPTY: Record<ListTab, string> = {
  scheduled: '예약된 게시물이 없습니다',
  manual: '직접 게시를 기다리는 글이 없습니다',
  draft: '저장한 초안이 없습니다',
  failed: '실패한 게시물이 없습니다',
  published: '최근 90일 동안 올림에서 게시한 글이 없습니다',
}

interface ComposerState {
  post: PlannedPost | null
  at: Millis | null
}

function cls(...names: (string | false | null | undefined)[]) {
  return names.filter(Boolean).join(' ')
}

function loadView(): View {
  const saved = localStorage.getItem(VIEW_KEY)
  return saved === 'week' || saved === 'list' ? saved : 'month'
}

/** 0 = 월요일 … 6 = 일요일 */
function weekdayIndex(date: DateStr): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
}

function shiftMonth(date: DateStr, delta: number): DateStr {
  const [y, m] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 10)
}

/** 그 달을 덮는 달력 칸(월요일 시작) */
function monthSpan(cursor: DateStr) {
  const first = `${cursor.slice(0, 8)}01`
  const last = addDays(shiftMonth(first, 1), -1)
  const from = addDays(first, -weekdayIndex(first))
  const to = addDays(last, 6 - weekdayIndex(last))
  return { from, to, days: dateRange(from, to) }
}

function weekSpan(cursor: DateStr) {
  const from = addDays(cursor, -weekdayIndex(cursor))
  const to = addDays(from, 6)
  return { from, to, days: dateRange(from, to) }
}

/** 달력에 놓을 시각: 게시된 글은 실제 게시 시각, 아니면 예약 시각 */
function postTime(post: PlannedPost): Millis | null {
  if ((post.status === 'published' || post.status === 'partial' || post.status === 'manual') && post.published_at) return post.published_at
  return post.scheduled_at ?? post.published_at
}

function hhmm(ms: Millis, timeZone: string): string {
  const p = zonedParts(ms, timeZone)
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

function preview(post: PlannedPost): string {
  const text = post.text.trim() || post.targets.find((target) => target.text_override?.trim())?.text_override?.trim() || ''
  if (text) return text.replace(/\s+/g, ' ')
  if (post.media.length > 0) return `${post.media[0].kind === 'video' ? '영상' : '사진'} ${post.media.length}개`
  return ''
}

function matchesAccount(post: PlannedPost, accountId: ID | null): boolean {
  return accountId === null || post.targets.some((target) => target.account_id === accountId)
}

/** 새 글의 기본 시각: 미래 날짜는 오전 10시, 오늘은 다음 정시. 지난 날짜는 null */
function defaultTimeFor(date: DateStr, timeZone: string): Millis | null {
  const today = todayIn(timeZone)
  if (date < today) return null
  if (date > today) return zonedToUtc(date, '10:00', timeZone)
  const hour = zonedParts(Date.now(), timeZone).hour + 1
  if (hour > 23) return zonedToUtc(addDays(date, 1), '10:00', timeZone)
  return zonedToUtc(date, `${String(hour).padStart(2, '0')}:00`, timeZone)
}

function sortPosts(posts: PlannedPost[], order: 'time' | ListTab): PlannedPost[] {
  const time = (post: PlannedPost) => postTime(post) ?? Number.MAX_SAFE_INTEGER
  const list = [...posts]
  switch (order) {
    case 'draft':
      return list.sort((a, b) => b.updated_at - a.updated_at)
    case 'failed':
    case 'published':
    case 'manual':
      return list.sort((a, b) => time(b) - time(a))
    default:
      return list.sort((a, b) => time(a) - time(b))
  }
}

function StatusIcon({ status }: { status: PlannedStatus }) {
  const props = { className: 'pl-st-icon', role: 'img', 'aria-label': PLANNED_STATUS_LABELS[status] }
  switch (status) {
    case 'draft': return <FileEdit {...props} />
    case 'scheduled': return <Clock {...props} />
    case 'publishing': return <Loader2 {...props} />
    case 'manual': return <Hand {...props} />
    case 'published': return <CheckCircle2 {...props} />
    case 'partial': return <AlertTriangle {...props} />
    default: return <XCircle {...props} />
  }
}

function NetIcons({ targets, size = 14, max = 3 }: { targets: PostTarget[]; size?: number; max?: number }) {
  return (
    <span className="pl-nets">
      {targets.slice(0, max).map((target) => (
        <NetworkIcon key={target.id} network={target.network} size={size} title={`${NETWORKS[target.network].label} @${target.handle}`} />
      ))}
      {targets.length > max && <span className="pl-nets-more">+{targets.length - max}</span>}
    </span>
  )
}

export function PlannerPage() {
  const { brand } = useBrand()
  const tz = brand.timezone
  const today = todayIn(tz)
  const client = useQueryClient()
  const [view, setViewState] = useState<View>(loadView)
  const [cursor, setCursor] = useState<DateStr>(today)
  const [statusFilter, setStatusFilter] = useState('')
  const [accountFilter, setAccountFilter] = useState<ID | null>(null)
  const [listTab, setListTab] = useState<ListTab>('scheduled')
  const [composer, setComposer] = useState<ComposerState | null>(null)

  const setView = (next: View) => {
    localStorage.setItem(VIEW_KEY, next)
    setViewState(next)
  }

  // 대시보드의 '다가오는 예약'에서 누른 글을 바로 연다. 새로 고침하거나 뒤로 왔을 때 또 열리지 않게 넘겨받은 글은 지운다.
  const navigate = useNavigate()
  const handed = (useLocation().state as { open?: PlannedPost } | null)?.open
  useEffect(() => {
    if (!handed) return
    setComposer({ post: handed, at: null })
    navigate('/planner', { replace: true, state: null })
  }, [handed, navigate])

  const span = view === 'week' ? weekSpan(cursor) : monthSpan(cursor)
  const listStatus = LIST_TABS.find((tab) => tab.id === listTab)?.status ?? ''
  const path =
    view === 'list'
      ? `/brands/${brand.id}/planned${qs(listTab === 'published' ? { status: listStatus, from: addDays(today, -89), to: today } : { status: listStatus })}`
      : `/brands/${brand.id}/planned${qs({ from: span.from, to: span.to, status: statusFilter })}`
  const planned = useApi<PlannedPost[]>(path)
  // 날짜를 정하지 않은 초안은 달력에 놓을 수 없으므로 따로 센다.
  const drafts = useApi<PlannedPost[]>(view === 'list' ? null : `/brands/${brand.id}/planned?status=draft`)
  // 직접 게시를 기다리는 글은 사용자가 할 일이 남은 글이라 기간과 상관없이 따로 알린다.
  const waiting = useApi<PlannedPost[]>(view === 'list' && listTab === 'manual' ? null : `/brands/${brand.id}/planned?status=manual`)
  const waitingCount = (waiting.data ?? []).filter((post) => matchesAccount(post, accountFilter)).length

  const posts = useMemo(
    () => sortPosts((planned.data ?? []).filter((post) => matchesAccount(post, accountFilter)), view === 'list' ? listTab : 'time'),
    [planned.data, accountFilter, view, listTab],
  )
  const undated = (drafts.data ?? []).filter((post) => post.scheduled_at === null && matchesAccount(post, accountFilter))

  const byDay = useMemo(() => {
    const map = new Map<DateStr, PlannedPost[]>()
    for (const post of posts) {
      const at = postTime(post)
      if (at === null) continue
      const day = zonedParts(at, tz).date
      const list = map.get(day)
      if (list) list.push(post)
      else map.set(day, [post])
    }
    return map
  }, [posts, tz])

  const live = composer?.post ? planned.data?.find((post) => post.id === composer.post?.id) : undefined

  const openNew = (date: DateStr | null) => {
    if (date && date < today) {
      toast('지난 날짜에는 예약할 수 없습니다. 오늘이나 그 뒤 날짜를 눌러 주세요.', 'error')
      return
    }
    setComposer({ post: null, at: date ? defaultTimeFor(date, tz) : null })
  }
  const openPost = (post: PlannedPost) => setComposer({ post, at: null })

  const move = (delta: number) => setCursor(view === 'month' ? shiftMonth(cursor, delta) : addDays(cursor, 7 * delta))
  const periodLabel = view === 'month' ? `${cursor.slice(0, 4)}년 ${Number(cursor.slice(5, 7))}월` : rangeLabel({ from: span.from, to: span.to })

  async function duplicate(post: PlannedPost) {
    try {
      const copy = await request<PlannedPost>('POST', `/planned/${post.id}/duplicate`)
      toast('초안으로 복제했습니다. 이어서 고칠 수 있습니다.')
      await client.invalidateQueries()
      setComposer({ post: copy, at: null })
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  async function remove(post: PlannedPost) {
    const published = post.targets.some((target) => target.status === 'published')
    const ok = await confirmDialog({
      title: '이 게시물을 삭제할까요?',
      message: published ? '올림의 기록만 지워집니다. 이미 소셜 네트워크에 올라간 글은 그대로 남습니다.' : '삭제하면 되돌릴 수 없습니다.',
      confirmLabel: '삭제',
      danger: true,
    })
    if (!ok) return
    try {
      await request('DELETE', `/planned/${post.id}`)
      toast('게시물을 삭제했습니다.')
      await client.invalidateQueries()
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  return (
    <>
      <PageHead
        title="플래너"
        sub={`여러 계정에 올릴 글을 쓰고 예약합니다. 시각은 ${tz} 기준입니다.`}
        actions={
          <button className="btn btn-primary" onClick={() => openNew(null)} disabled={brand.accounts.length === 0}>
            <Plus size={16} /> 새 게시물
          </button>
        }
      />

      {brand.accounts.length === 0 && (
        <div className="notice accent" style={{ marginBottom: 16 }}>
          <Plug size={16} />
          <span className="grow">게시하려면 먼저 소셜 계정을 연결해 주세요. 체험용 데모 계정도 바로 만들 수 있습니다.</span>
          <Link className="btn btn-sm" to="/connections">계정 연결</Link>
        </div>
      )}

      <div className="toolbar">
        <Segmented
          label="보기"
          items={[
            { id: 'month', label: '월' },
            { id: 'week', label: '주' },
            { id: 'list', label: '목록' },
          ]}
          value={view}
          onChange={setView}
        />
        {view !== 'list' && (
          <div className="pl-nav">
            <button className="btn btn-icon btn-sm" onClick={() => move(-1)} aria-label={view === 'month' ? '이전 달' : '이전 주'}>
              <ChevronLeft size={16} />
            </button>
            <button className="btn btn-sm" onClick={() => setCursor(today)}>오늘</button>
            <button className="btn btn-icon btn-sm" onClick={() => move(1)} aria-label={view === 'month' ? '다음 달' : '다음 주'}>
              <ChevronRight size={16} />
            </button>
            <strong className="pl-period" aria-live="polite">{periodLabel}</strong>
          </div>
        )}
        <span className="spacer" />
        {view !== 'list' && (
          <select className="select inline" value={statusFilter} aria-label="상태" onChange={(event) => setStatusFilter(event.target.value)}>
            {STATUS_FILTERS.map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </select>
        )}
        <AccountSelect accounts={brand.accounts} value={accountFilter} onChange={setAccountFilter} allLabel="모든 계정" />
      </div>

      {waitingCount > 0 && !(view === 'list' && listTab === 'manual') && (
        <div className="notice pl-undated pl-waiting" role="status">
          <Hand size={16} />
          <span>직접 올릴 글이 {waitingCount}개 있습니다.</span>
          <button
            className="link-btn"
            onClick={() => {
              setListTab('manual')
              setView('list')
            }}
          >
            직접 게시 대기 보기
          </button>
        </div>
      )}

      {view !== 'list' && undated.length > 0 && (
        <div className="notice pl-undated">
          <FileEdit size={16} />
          <span>날짜를 정하지 않은 초안이 {undated.length}개 있습니다.</span>
          <button
            className="link-btn"
            onClick={() => {
              setListTab('draft')
              setView('list')
            }}
          >
            초안 목록 보기
          </button>
        </div>
      )}

      {view === 'list' && (
        <Tabs
          items={LIST_TABS.map((tab) => ({ id: tab.id, label: tab.label, count: tab.id === listTab && planned.data ? posts.length : undefined }))}
          value={listTab}
          onChange={setListTab}
        />
      )}

      {!planned.data ? (
        <Pending error={planned.error} retry={planned.refetch} />
      ) : (
        <div className={planned.isPlaceholderData ? 'is-fetching' : undefined}>
          {view === 'month' && (
            <MonthView days={span.days} month={cursor.slice(0, 7)} today={today} byDay={byDay} timeZone={tz} onNew={openNew} onOpen={openPost} onMore={(date) => {
              setCursor(date)
              setView('week')
            }} />
          )}
          {view === 'week' && <WeekView days={span.days} today={today} byDay={byDay} timeZone={tz} onNew={openNew} onOpen={openPost} />}
          {view === 'list' &&
            (posts.length === 0 ? (
              <div className="card">
                <Empty
                  icon={<CalendarDays size={22} />}
                  title={LIST_EMPTY[listTab]}
                  action={
                    brand.accounts.length > 0 && listTab !== 'published' ? (
                      <button className="btn btn-primary" onClick={() => openNew(null)}>
                        <Plus size={16} /> 새 게시물
                      </button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <ListView posts={posts} tab={listTab} timeZone={tz} onOpen={openPost} onDuplicate={duplicate} onRemove={remove} />
            ))}
        </div>
      )}

      {composer && (
        <Composer
          key={composer.post?.id ?? 'new'}
          post={composer.post}
          defaultAt={composer.at}
          live={live}
          onSaved={(post) => setComposer((state) => (state ? { ...state, post } : state))}
          onReplace={(post) => setComposer({ post, at: null })}
          onClose={() => setComposer(null)}
        />
      )}
    </>
  )
}

const MAX_CHIPS = 3

function MonthView({ days, month, today, byDay, timeZone, onNew, onOpen, onMore }: {
  days: DateStr[]
  /** 'YYYY-MM' */
  month: string
  today: DateStr
  byDay: Map<DateStr, PlannedPost[]>
  timeZone: string
  onNew: (date: DateStr) => void
  onOpen: (post: PlannedPost) => void
  onMore: (date: DateStr) => void
}) {
  return (
    <div className="pl-scroll">
      <div className="pl-month" role="grid" aria-label="월간 게시 달력">
        {WEEKDAYS_KO.map((day) => (
          <div key={day} className="pl-weekday" role="columnheader">{day}</div>
        ))}
        {days.map((date) => {
          const list = byDay.get(date) ?? []
          const past = date < today
          return (
            <div
              key={date}
              role="gridcell"
              aria-label={`${dateLabelOf(date)}, 게시물 ${list.length}개`}
              className={cls('pl-day', past && 'pl-past', date.slice(0, 7) !== month && 'pl-outside', date === today && 'pl-today')}
              onClick={() => !past && onNew(date)}
            >
              <div className="pl-day-head">
                <span className="pl-date">{Number(date.slice(8))}</span>
                {!past && (
                  <button
                    type="button"
                    className="pl-add-day"
                    aria-label={`${dateLabelOf(date)}에 새 게시물`}
                    onClick={(event) => {
                      event.stopPropagation()
                      onNew(date)
                    }}
                  >
                    <Plus size={14} />
                  </button>
                )}
              </div>
              <div className="pl-chips">
                {list.slice(0, MAX_CHIPS).map((post) => (
                  <PostChip key={post.id} post={post} timeZone={timeZone} onOpen={onOpen} />
                ))}
                {list.length > MAX_CHIPS && (
                  <button
                    type="button"
                    className="pl-more"
                    onClick={(event) => {
                      event.stopPropagation()
                      onMore(date)
                    }}
                  >
                    +{list.length - MAX_CHIPS}개 더 보기
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function dateLabelOf(date: DateStr): string {
  const [, month, day] = date.split('-').map(Number)
  return `${month}월 ${day}일 ${WEEKDAYS_KO[weekdayIndex(date)]}요일`
}

function PostChip({ post, timeZone, onOpen }: { post: PlannedPost; timeZone: string; onOpen: (post: PlannedPost) => void }) {
  const at = postTime(post)
  const text = preview(post)
  return (
    <button
      type="button"
      className={`pl-chip pl-st-${post.status}`}
      title={`${PLANNED_STATUS_LABELS[post.status]}${at !== null ? ` · ${dateTimeLabel(at, timeZone)}` : ''}\n${text}`}
      onClick={(event) => {
        event.stopPropagation()
        onOpen(post)
      }}
    >
      <StatusIcon status={post.status} />
      {at !== null && <span className="pl-chip-time">{hhmm(at, timeZone)}</span>}
      <NetIcons targets={post.targets} size={14} max={2} />
      <span className="pl-chip-text">{text || '(문구 없음)'}</span>
    </button>
  )
}

function WeekView({ days, today, byDay, timeZone, onNew, onOpen }: {
  days: DateStr[]
  today: DateStr
  byDay: Map<DateStr, PlannedPost[]>
  timeZone: string
  onNew: (date: DateStr) => void
  onOpen: (post: PlannedPost) => void
}) {
  return (
    <div className="pl-scroll">
      <div className="pl-week">
        {days.map((date, index) => {
          const past = date < today
          const list = byDay.get(date) ?? []
          return (
            <section key={date} className={cls('pl-col', past && 'pl-past', date === today && 'pl-today')} aria-label={`${dateLabelOf(date)}, 게시물 ${list.length}개`}>
              <div className="pl-col-head">
                <span>{WEEKDAYS_KO[index]}</span>
                <strong>{Number(date.slice(8))}</strong>
                {date === today && <span className="badge badge-accent">오늘</span>}
              </div>
              <div className="pl-col-body" onClick={() => !past && onNew(date)}>
                {list.map((post) => {
                  const at = postTime(post)
                  const text = preview(post)
                  return (
                    <button
                      key={post.id}
                      type="button"
                      className={`pl-card pl-st-${post.status}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        onOpen(post)
                      }}
                    >
                      <span className="pl-card-top">
                        <span className="pl-card-time">{at !== null ? hhmm(at, timeZone) : '시각 미정'}</span>
                        <NetIcons targets={post.targets} size={16} max={3} />
                      </span>
                      <span className="clamp-3">{text || <span className="faint">(문구 없음)</span>}</span>
                      <StatusBadge status={post.status} />
                    </button>
                  )
                })}
                {!past && (
                  <button
                    type="button"
                    className="pl-add"
                    onClick={(event) => {
                      event.stopPropagation()
                      onNew(date)
                    }}
                  >
                    <Plus size={14} /> 새 글
                  </button>
                )}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

function ListView({ posts, tab, timeZone, onOpen, onDuplicate, onRemove }: {
  posts: PlannedPost[]
  tab: ListTab
  timeZone: string
  onOpen: (post: PlannedPost) => void
  onDuplicate: (post: PlannedPost) => void
  onRemove: (post: PlannedPost) => void
}) {
  const timeHeader = tab === 'draft' ? '마지막 수정' : tab === 'published' ? '게시 시각' : '예약 시각'
  return (
    <div className="card flush">
      <div className="table-wrap">
        <table className="table pl-table">
          <thead>
            <tr>
              <th>{timeHeader}</th>
              <th>계정</th>
              <th>문구</th>
              <th>상태</th>
              <th className="num">
                <span className="sr-only">동작</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {posts.map((post) => {
              const at = postTime(post)
              const text = preview(post)
              return (
                <tr key={post.id} className="pl-row" onClick={() => onOpen(post)}>
                  <td className="pl-when">
                    {tab === 'draft' ? (
                      <>
                        <div>{relativeTime(post.updated_at)}</div>
                        {post.scheduled_at !== null && <div className="tiny muted">예정 {dateTimeLabel(post.scheduled_at, timeZone)}</div>}
                      </>
                    ) : at !== null ? (
                      <>
                        <div>{dateTimeLabel(at, timeZone)}</div>
                        <div className="tiny muted">{relativeTime(at)}</div>
                      </>
                    ) : (
                      <span className="faint">시각 미정</span>
                    )}
                  </td>
                  <td>{post.targets.length > 0 ? <NetIcons targets={post.targets} size={20} max={5} /> : <span className="faint small">계정 없음</span>}</td>
                  <td>
                    <button
                      type="button"
                      className="pl-open"
                      onClick={(event) => {
                        event.stopPropagation()
                        onOpen(post)
                      }}
                    >
                      <span className="clamp-2">{text || <span className="faint">(문구 없음)</span>}</span>
                    </button>
                    {(post.labels.length > 0 || post.source !== 'web') && (
                      <div className="pl-tags">
                        {post.source === 'mcp' && <span className="badge">MCP</span>}
                        {post.source === 'ai' && <span className="badge">AI</span>}
                        {post.labels.map((label) => (
                          <span key={label} className="badge badge-accent">{label}</span>
                        ))}
                      </div>
                    )}
                    {post.status === 'failed' || post.status === 'partial' ? (
                      <div className="tiny" style={{ marginTop: 4, color: 'var(--critical-text)' }}>
                        {post.targets.find((target) => target.error)?.error ?? '일부 계정에 올리지 못했습니다.'}
                      </div>
                    ) : null}
                    {post.targets.some((target) => target.status === 'manual') && (
                      <div className="tiny pl-manual-note">
                        <Hand size={12} aria-hidden="true" /> 직접 올릴 차례입니다. 눌러서 글과 사진을 꺼내세요.
                      </div>
                    )}
                  </td>
                  <td>
                    <StatusBadge status={post.status} />
                  </td>
                  <td className="num" onClick={(event) => event.stopPropagation()}>
                    <span className="pl-actions">
                      <button type="button" className="btn btn-ghost btn-icon btn-sm" title="복제" aria-label="복제" onClick={() => onDuplicate(post)}>
                        <Copy size={15} />
                      </button>
                      <button type="button" className="btn btn-ghost btn-icon btn-sm" title="삭제" aria-label="삭제" onClick={() => onRemove(post)}>
                        <Trash2 size={15} />
                      </button>
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
