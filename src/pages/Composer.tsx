// 게시물 작성기(모달). 새 글 쓰기·편집·게시 결과 보기를 한곳에서 한다.
// 시각은 모두 브랜드 시간대 기준으로 입력·표시한다.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import {
  AlertTriangle, CalendarClock, CheckCircle2, Clock, Copy, Download, FileEdit, Film, Hand, ImagePlus, Info, Loader2, RefreshCw, Send,
  Share2, Sparkles, Trash2, Undo2, Wand2, X, XCircle,
} from 'lucide-react'
import type {
  AccountAnalytics, AccountSummary, ComposeResult, ID, MediaItem, Millis, PlannedPost, PlannedPostInput, PostTarget, SaveResult,
  TargetStatus, ValidationIssue,
} from '../../server/types.ts'
import { isManualPostUrl, manualCompose } from '../../server/networks.ts'
import { offsetLabel } from '../../server/time.ts'
import {
  NETWORKS, WEEKDAYS_KO, accountOf, addDays, composedText, countChars, dateTimeLabel, hashtagsInOrder, hourLabel, num,
  qs, request, splitTitleBody, toLocalInput, todayIn, uploadFile, useBrand, zonedParts, zonedToUtc,
} from '../lib.ts'
import { toast } from '../toast.ts'
import { AccountChip, AccountPicker, ExternalLink, Field, Modal, NetworkIcon, Spinner, StatusBadge, confirmDialog, copyText } from '../ui.tsx'
import './Composer.css'

type Tab = 'common' | ID
type Busy = null | 'draft' | 'scheduled' | 'publish' | 'retry' | 'duplicate' | 'delete'

/** AI가 문구를 바꾸기 전 상태(되돌리기용) */
interface Snapshot {
  label: string
  text: string
  overrides: Record<string, string>
}

const TARGET_STATUS: Record<TargetStatus, { label: string; className: string; icon: ReactNode }> = {
  pending: { label: '대기', className: 'badge', icon: <Clock /> },
  publishing: { label: '게시 중', className: 'badge badge-accent', icon: <Loader2 /> },
  manual: { label: '직접 게시 대기', className: 'badge badge-serious', icon: <Hand /> },
  published: { label: '게시됨', className: 'badge badge-good', icon: <CheckCircle2 /> },
  failed: { label: '실패', className: 'badge badge-critical', icon: <XCircle /> },
}

const TONES = ['친근하게', '전문적으로', '유쾌하게', '차분하고 감성적으로', '짧고 간결하게']
const QUICK_FIXES = ['더 짧게', '더 친근하게', '더 전문적으로', '해시태그 추가', '이모지 조금 추가', '맞춤법·문장 다듬기']

const isEditable = (post: PlannedPost | null) => !post || post.status === 'draft' || post.status === 'scheduled'

function cls(...names: (string | false | null | undefined)[]) {
  return names.filter(Boolean).join(' ')
}

/** 고를 수 없는 계정이면 그 이유 */
function unavailableReason(account: AccountSummary): string | null {
  if (account.status === 'paused') return '일시 중지된 계정이라 고를 수 없습니다.'
  if (account.status === 'error') return `연결에 문제가 있어 고를 수 없습니다. ${account.status_message || '계정 연결 화면에서 다시 연결해 주세요.'}`
  return null
}

/** 지금 이후(15분 넘게 남은) 가장 가까운 '요일 + 시' 시각 */
function nextOccurrence(weekday: number, hour: number, now: number, timeZone: string): Millis {
  const today = todayIn(timeZone, now)
  const todayWeekday = zonedParts(now, timeZone).weekday
  const hh = `${String(hour).padStart(2, '0')}:00`
  for (let d = 0; d <= 7; d++) {
    if ((todayWeekday + d) % 7 !== weekday) continue
    const at = zonedToUtc(addDays(today, d), hh, timeZone)
    if (at > now + 15 * 60_000) return at
  }
  return zonedToUtc(addDays(today, 7), hh, timeZone)
}

function publishSummary(post: PlannedPost): { text: string; tone: 'info' | 'error' } {
  const ok = post.targets.filter((t) => t.status === 'published').length
  const failed = post.targets.filter((t) => t.status === 'failed').length
  const manual = post.targets.filter((t) => t.status === 'manual').length
  if (post.status === 'published') return { text: `${ok}개 계정에 게시했습니다.`, tone: 'info' }
  if (post.status === 'manual') {
    return { text: `${ok ? `${ok}개 계정에 게시했습니다. ` : ''}직접 올릴 계정이 ${manual}개 있습니다. 글과 사진을 꺼내 올려 주세요.`, tone: 'info' }
  }
  if (post.status === 'partial') {
    return { text: `${ok}개 계정은 게시했고 ${failed}개는 실패했습니다.${manual ? ` 직접 게시 대기 ${manual}개도 남아 있습니다.` : ''} 계정별 결과를 확인해 주세요.`, tone: 'error' }
  }
  if (post.status === 'failed') return { text: '게시하지 못했습니다. 계정별 오류를 확인해 주세요.', tone: 'error' }
  return { text: '게시를 시작했습니다. 잠시 후 결과가 표시됩니다.', tone: 'info' }
}

export function Composer({ post, defaultAt, live, onSaved, onReplace, onClose }: {
  /** 편집할 글. null이면 새 글 */
  post: PlannedPost | null
  /** 새 글의 기본 예약 시각 */
  defaultAt: Millis | null
  /** 목록에서 다시 불러온 같은 글(게시 결과가 바뀌면 반영한다) */
  live?: PlannedPost
  /** 새 글이 저장돼 id가 생겼을 때(지금 게시 등) */
  onSaved: (post: PlannedPost) => void
  /** 복제본처럼 다른 글을 이어서 편집할 때 */
  onReplace: (post: PlannedPost) => void
  onClose: () => void
}) {
  const { brand, state } = useBrand()
  const tz = brand.timezone
  const client = useQueryClient()
  const navigate = useNavigate()
  const [current, setCurrent] = useState<PlannedPost | null>(post)
  const editable = isEditable(current)

  const [accountIds, setAccountIds] = useState<ID[]>(() => {
    if (post) return post.targets.map((target) => target.account_id)
    const usable = brand.accounts.filter((account) => !unavailableReason(account))
    return usable.length === 1 ? [usable[0].id] : []
  })
  const [text, setText] = useState(post?.text ?? '')
  const [overrides, setOverrides] = useState<Record<string, string>>(() => {
    const result: Record<string, string> = {}
    for (const target of post?.targets ?? []) {
      if (target.text_override) result[String(target.account_id)] = target.text_override
    }
    return result
  })
  const [tab, setTab] = useState<Tab>('common')
  const [media, setMedia] = useState<MediaItem[]>(post?.media ?? [])
  const [link, setLink] = useState(post?.link ?? '')
  const [when, setWhen] = useState(() =>
    post?.scheduled_at ? toLocalInput(post.scheduled_at, tz) : defaultAt ? toLocalInput(defaultAt, tz) : '',
  )
  const [labels, setLabels] = useState((post?.labels ?? []).join(', '))
  const [note, setNote] = useState(post?.note ?? '')
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null)
  const [checkFailed, setCheckFailed] = useState(false)
  const [checking, setChecking] = useState(false)
  const [uploading, setUploading] = useState(0)
  const [dragOver, setDragOver] = useState(false)
  const [busy, setBusy] = useState<Busy>(null)
  const [aiMode, setAiMode] = useState<null | 'compose' | 'improve'>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [undo, setUndo] = useState<Snapshot | null>(null)
  const [suggesting, setSuggesting] = useState(false)
  const [suggestion, setSuggestion] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  // 목록에서 새로 불러온 게시 결과를 반영한다(편집 중인 글은 건드리지 않는다).
  useEffect(() => {
    if (live && current && live.id === current.id && live.updated_at !== current.updated_at && !isEditable(current)) setCurrent(live)
  }, [live, current])

  // 게시 중이면 결과가 나올 때까지 몇 초마다 다시 불러온다.
  useEffect(() => {
    if (current?.status !== 'publishing') return
    const timer = setInterval(() => void client.invalidateQueries(), 3000)
    return () => clearInterval(timer)
  }, [current?.status, client])

  const selected = accountIds.map((id) => accountOf(brand, id)).filter((a): a is AccountSummary => !!a)
  const demoAccounts = selected.filter((account) => account.mode === 'demo')
  const manualAccounts = selected.filter((account) => account.mode === 'manual')
  const linkText = link.trim()

  const scheduledAt: Millis | null = (() => {
    const [date, time] = when.split('T')
    return date && time ? zonedToUtc(date, time.slice(0, 5), tz) : null
  })()

  const ownText = (id: ID) => overrides[String(id)] ?? ''
  const effectiveText = (id: ID) => (ownText(id).trim() ? ownText(id) : text)
  // 링크는 본문 끝에 붙어 올라간다고 보고 글자 수에 넣는다.
  const withLink = (value: string) => (linkText && !value.includes(linkText) ? `${value}${value ? ' ' : ''}${linkText}` : value)
  const counterOf = (account: AccountSummary) => {
    const count = countChars(account.network, withLink(effectiveText(account.id)))
    const max = NETWORKS[account.network].maxChars
    return { count, max, over: count > max }
  }

  // ── 화면에서 바로 알 수 있는 문제 ──
  const empty = !text.trim() && !Object.values(overrides).some((value) => value.trim()) && media.length === 0
  const overAccounts = selected.filter((account) => counterOf(account).over)
  const mediaProblems = [...new Set(selected.map((account) => account.network))].flatMap((network) => {
    const need = NETWORKS[network].mediaRequired
    const label = NETWORKS[network].label
    if (need === 'any' && media.length === 0) return [`${label}에는 사진이나 영상이 꼭 필요합니다.`]
    if (need === 'image' && !media.some((m) => m.kind === 'image')) return [`${label}에는 사진이 꼭 필요합니다.`]
    if (need === 'video' && !media.some((m) => m.kind === 'video')) return [`${label}에는 영상이 꼭 필요합니다.`]
    return []
  })
  const mediaLimit = selected.length ? Math.min(...selected.map((account) => NETWORKS[account.network].maxMedia)) : null
  const limitingNetworks = mediaLimit === null ? [] : [...new Set(selected.filter((a) => NETWORKS[a.network].maxMedia === mediaLimit).map((a) => NETWORKS[a.network].label))]
  const tooManyMedia = mediaLimit !== null && media.length > mediaLimit
  const pastTime = scheduledAt !== null && scheduledAt <= Date.now() + 60_000
  const localError = overAccounts.length > 0 || mediaProblems.length > 0 || tooManyMedia
  const serverErrors = (issues ?? []).filter((issue) => issue.level === 'error')

  const blockReason = (() => {
    if (accountIds.length === 0) return '게시할 계정을 골라 주세요.'
    if (empty) return '문구나 사진·영상을 넣어 주세요.'
    if (localError || serverErrors.length > 0) return '확인할 점의 오류를 먼저 고쳐 주세요.'
    if (uploading > 0) return '파일을 다 올릴 때까지 기다려 주세요.'
    return null
  })()
  const scheduleBlock = blockReason ?? (scheduledAt === null ? '예약 시각을 정해 주세요.' : pastTime ? '지금보다 뒤의 시각을 골라 주세요.' : null)
  const draftBlock = empty ? '저장할 내용이 없습니다.' : uploading > 0 ? '파일을 다 올릴 때까지 기다려 주세요.' : null

  function buildInput(status: 'draft' | 'scheduled', at: Millis | null = scheduledAt): PlannedPostInput {
    const cleanOverrides: Record<string, string> = {}
    for (const id of accountIds) {
      const value = overrides[String(id)]
      if (value && value.trim()) cleanOverrides[String(id)] = value
    }
    return {
      text,
      media,
      link: linkText,
      account_ids: accountIds,
      overrides: cleanOverrides,
      scheduled_at: at,
      status,
      note: note.trim(),
      labels: labels.split(',').map((label) => label.trim()).filter(Boolean),
    }
  }

  // ── 저장하지 않은 변경 확인 ──
  const formKey = JSON.stringify([accountIds, text, overrides, media, linkText, when, labels, note])
  const savedKey = useRef(formKey)
  const dirty = editable && formKey !== savedKey.current

  // ── 서버 검사(입력이 멈추고 0.4초 뒤) ──
  const validateKey = JSON.stringify(buildInput(scheduledAt !== null ? 'scheduled' : 'draft'))
  useEffect(() => {
    if (!editable) return
    const input = JSON.parse(validateKey) as PlannedPostInput
    if (input.account_ids.length === 0 && !input.text.trim() && input.media.length === 0) {
      setIssues(null)
      setChecking(false)
      return
    }
    let cancelled = false
    setChecking(true)
    const timer = setTimeout(async () => {
      try {
        const result = await request<ValidationIssue[]>('POST', `/brands/${brand.id}/planned/validate`, input)
        if (!cancelled) {
          setIssues(result)
          setCheckFailed(false)
        }
      } catch {
        if (!cancelled) {
          setIssues(null)
          setCheckFailed(true)
        }
      } finally {
        if (!cancelled) setChecking(false)
      }
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [validateKey, brand.id, editable])

  // ── 닫기: 저장하지 않은 내용이 있으면 먼저 묻는다 ──
  const closing = useRef(false)
  const requestClose = async () => {
    if (closing.current) return
    if (dirty) {
      closing.current = true
      const ok = await confirmDialog({
        title: '저장하지 않고 닫을까요?',
        message: '작성 중인 내용이 사라집니다.',
        confirmLabel: '닫기',
        danger: true,
      })
      closing.current = false
      if (!ok) return
    }
    onClose()
  }
  // 모달은 onClose가 바뀌면 포커스를 처음 입력칸으로 옮기므로, 늘 같은 함수를 넘긴다.
  const closeRef = useRef(requestClose)
  closeRef.current = requestClose
  const stableClose = useCallback(() => void closeRef.current(), [])

  /** 다른 화면으로 갈 때도 저장하지 않은 내용을 먼저 확인한다. */
  async function goTo(path: string) {
    if (dirty) {
      const ok = await confirmDialog({
        title: '저장하지 않고 이동할까요?',
        message: '작성 중인 내용이 사라집니다.',
        confirmLabel: '이동',
        danger: true,
      })
      if (!ok) return
    }
    onClose()
    navigate(path)
  }

  // ── 계정·탭 ──
  function changeAccounts(ids: ID[]) {
    setAccountIds(ids)
    if (tab !== 'common' && !ids.includes(tab)) setTab('common')
  }

  function setOwnText(id: ID, value: string | null) {
    setOverrides((prev) => {
      const next = { ...prev }
      if (value === null) delete next[String(id)]
      else next[String(id)] = value
      return next
    })
  }

  // ── 미디어 ──
  async function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    const list = [...files]
    setUploading((n) => n + list.length)
    for (const file of list) {
      try {
        const item = await uploadFile(file)
        setMedia((prev) => [...prev, { ...item, alt: item.alt ?? '' }])
      } catch (error) {
        toast(`${file.name}: ${(error as Error).message}`, 'error')
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }

  // ── 추천 시간 ──
  async function suggestTime() {
    // 직접 게시 계정은 반응 기록이 없어 추천 근거에서 뺀다.
    const measured = selected.filter((account) => account.mode !== 'manual')
    if (measured.length === 0) {
      toast(selected.length === 0 ? '추천 시간을 보려면 계정을 먼저 골라 주세요.' : '직접 게시 계정은 반응 기록이 없어 추천 시간을 계산할 수 없습니다.', 'error')
      return
    }
    setSuggesting(true)
    try {
      const to = todayIn(tz)
      const from = addDays(to, -29)
      const results = await Promise.all(
        measured.map((account) => request<AccountAnalytics>('GET', `/accounts/${account.id}/analytics${qs({ from, to })}`)),
      )
      const slots = new Map<string, { weekday: number; hour: number; score: number }>()
      for (const result of results) {
        for (const top of result.best_times.top) {
          const key = `${top.weekday}-${top.hour}`
          const found = slots.get(key)
          if (found) found.score += top.score
          else slots.set(key, { weekday: top.weekday, hour: top.hour, score: top.score })
        }
      }
      if (slots.size === 0) {
        toast('아직 추천할 만한 기록이 없습니다.', 'error')
        return
      }
      const now = Date.now()
      let best: { at: Millis; weekday: number; hour: number; score: number } | null = null
      for (const slot of slots.values()) {
        const at = nextOccurrence(slot.weekday, slot.hour, now, tz)
        if (!best || at < best.at || (at === best.at && slot.score > best.score)) best = { at, ...slot }
      }
      if (!best) return
      setWhen(toLocalInput(best.at, tz))
      setSuggestion(
        `${dateTimeLabel(best.at, tz)} — 최근 30일 기록에서 반응이 좋았던 ${WEEKDAYS_KO[best.weekday]}요일 ${hourLabel(best.hour)} 중 가장 가까운 시각입니다.`,
      )
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setSuggesting(false)
    }
  }

  // ── AI ──
  const aiReady = state.ai.available

  async function composeWithAi(brief: string, tone: string, hashtags: boolean) {
    setAiBusy(true)
    try {
      const result = await request<ComposeResult>('POST', '/ai/compose', {
        brand_id: brand.id,
        brief,
        account_ids: accountIds,
        tone: tone || undefined,
        include_hashtags: hashtags,
      })
      const drafts = result.drafts.filter((draft) => accountIds.includes(draft.account_id))
      if (drafts.length === 0) {
        toast('초안을 받지 못했습니다. 주제를 조금 더 자세히 적어 주세요.', 'error')
        return
      }
      setUndo({ label: 'AI 초안', text, overrides })
      if (accountIds.length === 1) {
        setText(drafts[0].text)
        setTab('common')
      } else {
        const next = { ...overrides }
        for (const draft of drafts) next[String(draft.account_id)] = draft.text
        setOverrides(next)
        if (!text.trim()) setText(drafts[0].text)
        setTab(drafts[0].account_id)
      }
      setAiMode(null)
      if (result.note) toast(result.note)
      toast('AI 초안을 넣었습니다. 올리기 전에 내용을 꼭 확인해 주세요.')
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setAiBusy(false)
    }
  }

  async function improveWithAi(instruction: string) {
    const source = tab === 'common' ? text : ownText(tab).trim() ? ownText(tab) : text
    if (!source.trim()) {
      toast('다듬을 문구가 없습니다. 먼저 문구를 써 주세요.', 'error')
      return
    }
    const network = tab === 'common' ? (selected.length === 1 ? selected[0].network : undefined) : accountOf(brand, tab)?.network
    setAiBusy(true)
    try {
      const result = await request<{ text: string }>('POST', '/ai/improve', { brand_id: brand.id, text: source, network, instruction })
      setUndo({ label: 'AI 다듬기', text, overrides })
      if (tab === 'common') setText(result.text)
      else setOwnText(tab, result.text)
      setAiMode(null)
      toast('문구를 다듬었습니다. 마음에 들지 않으면 되돌릴 수 있습니다.')
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setAiBusy(false)
    }
  }

  function restoreUndo() {
    if (!undo) return
    setText(undo.text)
    setOverrides(undo.overrides)
    setUndo(null)
  }

  // ── 저장·게시 ──
  async function save(kind: 'draft' | 'scheduled' | 'publish') {
    if (busy) return
    if (kind === 'publish') {
      const ok = await confirmDialog({
        title: '지금 게시할까요?',
        message: (
          <>
            선택한 계정 {selected.length}개에 바로 올라갑니다.
            {demoAccounts.length > 0 && ' 데모 계정은 실제로 올라가지 않고 결과만 기록됩니다.'}
            {manualAccounts.length > 0 && ' 직접 게시 계정은 저절로 올라가지 않고, 글과 사진을 꺼내 올리는 화면이 열립니다.'}
          </>
        ),
        confirmLabel: '지금 게시',
      })
      if (!ok) return
    }
    setBusy(kind)
    const input = buildInput(kind === 'scheduled' ? 'scheduled' : 'draft', kind === 'publish' ? null : scheduledAt)
    let saved: PlannedPost | null = null
    try {
      const result = current
        ? await request<SaveResult>('PATCH', `/planned/${current.id}`, input)
        : await request<SaveResult>('POST', `/brands/${brand.id}/planned`, input)
      saved = result.post
      savedKey.current = formKey
      if (kind === 'publish') {
        const published = await request<PlannedPost>('POST', `/planned/${saved.id}/publish`)
        const summary = publishSummary(published)
        toast(summary.text, summary.tone)
        await client.invalidateQueries()
        if (current) setCurrent(published)
        else onSaved(published)
        return
      }
      toast(kind === 'scheduled' && scheduledAt !== null ? `${dateTimeLabel(scheduledAt, tz)}에 게시되도록 예약했습니다.` : '초안을 저장했습니다.')
      const warnings = result.warnings.filter((warning) => warning.level === 'warning')
      if (warnings.length > 0) toast(`확인할 점 ${warnings.length}개: ${warnings[0].message}`)
      await client.invalidateQueries()
      onClose()
    } catch (error) {
      toast((error as Error).message, 'error')
      // 저장은 됐는데 게시가 실패했다면 그 글을 이어서 편집하게 한다.
      if (saved && !current) {
        await client.invalidateQueries()
        onSaved(saved)
      }
    } finally {
      setBusy(null)
    }
  }

  async function retry() {
    if (!current || busy) return
    setBusy('retry')
    try {
      const result = await request<PlannedPost>('POST', `/planned/${current.id}/publish`)
      setCurrent(result)
      const summary = publishSummary(result)
      toast(summary.text, summary.tone)
      await client.invalidateQueries()
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  async function duplicate() {
    if (!current || busy) return
    if (dirty) {
      const ok = await confirmDialog({
        title: '저장하지 않은 내용이 있습니다',
        message: '복제하면 지금 고친 내용은 저장되지 않습니다. 저장된 글을 기준으로 복제할까요?',
        confirmLabel: '복제',
      })
      if (!ok) return
    }
    setBusy('duplicate')
    try {
      const copy = await request<PlannedPost>('POST', `/planned/${current.id}/duplicate`)
      toast('초안으로 복제했습니다. 이어서 고칠 수 있습니다.')
      await client.invalidateQueries()
      onReplace(copy)
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  async function remove() {
    if (!current || busy) return
    const published = current.targets.some((target) => target.status === 'published')
    const ok = await confirmDialog({
      title: '이 게시물을 삭제할까요?',
      message: published
        ? '올림의 기록만 지워집니다. 이미 소셜 네트워크에 올라간 글은 그대로 남습니다.'
        : '삭제하면 되돌릴 수 없습니다.',
      confirmLabel: '삭제',
      danger: true,
    })
    if (!ok) return
    setBusy('delete')
    try {
      await request('DELETE', `/planned/${current.id}`)
      toast('게시물을 삭제했습니다.')
      await client.invalidateQueries()
      onClose()
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  // ── 게시가 끝난 글: 결과 보기 ──
  if (current && !editable) {
    const failed = current.status === 'failed' || current.status === 'partial'
    return (
      <Modal
        title="게시 결과"
        onClose={stableClose}
        wide
        footer={
          <>
            <div className="cp-foot-left">
              <button className="btn btn-danger btn-sm" onClick={remove} disabled={!!busy}>
                <Trash2 size={14} /> 삭제
              </button>
            </div>
            <button className="btn" onClick={duplicate} disabled={!!busy}>
              {busy === 'duplicate' ? <Spinner size={14} /> : <Copy size={15} />} 복제해 새로 쓰기
            </button>
            {failed && (
              <button className="btn btn-primary" onClick={retry} disabled={!!busy}>
                {busy === 'retry' ? <Spinner size={14} /> : <RefreshCw size={15} />} 실패한 계정 다시 시도
              </button>
            )}
            {!failed && (
              <button className="btn" onClick={onClose}>
                닫기
              </button>
            )}
          </>
        }
      >
        <ResultView
          post={current}
          onUpdate={(updated) => {
            setCurrent(updated)
            void client.invalidateQueries()
          }}
        />
      </Modal>
    )
  }

  // ── 쓰기·편집 ──
  const tabAccount = tab === 'common' ? null : accountOf(brand, tab) ?? null
  const counters = selected.map((account) => ({ account, ...counterOf(account) }))

  return (
    <Modal
      title={current ? '게시물 편집' : '새 게시물'}
      onClose={stableClose}
      wide
      footer={
        <>
          <div className="cp-foot-left">
            {current && (
              <button className="btn btn-danger btn-sm" onClick={remove} disabled={!!busy}>
                {busy === 'delete' ? <Spinner size={14} /> : <Trash2 size={14} />} 삭제
              </button>
            )}
            {current && (
              <button className="btn btn-ghost btn-sm" onClick={duplicate} disabled={!!busy}>
                {busy === 'duplicate' ? <Spinner size={14} /> : <Copy size={14} />} 복제
              </button>
            )}
          </div>
          <button className="btn" onClick={() => save('draft')} disabled={!!draftBlock || !!busy} title={draftBlock ?? undefined}>
            {busy === 'draft' ? <Spinner size={14} /> : <FileEdit size={15} />} {current?.status === 'scheduled' ? '초안으로 저장' : '초안 저장'}
          </button>
          <button className="btn" onClick={() => save('publish')} disabled={!!blockReason || !!busy} title={blockReason ?? undefined}>
            {busy === 'publish' ? <Spinner size={14} /> : <Send size={15} />} 지금 게시
          </button>
          <button className="btn btn-primary" onClick={() => save('scheduled')} disabled={!!scheduleBlock || !!busy} title={scheduleBlock ?? undefined}>
            {busy === 'scheduled' ? <Spinner size={14} /> : <CalendarClock size={15} />} 예약
          </button>
        </>
      }
    >
      <div className="cp-grid">
        <div className="cp-main">
          <section className="cp-section">
            <div className="cp-section-title">
              <span>게시할 계정</span>
              <span className="cp-hint">{selected.length > 0 ? `${selected.length}개 선택` : ''}</span>
            </div>
            {brand.accounts.length === 0 ? (
              <div className="notice">
                <Info size={16} />
                <span>
                  연결된 계정이 없습니다.{' '}
                  <button type="button" className="link-btn" onClick={() => void goTo('/connections')}>
                    계정 연결
                  </button>{' '}
                  화면에서 먼저 계정을 연결해 주세요.
                </span>
              </div>
            ) : (
              <AccountPicker accounts={brand.accounts} selected={accountIds} onChange={changeAccounts} disabled={unavailableReason} />
            )}
            {brand.accounts.length > 0 && accountIds.length === 0 && <p className="cp-hint" style={{ marginTop: 8 }}>올릴 계정을 하나 이상 골라 주세요.</p>}
            {demoAccounts.length > 0 && (
              <div className="notice warning" style={{ marginTop: 10 }}>
                <Info size={16} />
                <span>
                  데모 계정({demoAccounts.map((a) => `@${a.handle}`).join(', ')})은 실제로 올라가지 않고 결과만 기록됩니다.
                </span>
              </div>
            )}
            {manualAccounts.length > 0 && (
              <div className="notice" style={{ marginTop: 10 }}>
                <Hand size={16} />
                <span>
                  <strong>{manualAccounts.map((a) => `${NETWORKS[a.network].label} @${a.handle}`).join(', ')}</strong>에는 저절로 올라가지 않습니다. 시간이 되면 플래너에 '직접
                  게시 대기'로 뜨니, 글과 사진을 꺼내 직접 올려 주세요.
                </span>
              </div>
            )}
          </section>

          <section className="cp-section">
            <div className="cp-section-title">
              <span>문구</span>
              <span className="cp-hint">계정 탭에서 그 계정에만 쓸 문구를 따로 정할 수 있습니다.</span>
            </div>
            <div className="cp-tabs" role="tablist" aria-label="문구 편집 대상">
              <button type="button" role="tab" aria-selected={tab === 'common'} className={cls('cp-tab', tab === 'common' && 'on')} onClick={() => setTab('common')}>
                공통 문구
              </button>
              {counters.map(({ account, count, max, over }) => (
                <button
                  key={account.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === account.id}
                  className={cls('cp-tab', tab === account.id && 'on')}
                  onClick={() => setTab(account.id)}
                  title={over ? `${NETWORKS[account.network].label} 글자 수 제한(${num(max)}자)을 넘었습니다` : undefined}
                >
                  <NetworkIcon network={account.network} size={16} />@{account.handle}
                  {ownText(account.id).trim() && <span className="badge badge-accent cp-own">개별</span>}
                  <span className={cls('cp-count', over && 'over')}>
                    {num(count)}/{num(max)}
                  </span>
                  {over && <AlertTriangle size={13} color="var(--critical-text)" aria-label="글자 수 초과" />}
                </button>
              ))}
            </div>

            {tab === 'common' || !tabAccount ? (
              <>
                <textarea
                  className="textarea cp-textarea"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  placeholder="무엇을 올릴까요? 모든 계정에 함께 쓰는 문구입니다."
                  aria-label="공통 문구"
                />
                {counters.length > 0 && (
                  <div className="cp-under">
                    <div className="cp-counters" aria-label="계정별 글자 수">
                      {counters.map(({ account, count, max, over }) => (
                        <span key={account.id} className={cls('cp-counter', over && 'over')}>
                          <NetworkIcon network={account.network} size={14} />
                          {num(count)}/{num(max)}
                          {over && ' 초과'}
                          {ownText(account.id).trim() ? ' (개별 문구)' : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {manualAccounts.some((account) => account.network === 'naver_blog' && !ownText(account.id).trim()) && <BlogTitleHint text={composedText(text, linkText)} />}
              </>
            ) : (
              <>
                <textarea
                  className="textarea cp-textarea"
                  value={ownText(tabAccount.id)}
                  onChange={(event) => setOwnText(tabAccount.id, event.target.value)}
                  placeholder={text ? `비워 두면 공통 문구가 그대로 올라갑니다.\n\n${text}` : `@${tabAccount.handle}에만 쓸 문구`}
                  aria-label={`@${tabAccount.handle} 전용 문구`}
                />
                <div className="cp-under">
                  <span className="cp-hint">
                    {ownText(tabAccount.id).trim()
                      ? `@${tabAccount.handle}에는 이 문구가 올라갑니다.`
                      : `비워 두면 @${tabAccount.handle}에도 공통 문구가 올라갑니다.`}
                  </span>
                  {ownText(tabAccount.id).trim() ? (
                    <button type="button" className="link-btn small" onClick={() => setOwnText(tabAccount.id, null)}>
                      공통 문구로 되돌리기
                    </button>
                  ) : (
                    text && (
                      <button type="button" className="link-btn small" onClick={() => setOwnText(tabAccount.id, text)}>
                        공통 문구 가져와 고치기
                      </button>
                    )
                  )}
                </div>
                {counterOf(tabAccount).over && (
                  <div className="cp-warn">
                    <AlertTriangle size={14} />
                    {NETWORKS[tabAccount.network].label}는 {num(NETWORKS[tabAccount.network].maxChars)}자까지 올릴 수 있습니다. 지금 {num(counterOf(tabAccount).count)}자입니다.
                  </div>
                )}
                {tabAccount.network === 'naver_blog' && <BlogTitleHint text={composedText(effectiveText(tabAccount.id), linkText)} />}
              </>
            )}

            <div className="row wrap" style={{ marginTop: 10 }}>
              <button
                type="button"
                className={cls('btn btn-sm', aiMode === 'compose' && 'btn-primary')}
                disabled={!aiReady || aiBusy}
                onClick={() => setAiMode(aiMode === 'compose' ? null : 'compose')}
              >
                <Sparkles size={14} /> AI 초안 쓰기
              </button>
              <button
                type="button"
                className={cls('btn btn-sm', aiMode === 'improve' && 'btn-primary')}
                disabled={!aiReady || aiBusy}
                onClick={() => setAiMode(aiMode === 'improve' ? null : 'improve')}
              >
                <Wand2 size={14} /> AI로 다듬기
              </button>
              {undo && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={restoreUndo}>
                  <Undo2 size={14} /> {undo.label} 되돌리기
                </button>
              )}
            </div>
            {!aiReady && (
              <p className="cp-hint" style={{ marginTop: 6 }}>
                AI 기능을 쓰려면{' '}
                <button type="button" className="link-btn" onClick={() => void goTo('/ai')}>
                  AI · MCP
                </button>{' '}
                화면에서 쓸 AI(Claude 또는 Grok)를 고르고 API 키를 넣어 주세요.
              </p>
            )}
            {aiMode === 'compose' && (
              <ComposePanel
                busy={aiBusy}
                needAccounts={accountIds.length === 0}
                onCancel={() => setAiMode(null)}
                onSubmit={composeWithAi}
              />
            )}
            {aiMode === 'improve' && (
              <ImprovePanel
                busy={aiBusy}
                target={tabAccount ? `@${tabAccount.handle} 문구` : '공통 문구'}
                onCancel={() => setAiMode(null)}
                onSubmit={improveWithAi}
              />
            )}
          </section>

          <section className="cp-section">
            <div className="cp-section-title">
              <span>사진·영상</span>
              <span className="cp-hint">
                {mediaLimit === null ? '여러 개를 한 번에 올릴 수 있습니다.' : `선택한 계정 기준 최대 ${mediaLimit}개 (${limitingNetworks.join(', ')})`}
              </span>
            </div>
            <div
              className={cls('cp-drop', dragOver && 'over')}
              role="button"
              tabIndex={0}
              onClick={() => fileRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  fileRef.current?.click()
                }
              }}
              onDragOver={(event) => {
                event.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => {
                event.preventDefault()
                setDragOver(false)
                void addFiles(event.dataTransfer.files)
              }}
            >
              <ImagePlus size={20} />
              <span>사진·영상을 끌어다 놓거나 눌러서 고르세요</span>
              {uploading > 0 && (
                <span className="row small">
                  <Spinner size={14} /> {uploading}개 올리는 중
                </span>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*,video/*"
              multiple
              hidden
              onChange={(event) => {
                void addFiles(event.target.files)
                event.target.value = ''
              }}
            />
            {media.length > 0 && (
              <div className="cp-media">
                {media.map((item, index) => (
                  <div className="cp-media-item" key={`${item.url}-${index}`}>
                    {item.kind === 'image' ? <img src={item.url} alt={item.alt || '첨부한 사진'} /> : <video src={item.url} muted preload="metadata" />}
                    {item.kind === 'video' && (
                      <span className="cp-media-kind">
                        <Film size={11} /> 영상
                      </span>
                    )}
                    <button
                      type="button"
                      className="cp-media-remove"
                      aria-label={`${item.name ?? (item.kind === 'image' ? '사진' : '영상')} 빼기`}
                      onClick={() => setMedia(media.filter((_, i) => i !== index))}
                    >
                      <X size={14} />
                    </button>
                    {item.kind === 'image' && (
                      <input
                        className="input"
                        value={item.alt}
                        placeholder="대체 텍스트(사진 설명)"
                        aria-label="대체 텍스트"
                        onChange={(event) => setMedia(media.map((m, i) => (i === index ? { ...m, alt: event.target.value } : m)))}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
            {mediaProblems.map((message) => (
              <div className="cp-warn" key={message}>
                <AlertTriangle size={14} /> {message}
              </div>
            ))}
            {tooManyMedia && (
              <div className="cp-warn">
                <AlertTriangle size={14} /> 첨부가 {media.length}개입니다. {limitingNetworks.join(', ')}에는 {mediaLimit}개까지만 올릴 수 있습니다.
              </div>
            )}
          </section>
        </div>

        <aside className="cp-side">
          <Field
            label="예약 시각"
            htmlFor="cp-when"
            hint={`${tz} 기준 (${offsetLabel(tz)})`}
          >
            <input
              id="cp-when"
              type="datetime-local"
              className="input"
              value={when}
              min={toLocalInput(Date.now(), tz)}
              onChange={(event) => {
                setWhen(event.target.value)
                setSuggestion(null)
              }}
            />
            <div className="row wrap">
              <button type="button" className="btn btn-sm" onClick={suggestTime} disabled={suggesting || selected.length === 0}>
                {suggesting ? <Spinner size={14} /> : <Clock size={14} />} 추천 시간
              </button>
              {when && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setWhen('')
                    setSuggestion(null)
                  }}
                >
                  시각 지우기
                </button>
              )}
            </div>
            {suggestion && <div className="cp-suggestion">{suggestion}</div>}
            {pastTime && (
              <div className="cp-warn">
                <AlertTriangle size={14} /> 지난 시각입니다. 예약하려면 지금보다 뒤의 시각을 골라 주세요.
              </div>
            )}
          </Field>

          <Field label="링크" htmlFor="cp-link" hint="본문 끝에 붙어 올라갑니다.">
            <input id="cp-link" className="input" type="url" value={link} placeholder="https://" onChange={(event) => setLink(event.target.value)} />
          </Field>

          <Field label="라벨" htmlFor="cp-labels" hint="쉼표로 나눠 여러 개를 쓸 수 있습니다. 예: 신메뉴, 12월 이벤트">
            <input id="cp-labels" className="input" value={labels} onChange={(event) => setLabels(event.target.value)} />
          </Field>

          <Field label="메모" htmlFor="cp-note" hint="팀 안에서만 보이고 게시되지 않습니다.">
            <textarea id="cp-note" className="textarea" style={{ minHeight: 70 }} value={note} onChange={(event) => setNote(event.target.value)} />
          </Field>

          <div className="cp-issues" aria-live="polite">
            <div className="row between">
              <strong>확인할 점</strong>
              {checking && <Spinner size={14} />}
            </div>
            {issues === null ? (
              <div className="muted">
                {checkFailed ? '지금은 서버 확인을 할 수 없습니다. 저장할 때 다시 확인합니다.' : '계정과 문구를 넣으면 올리기 전에 확인할 점을 알려 드립니다.'}
              </div>
            ) : issues.length === 0 ? (
              <div className="cp-issue cp-ok">
                <CheckCircle2 size={14} /> 문제가 없습니다.
              </div>
            ) : (
              issues.map((issue, index) => {
                const account = issue.account_id === null ? undefined : accountOf(brand, issue.account_id)
                return (
                  <div key={index} className={cls('cp-issue', issue.level)}>
                    {issue.level === 'error' ? <AlertTriangle size={14} aria-label="오류" /> : <Info size={14} aria-label="주의" />}
                    <span>
                      {account && (
                        <span className="row" style={{ display: 'inline-flex', gap: 4, marginRight: 4 }}>
                          <NetworkIcon network={account.network} size={14} />@{account.handle}
                        </span>
                      )}
                      {issue.message}
                    </span>
                  </div>
                )
              })
            )}
          </div>
        </aside>
      </div>
    </Modal>
  )

}

function ComposePanel({ busy, needAccounts, onSubmit, onCancel }: {
  busy: boolean
  needAccounts: boolean
  onSubmit: (brief: string, tone: string, hashtags: boolean) => void
  onCancel: () => void
}) {
  const [brief, setBrief] = useState('')
  const [tone, setTone] = useState('')
  const [hashtags, setHashtags] = useState(true)
  return (
    <div className="cp-ai">
      <Field label="무엇에 대해 쓸까요?" htmlFor="cp-brief" hint="AI가 선택한 계정마다 글자 수 제한과 브랜드 말투에 맞춰 초안을 씁니다.">
        <textarea
          id="cp-brief"
          className="textarea"
          style={{ minHeight: 80 }}
          value={brief}
          placeholder="예: 12월 신메뉴 딸기 라테 출시, 첫 주는 20% 할인"
          onChange={(event) => setBrief(event.target.value)}
        />
      </Field>
      <div className="row wrap" style={{ marginTop: 10 }}>
        <select className="select inline" value={tone} onChange={(event) => setTone(event.target.value)} aria-label="말투">
          <option value="">브랜드 기본 말투</option>
          {TONES.map((item) => (
            <option key={item} value={item}>{item}</option>
          ))}
        </select>
        <label className="check small">
          <input type="checkbox" checked={hashtags} onChange={(event) => setHashtags(event.target.checked)} /> 해시태그 넣기
        </label>
        <span className="spacer" />
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>닫기</button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={!brief.trim() || busy || needAccounts}
          title={needAccounts ? '계정을 먼저 골라 주세요.' : undefined}
          onClick={() => onSubmit(brief.trim(), tone, hashtags)}
        >
          {busy ? <Spinner size={14} /> : <Sparkles size={14} />} 초안 받기
        </button>
      </div>
      {needAccounts && <p className="cp-hint" style={{ marginTop: 6 }}>초안을 받으려면 게시할 계정을 먼저 골라 주세요.</p>}
    </div>
  )
}

function ImprovePanel({ busy, target, onSubmit, onCancel }: {
  busy: boolean
  target: string
  onSubmit: (instruction: string) => void
  onCancel: () => void
}) {
  const [instruction, setInstruction] = useState('')
  return (
    <div className="cp-ai">
      <div className="cp-hint" style={{ marginBottom: 8 }}>{target}을(를) 어떻게 다듬을까요?</div>
      <div className="cp-quick">
        {QUICK_FIXES.map((item) => (
          <button key={item} type="button" className="chip" disabled={busy} onClick={() => onSubmit(item)}>
            {item}
          </button>
        ))}
      </div>
      <div className="row">
        <input
          className="input"
          value={instruction}
          placeholder="직접 지시하기 (예: 첫 문장을 질문으로 바꿔 줘)"
          aria-label="다듬기 지시"
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && instruction.trim() && !busy) {
              event.preventDefault()
              onSubmit(instruction.trim())
            }
          }}
        />
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>닫기</button>
        <button type="button" className="btn btn-primary btn-sm" disabled={!instruction.trim() || busy} onClick={() => onSubmit(instruction.trim())}>
          {busy ? <Spinner size={14} /> : <Wand2 size={14} />} 다듬기
        </button>
      </div>
    </div>
  )
}

/** 작성기 안내: 네이버 블로그는 첫 줄이 제목, 나머지가 본문이다. */
function BlogTitleHint({ text }: { text: string }) {
  const { title, body } = splitTitleBody(text)
  return (
    <div className="cp-blog-hint">
      <NetworkIcon network="naver_blog" size={14} />
      <span>
        네이버 블로그는 <strong>첫 줄이 제목</strong>, 둘째 줄부터 본문입니다.{' '}
        {title ? (
          <>
            제목: <span className="cp-blog-title">{title}</span>
          </>
        ) : (
          <span className="cp-blog-missing">첫 줄에 제목을 써 주세요.</span>
        )}
        {title && !body.trim() && <span className="cp-blog-missing"> 제목 아래에 본문을 써 주세요.</span>}
      </span>
    </div>
  )
}

/** 게시가 끝났거나 진행 중인 글: 계정별 결과 */
function ResultView({ post, onUpdate }: { post: PlannedPost; onUpdate: (post: PlannedPost) => void }) {
  const { brand } = useBrand()
  const tz = brand.timezone
  const hasDemo = post.targets.some((target) => accountOf(brand, target.account_id)?.mode === 'demo')
  const manualTargets = post.targets.filter((target) => target.status === 'manual')
  // 모두 직접 올릴 차례면 글·사진·계정이 위 화면에 이미 다 있어 아래에 되풀이하지 않는다.
  const onlyManual = manualTargets.length > 0 && manualTargets.length === post.targets.length
  const [undoing, setUndoing] = useState<ID | null>(null)

  async function undoManual(targetId: ID) {
    const ok = await confirmDialog({
      title: '게시 완료 표시를 되돌릴까요?',
      message: '다시 직접 게시 대기가 됩니다. 이미 올린 글은 그대로 남아 있습니다.',
      confirmLabel: '되돌리기',
    })
    if (!ok) return
    setUndoing(targetId)
    try {
      onUpdate(await request<PlannedPost>('POST', `/targets/${targetId}/manual-undo`))
      toast('게시 완료 표시를 되돌렸습니다.')
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setUndoing(null)
    }
  }
  return (
    <div className="stack lg">
      <div className="row wrap">
        <StatusBadge status={post.status} />
        <span className="muted small">
          {post.published_at
            ? `${dateTimeLabel(post.published_at, tz)} 게시`
            : post.scheduled_at
              ? `${dateTimeLabel(post.scheduled_at, tz)} ${post.status === 'manual' ? '게시 시각 · 직접 올리기를 기다리는 중' : '예정'}`
              : ''}
        </span>
        {post.source === 'mcp' && <span className="badge">MCP로 만든 글</span>}
        {post.source === 'ai' && <span className="badge">AI로 만든 글</span>}
      </div>
      {post.status === 'publishing' && (
        <div className="notice accent">
          <Loader2 size={16} />
          <span>지금 게시하고 있습니다. 결과가 나오면 이 화면이 바로 바뀝니다.</span>
        </div>
      )}
      {manualTargets.map((target) => (
        <ManualPublishPanel key={target.id} post={post} target={target} onUpdate={onUpdate} />
      ))}
      {hasDemo && (
        <div className="notice warning">
          <Info size={16} />
          <span>데모 계정은 실제로 올라가지 않고 결과만 기록됩니다.</span>
        </div>
      )}
      {!onlyManual && (
        <div>
          <div className="cp-result-text">{post.text || <span className="faint">(공통 문구 없음)</span>}</div>
          {post.media.length > 0 && (
            <div className="cp-result-media">
              {post.media.map((item, index) =>
                item.kind === 'image' ? <img key={index} src={item.url} alt={item.alt || '첨부한 사진'} /> : <video key={index} src={item.url} muted preload="metadata" />,
              )}
            </div>
          )}
          {post.link && (
            <div className="small" style={{ marginTop: 8 }}>
              링크: <ExternalLink href={post.link}>{post.link}</ExternalLink>
            </div>
          )}
        </div>
      )}
      {!onlyManual && (
        <div className="table-wrap">
          <table className="table cp-results">
            <thead>
              <tr>
                <th>계정</th>
                <th>상태</th>
                <th>결과</th>
                <th className="num">시도</th>
              </tr>
            </thead>
            <tbody>
              {post.targets.map((target) => {
                const account = accountOf(brand, target.account_id)
                const status = TARGET_STATUS[target.status]
                const demo = account?.mode === 'demo'
                return (
                  <tr key={target.id}>
                    <td>
                      {account ? (
                        <AccountChip account={account} size={30} />
                      ) : (
                        <span className="row">
                          <NetworkIcon network={target.network} size={18} />@{target.handle}
                        </span>
                      )}
                      {target.text_override && <div className="tiny muted clamp-2" style={{ marginTop: 4, maxWidth: 320 }}>개별 문구: {target.text_override}</div>}
                    </td>
                    <td>
                      <span className={status.className}>
                        {status.icon}
                        {status.label}
                      </span>
                    </td>
                    <td>
                      {target.status === 'published' &&
                        (target.url && !demo ? (
                          <ExternalLink href={target.url}>올라간 글 보기</ExternalLink>
                        ) : (
                          <span className="muted small">{demo ? '데모 기록' : account?.mode === 'manual' ? '직접 게시 완료' : '게시됨'}</span>
                        ))}
                      {target.status === 'manual' && <span className="small cp-manual-text">위에서 글과 사진을 꺼내 직접 올려 주세요.</span>}
                      {target.published_at && <div className="tiny muted">{dateTimeLabel(target.published_at, tz)}</div>}
                      {target.status === 'published' && account?.mode === 'manual' && (
                        <button type="button" className="link-btn small" disabled={undoing !== null} onClick={() => void undoManual(target.id)}>
                          {undoing === target.id ? '되돌리는 중…' : '게시 완료 되돌리기'}
                        </button>
                      )}
                      {target.error && <div className="small" style={{ color: 'var(--critical-text)' }}>{target.error}</div>}
                      {target.status === 'pending' && !target.error && <span className="muted small">차례를 기다리는 중</span>}
                    </td>
                    <td className="num">{target.attempts}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {(post.note || post.labels.length > 0) && (
        <div className="small muted">
          {post.labels.length > 0 && <div>라벨: {post.labels.join(', ')}</div>}
          {post.note && <div className="pre-wrap">메모: {post.note}</div>}
        </div>
      )}
    </div>
  )
}

/**
 * 휴대폰의 공유 창으로 사진·영상을 바로 보낼 수 있으면 파일을 돌려준다(없으면 null → '받기' 링크를 쓴다).
 * 공유 창은 누른 바로 그때만 열 수 있어서 파일을 미리 받아 둔다.
 */
function useShareFiles(media: MediaItem[]): File[] | null {
  const [files, setFiles] = useState<File[] | null>(null)
  const key = media.map((item) => item.url).join('\n')
  const items = useRef(media)
  items.current = media
  useEffect(() => {
    setFiles(null)
    if (!key || typeof navigator.canShare !== 'function' || !window.matchMedia('(pointer: coarse)').matches) return
    let alive = true
    void (async () => {
      try {
        const list = await Promise.all(
          items.current.map(async (item, index) => {
            const response = await fetch(item.url)
            if (!response.ok) throw new Error('파일을 받지 못했습니다.')
            const blob = await response.blob()
            const ext = item.url.match(/\.(\w{2,5})(?:[?#]|$)/)?.[1] ?? (item.kind === 'image' ? 'jpg' : 'mp4')
            return new File([blob], item.name ?? `ollim-${index + 1}.${ext}`, { type: blob.type })
          }),
        )
        if (alive && navigator.canShare({ files: list })) setFiles(list)
      } catch {
        // 미리 받지 못하면 아래의 '받기' 링크를 쓴다.
      }
    })()
    return () => {
      alive = false
    }
  }, [key])
  return files
}

/**
 * 직접 올리기 화면. 올림은 그 SNS에 접속하지 않는다: 사용자가 글을 복사하고 사진을 받아 직접 올린 뒤 '게시 완료'를 누른다.
 * 네이버 블로그는 제목·본문·태그를 따로 복사한다.
 */
function ManualPublishPanel({ post, target, onUpdate }: { post: PlannedPost; target: PostTarget; onUpdate: (post: PlannedPost) => void }) {
  const { brand } = useBrand()
  const account = accountOf(brand, target.account_id)
  const network = target.network
  const label = NETWORKS[network].label
  const blog = network === 'naver_blog'
  const full = composedText(target.text_override ?? post.text, post.link)
  const { title, body } = splitTitleBody(full)
  const tags = blog ? hashtagsInOrder(full) : []
  const media = post.media
  const compose = manualCompose(network, target.handle, full)
  const files = useShareFiles(media)
  const [url, setUrl] = useState('')
  const [urlError, setUrlError] = useState('')
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  const id = `cp-manual-${target.id}`
  // AI로 쓴 글(앱 안의 AI·MCP로 연결한 AI)이거나 사진이 있으면 네이버의 'AI 활용 설정' 안내를 띄운다.
  const aiText = post.source === 'ai' || post.source === 'mcp'
  const where = blog ? '네이버 글쓰기' : label

  async function copy(text: string, what: string) {
    const ok = await copyText(text)
    // 받침이 있으면 '을', 없으면 '를'(제목을·본문을·태그를)
    const last = what.charCodeAt(what.length - 1)
    const object = `${what}${last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 === 0 ? '를' : '을'}`
    setStatus(ok ? `${object} 복사했습니다. ${where}에 붙여넣어 주세요.` : `${object} 복사하지 못했습니다. 위 글을 직접 선택해 복사해 주세요.`)
    if (!ok) toast('복사하지 못했습니다. 직접 선택해 복사해 주세요.', 'error')
  }

  async function share() {
    if (!files) return
    // 글은 공유 창에 넣지 않고 복사해 둔다. 함께 보내면 사진을 받지 않는 앱이 있다.
    const copied = full ? copyText(full) : Promise.resolve(false)
    try {
      await navigator.share({ files })
      setStatus((await copied) ? '보냈습니다. 글도 복사해 두었으니 앱에서 붙여 넣어 주세요.' : '보냈습니다.')
    } catch (error) {
      if ((error as Error).name !== 'AbortError') setStatus('보내지 못했습니다. 아래에서 파일을 받아 직접 올려 주세요.')
    }
  }

  async function done() {
    const trimmed = url.trim()
    if (trimmed && !isManualPostUrl(network, trimmed)) {
      setUrlError(blog ? 'https://blog.naver.com/ 또는 https://m.blog.naver.com/ 으로 시작하는 주소만 넣을 수 있습니다.' : `https로 시작하는 ${label} 주소만 넣을 수 있습니다.`)
      return
    }
    setUrlError('')
    setSaving(true)
    try {
      const updated = await request<PlannedPost>('POST', `/targets/${target.id}/manual-done`, trimmed ? { url: trimmed } : {})
      toast('게시 완료로 표시했습니다.')
      onUpdate(updated)
    } catch (error) {
      setUrlError((error as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const mediaStep = media.length > 0 && (
    <li>
      <div className="cp-manual-row">
        <span className="cp-manual-label">사진·영상 {media.length}개</span>
        {files && (
          <button type="button" className="btn btn-sm" onClick={() => void share()}>
            <Share2 size={14} /> 사진·영상 보내기
          </button>
        )}
      </div>
      <p className="tiny muted">
        {files ? `'사진·영상 보내기'를 누르고 ${label} 앱을 고르세요. 글도 함께 복사됩니다.` : `받아서 ${where}에 직접 넣어 주세요.`}
      </p>
      <ul className="cp-manual-media">
        {media.map((item, index) => (
          <li key={`${item.url}-${index}`}>
            {item.kind === 'image' ? <img src={item.url} alt={item.alt || `첨부 사진 ${index + 1}`} /> : <span className="cp-manual-video"><Film size={16} /></span>}
            <a href={item.url} download={item.name ?? true} target="_blank" rel="noopener noreferrer">
              <Download size={13} /> {item.name ?? `${item.kind === 'image' ? '사진' : '영상'} ${index + 1}`} 받기
            </a>
          </li>
        ))}
      </ul>
    </li>
  )

  return (
    <section className="cp-manual" aria-labelledby={`${id}-title`}>
      <div className="cp-manual-head">
        <NetworkIcon network={network} size={22} />
        <div className="grow">
          <h3 id={`${id}-title`}>{blog ? '네이버 블로그에 직접 발행하기' : `${label}에 직접 올리기`}</h3>
          <p className="tiny muted">
            {blog
              ? account ? `${account.display_name || account.handle} · blog.naver.com/${account.handle}` : target.handle
              : `${account?.display_name ? `${account.display_name} · ` : ''}@${target.handle}`}
          </p>
        </div>
        {blog && (
          <a className="btn btn-sm" href={compose.url} target="_blank" rel="noopener noreferrer">
            네이버 글쓰기 열기 <span className="sr-only">(새 탭)</span>
          </a>
        )}
      </div>

      {blog ? (
        <ol className="cp-manual-steps">
          <li>
            <div className="cp-manual-row">
              <span className="cp-manual-label">제목</span>
              <button type="button" className="btn btn-sm" onClick={() => void copy(title, '제목')} disabled={!title}>
                <Copy size={14} /> 제목 복사
              </button>
            </div>
            <div className="cp-manual-box" aria-label="제목 미리보기">{title || <span className="faint">(제목 없음)</span>}</div>
          </li>
          <li>
            <div className="cp-manual-row">
              <span className="cp-manual-label">본문</span>
              <button type="button" className="btn btn-sm" onClick={() => void copy(body, '본문')} disabled={!body}>
                <Copy size={14} /> 본문 복사
              </button>
            </div>
            <div className="cp-manual-box cp-manual-body" tabIndex={0} aria-label="본문 미리보기">{body || <span className="faint">(본문 없음)</span>}</div>
            <p className="tiny muted">문단과 빈 줄은 그대로 복사되고, 해시태그도 본문에 그대로 남습니다.</p>
          </li>
          {tags.length > 0 && (
            <li>
              <div className="cp-manual-row">
                <span className="cp-manual-label">태그</span>
                <button type="button" className="btn btn-sm" onClick={() => void copy(tags.map((tag) => `#${tag}`).join(' '), '태그')}>
                  <Copy size={14} /> 태그 복사
                </button>
              </div>
              <div className="cp-manual-box">{tags.map((tag) => `#${tag}`).join(' ')}</div>
              <p className="tiny muted">본문의 해시태그를 모은 것입니다. 네이버 글쓰기의 태그 칸에 넣을 때 쓰세요.</p>
            </li>
          )}
          {mediaStep}
        </ol>
      ) : (
        <ol className="cp-manual-steps">
          {mediaStep}
          {full && (
            <li>
              <div className="cp-manual-row">
                <span className="cp-manual-label">글</span>
                <button type="button" className="btn btn-sm" onClick={() => void copy(full, '글')}>
                  <Copy size={14} /> 글 복사
                </button>
              </div>
              <div className="cp-manual-box cp-manual-body" tabIndex={0} aria-label="글 미리보기">{full}</div>
            </li>
          )}
          <li>
            <div className="cp-manual-row">
              <span className="cp-manual-label">{label}에서 올리기</span>
              {/* 글을 미리 채워 주지 않는 곳은 여는 김에 글을 복사해 둔다. */}
              <a
                className="btn btn-sm"
                href={compose.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  if (!compose.prefilled && full) void copy(full, '글')
                }}
              >
                {label} 열기 <span className="sr-only">(새 탭)</span>
              </a>
            </div>
            <p className="tiny muted">
              {compose.prefilled
                ? `글이 채워진 창이 열립니다.${media.length > 0 ? ' 사진과 영상은 거기서 직접 붙여 주세요.' : ''}`
                : full ? '열면서 글을 복사해 둡니다. 붙여 넣고 올려 주세요.' : '받은 사진이나 영상을 올려 주세요.'}
            </p>
          </li>
        </ol>
      )}

      {blog && (aiText || media.some((item) => item.kind === 'image')) && (
        <div className="notice warning">
          <Info size={16} />
          <span>
            {aiText
              ? 'AI로 쓴 글입니다. 네이버 글쓰기의 \'AI 활용 설정\'을 체크해 주세요.'
              : 'AI로 만든 사진이 있다면 네이버 글쓰기의 \'AI 활용 설정\'을 체크해 주세요.'}
          </span>
        </div>
      )}

      <div className="cp-manual-done">
        <Field label="게시 주소 (선택)" htmlFor={`${id}-url`} error={urlError || undefined} hint="올린 글의 주소를 넣어 두면 게시 결과에서 바로 열 수 있습니다.">
          <input
            id={`${id}-url`}
            className="input"
            type="url"
            inputMode="url"
            placeholder={blog ? `https://blog.naver.com/${target.handle}/…` : 'https://…'}
            value={url}
            aria-invalid={!!urlError}
            onChange={(event) => {
              setUrl(event.target.value)
              setUrlError('')
            }}
          />
        </Field>
        <button type="button" className="btn btn-primary" onClick={() => void done()} disabled={saving}>
          {saving ? <Spinner size={14} /> : <CheckCircle2 size={15} />} 게시 완료
        </button>
      </div>
      {/* 복사 결과 알림. 화면 읽기 프로그램도 읽도록 늘 그려 두고 글만 바꾼다. */}
      <p className="tiny cp-manual-status" role="status" aria-live="polite">{status}</p>
    </section>
  )
}
