// 플래너: 게시물 저장·검사·예약 게시. 웹 화면·MCP·스케줄러가 같은 함수를 쓴다.

import { liveConnector, liveRef } from './connectors/index.ts'
import { ConnectorError } from './connectors/types.ts'
import { AppError, excerpt, getAccount, getBrand, isHttpUrl, logActivity, parseJson } from './domain.ts'
import type { AccountRow, Ctx } from './domain.ts'
import { isLocalMediaUrl, loadForPublish, mediaSize } from './media.ts'
import { NETWORKS, countChars } from './networks.ts'
import type { Network } from './networks.ts'
import { demoPublish } from './simulate.ts'
import { MINUTE, addDays, startOfDay, toZonedIso } from './time.ts'
import type { MediaItem, PlannedPost, PlannedPostInput, PlannedStatus, PostTarget, SaveResult, TargetStatus, ValidationIssue } from './types.ts'

interface PostDbRow {
  id: number
  brand_id: number
  text: string
  media: string
  link: string
  status: PlannedStatus
  scheduled_at: number | null
  published_at: number | null
  source: 'web' | 'mcp' | 'ai'
  note: string
  labels: string
  created_at: number
  updated_at: number
}

interface TargetDbRow {
  id: number
  post_id: number
  account_id: number
  text_override: string | null
  status: TargetStatus
  attempts: number
  next_attempt_at: number | null
  error: string
  external_id: string
  url: string
  published_at: number | null
  network: Network
  handle: string
}

const MAX_ATTEMPTS = 3

function hydrate(ctx: Ctx, rows: PostDbRow[]): PlannedPost[] {
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)
  const targets = ctx.db.all<TargetDbRow>(
    `SELECT t.*, a.network, a.handle FROM post_targets t JOIN accounts a ON a.id = t.account_id
     WHERE t.post_id IN (${ids.map(() => '?').join(',')}) ORDER BY t.id`,
    ...ids,
  )
  return rows.map((row) => ({
    id: row.id,
    brand_id: row.brand_id,
    text: row.text,
    media: parseJson<MediaItem[]>(row.media, []),
    link: row.link,
    status: row.status,
    scheduled_at: row.scheduled_at,
    published_at: row.published_at,
    source: row.source,
    note: row.note,
    labels: parseJson<string[]>(row.labels, []),
    created_at: row.created_at,
    updated_at: row.updated_at,
    targets: targets.filter((t) => t.post_id === row.id).map((t): PostTarget => ({
      id: t.id,
      account_id: t.account_id,
      network: t.network,
      handle: t.handle,
      text_override: t.text_override,
      status: t.status,
      error: t.error,
      url: t.url,
      published_at: t.published_at,
      attempts: t.attempts,
    })),
  }))
}

function postRow(ctx: Ctx, id: number): PostDbRow {
  const row = ctx.db.get<PostDbRow>('SELECT * FROM posts WHERE id = ?', id)
  if (!row) throw new AppError(404, `게시물(${id})을 찾을 수 없습니다.`)
  return row
}

export function getPlanned(ctx: Ctx, id: number): PlannedPost {
  return hydrate(ctx, [postRow(ctx, id)])[0]
}

/**
 * 플래너 게시물 목록. 기간을 주면 게시된 글(published·partial)은 게시 시각, 나머지는 예약 시각으로 거른다
 * (예약 시각이 없는 초안은 빠진다). 기간을 주지 않으면 전부.
 */
export function listPlanned(ctx: Ctx, brandId: number, query: { from?: string; to?: string; status?: PlannedStatus[]; limit?: number } = {}): PlannedPost[] {
  const brand = getBrand(ctx, brandId)
  const where = ['brand_id = ?']
  const params: (string | number)[] = [brandId]
  const when = "CASE WHEN status IN ('published','partial') THEN COALESCE(published_at, scheduled_at) ELSE scheduled_at END"
  if (query.from) {
    where.push(`${when} >= ?`)
    params.push(startOfDay(query.from, brand.timezone))
  }
  if (query.to) {
    where.push(`${when} < ?`)
    params.push(startOfDay(addDays(query.to, 1), brand.timezone))
  }
  if (query.status?.length) {
    where.push(`status IN (${query.status.map(() => '?').join(',')})`)
    params.push(...query.status)
  }
  const limit = Math.min(1000, Math.max(1, query.limit ?? 500))
  const rows = ctx.db.all<PostDbRow>(
    `SELECT * FROM posts WHERE ${where.join(' AND ')} ORDER BY COALESCE(${when}, created_at) LIMIT ?`,
    ...params, limit,
  )
  return hydrate(ctx, rows)
}

export function upcomingPosts(ctx: Ctx, brandId: number, limit = 5): PlannedPost[] {
  return hydrate(ctx, ctx.db.all<PostDbRow>(
    "SELECT * FROM posts WHERE brand_id = ? AND status IN ('scheduled','publishing') AND scheduled_at >= ? ORDER BY scheduled_at LIMIT ?",
    brandId, Date.now() - 10 * MINUTE, limit,
  ))
}

// ───────────── 입력 정리·검사 ─────────────

const PLANNED_STATUSES = ['draft', 'scheduled', 'publishing', 'published', 'partial', 'failed'] as const

export function parseStatuses(value: unknown): PlannedStatus[] | undefined {
  if (typeof value !== 'string' || !value) return undefined
  return value.split(',').map((s) => s.trim()).filter((s): s is PlannedStatus => (PLANNED_STATUSES as readonly string[]).includes(s))
}

/** 입력을 정리한다. 모양이 틀린 값은 여기서 막는다. */
export function normalizeInput(raw: PlannedPostInput): PlannedPostInput {
  const text = typeof raw.text === 'string' ? raw.text.replace(/\s+$/, '') : ''
  if (text.length > 70_000) throw new AppError(400, '문구가 너무 깁니다.')
  const media: MediaItem[] = (Array.isArray(raw.media) ? raw.media : []).slice(0, 10).map((m) => {
    if (!m || typeof m.url !== 'string' || (m.kind !== 'image' && m.kind !== 'video')) throw new AppError(400, '첨부 형식이 올바르지 않습니다.')
    if (!isLocalMediaUrl(m.url) && !isHttpUrl(m.url)) throw new AppError(400, `첨부 주소가 올바르지 않습니다: ${m.url}`)
    return { url: m.url, kind: m.kind, alt: typeof m.alt === 'string' ? m.alt.slice(0, 1000) : '', ...(typeof m.name === 'string' && { name: m.name.slice(0, 100) }) }
  })
  const ids = [...new Set((Array.isArray(raw.account_ids) ? raw.account_ids : []).map(Number))]
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new AppError(400, '계정 ID가 올바르지 않습니다.')
  const overrides: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw.overrides ?? {})) {
    if (ids.includes(Number(key)) && typeof value === 'string' && value.trim()) overrides[String(Number(key))] = value.replace(/\s+$/, '')
  }
  const scheduledAt = raw.scheduled_at === null || raw.scheduled_at === undefined ? null : Number(raw.scheduled_at)
  if (scheduledAt !== null && !Number.isFinite(scheduledAt)) throw new AppError(400, '예약 시각이 올바르지 않습니다.')
  const labels = (Array.isArray(raw.labels) ? raw.labels : []).filter((l): l is string => typeof l === 'string' && !!l.trim()).map((l) => l.trim().slice(0, 30)).slice(0, 10)
  return {
    text,
    media,
    link: typeof raw.link === 'string' ? raw.link.trim() : '',
    account_ids: ids,
    overrides,
    scheduled_at: scheduledAt,
    status: raw.status === 'scheduled' ? 'scheduled' : 'draft',
    note: typeof raw.note === 'string' ? raw.note.slice(0, 2000) : '',
    labels: [...new Set(labels)],
  }
}

/** 게시할 문구(링크가 본문에 없으면 끝에 붙인다. 게시할 때도 똑같이 붙인다) */
export function composedText(text: string, link: string): string {
  return link && !text.includes(link) ? `${text}\n\n${link}`.trim() : text
}

/**
 * 게시물 검사. strict(예약·게시)면 네트워크 규칙 위반이 오류이고,
 * 초안 저장이면 같은 위반을 경고로만 알려 미완성 글도 저장할 수 있게 한다.
 */
export async function validatePlanned(ctx: Ctx, brandId: number, raw: PlannedPostInput, options: { strict?: boolean; now?: number } = {}): Promise<ValidationIssue[]> {
  getBrand(ctx, brandId)
  const input = normalizeInput(raw)
  const now = options.now ?? Date.now()
  const strict = options.strict ?? input.status === 'scheduled'
  const issues: ValidationIssue[] = []
  const error = (message: string, accountId: number | null = null) => issues.push({ account_id: accountId, level: 'error', message })
  const warning = (message: string, accountId: number | null = null) => issues.push({ account_id: accountId, level: 'warning', message })
  // 네트워크 규칙 위반: 예약·게시 때는 오류, 초안일 때는 경고
  const rule = (message: string, accountId: number | null = null) => (strict ? error(message, accountId) : warning(`게시 전에 고쳐야 합니다: ${message}`, accountId))

  if (input.account_ids.length === 0) {
    if (input.status === 'scheduled') error('예약하려면 게시할 계정을 하나 이상 골라 주세요.')
    else warning('아직 게시할 계정을 고르지 않았습니다.')
  }
  if (!input.text.trim() && input.media.length === 0) error('문구나 첨부 중 하나는 있어야 합니다.')
  if (input.status === 'scheduled') {
    if (input.scheduled_at === null) error('예약 시각을 정해 주세요.')
    else if (input.scheduled_at < now - MINUTE) error('예약 시각이 이미 지났습니다. 지금 게시하거나 시각을 다시 정해 주세요.')
  }
  if (input.link && !isHttpUrl(input.link)) error('링크는 http:// 또는 https:// 로 시작해야 합니다.')
  for (const item of input.media) {
    if (item.url.startsWith('/media/') && (await mediaSize(ctx, item.url)) === null) error(`첨부 파일을 찾을 수 없습니다: ${item.name ?? item.url}`)
  }

  const images = input.media.filter((m) => m.kind === 'image')
  const videos = input.media.filter((m) => m.kind === 'video')
  let demoWarned = false
  for (const id of input.account_ids) {
    const account = ctx.db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id)
    if (!account || account.brand_id !== brandId) {
      error(`계정(${id})은 이 브랜드의 계정이 아닙니다.`)
      continue
    }
    const info = NETWORKS[account.network]
    const who = `${info.label} @${account.handle}`
    const text = composedText(input.overrides?.[String(id)] ?? input.text, input.link ?? '')
    if (account.status === 'paused') rule(`${who} 계정은 일시정지 상태입니다. 계정 연결 화면에서 다시 켜 주세요.`, id)
    if (account.status === 'error') warning(`${who} 계정 연결에 문제가 있어 게시가 실패할 수 있습니다: ${account.status_message}`, id)
    const count = countChars(account.network, text)
    if (count > info.maxChars) rule(`${who}: ${count.toLocaleString('ko-KR')}/${info.maxChars.toLocaleString('ko-KR')}자로 ${(count - info.maxChars).toLocaleString('ko-KR')}자 넘습니다.`, id)
    if (info.mediaRequired === 'image' && images.length === 0) rule(`${info.label}에는 사진이 꼭 필요합니다.`, id)
    if (info.mediaRequired === 'video' && videos.length === 0) rule(`${info.label}에는 동영상이 꼭 필요합니다.`, id)
    if (info.mediaRequired === 'any' && input.media.length === 0) rule(`${info.label}에는 사진이나 동영상이 꼭 필요합니다.`, id)
    if (input.media.length > info.maxMedia) rule(`${info.label}은 첨부를 ${info.maxMedia}개까지 올릴 수 있습니다.`, id)
    if (account.network === 'instagram' && input.link) warning('Instagram 본문의 링크는 눌리지 않습니다. 스마트 링크(프로필 링크)를 함께 쓰세요.', id)
    if (account.mode === 'live' && account.network === 'bluesky') {
      if (videos.length) rule('Bluesky 동영상 게시는 아직 지원하지 않습니다. 사진만 올려 주세요.', id)
      for (const image of images) {
        const size = await mediaSize(ctx, image.url)
        if (size !== null && size > 1_000_000) rule(`Bluesky는 사진 한 장에 1MB까지 받습니다(${image.name ?? '첨부'}: ${(size / 1_000_000).toFixed(1)}MB).`, id)
      }
    }
    if (account.mode === 'demo' && !demoWarned) {
      warning('데모 계정은 실제로 올라가지 않고 결과만 기록됩니다.')
      demoWarned = true
    }
  }
  return issues
}

// ───────────── 저장·삭제·복제 ─────────────

export async function savePlanned(ctx: Ctx, brandId: number, raw: PlannedPostInput, options: { id?: number; source: 'web' | 'mcp' | 'ai'; actor: string }): Promise<SaveResult> {
  const input = normalizeInput(raw)
  const issues = await validatePlanned(ctx, brandId, input)
  const errors = issues.filter((issue) => issue.level === 'error')
  if (errors.length) throw new AppError(400, errors.map((issue) => issue.message).join(' '))
  const now = Date.now()
  let id = options.id ?? 0

  ctx.db.tx(() => {
    if (options.id) {
      const existing = postRow(ctx, options.id)
      if (existing.brand_id !== brandId) throw new AppError(404, '이 브랜드의 게시물이 아닙니다.')
      if (['publishing', 'published', 'partial'].includes(existing.status)) {
        throw new AppError(409, '이미 게시가 시작된 게시물은 고칠 수 없습니다. 복제해서 새로 만들어 주세요.')
      }
      ctx.db.run(
        'UPDATE posts SET text = ?, media = ?, link = ?, status = ?, scheduled_at = ?, published_at = NULL, note = ?, labels = ?, updated_at = ? WHERE id = ?',
        input.text, JSON.stringify(input.media), input.link ?? '', input.status, input.scheduled_at, input.note ?? '', JSON.stringify(input.labels ?? []), now, id,
      )
      const keep = input.account_ids
      ctx.db.run(
        `DELETE FROM post_targets WHERE post_id = ? ${keep.length ? `AND account_id NOT IN (${keep.map(() => '?').join(',')})` : ''}`,
        id, ...keep,
      )
    } else {
      id = ctx.db.run(
        `INSERT INTO posts (brand_id, text, media, link, status, scheduled_at, source, note, labels, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        brandId, input.text, JSON.stringify(input.media), input.link ?? '', input.status, input.scheduled_at, options.source,
        input.note ?? '', JSON.stringify(input.labels ?? []), now, now,
      ).lastId
    }
    for (const accountId of input.account_ids) {
      // 이미 올라간 계정은 다시 올리지 않도록 상태를 지킨다.
      ctx.db.run(
        `INSERT INTO post_targets (post_id, account_id, text_override, status) VALUES (?, ?, ?, 'pending')
         ON CONFLICT(post_id, account_id) DO UPDATE SET text_override = excluded.text_override,
           status = CASE WHEN post_targets.status = 'published' THEN 'published' ELSE 'pending' END,
           attempts = CASE WHEN post_targets.status = 'published' THEN post_targets.attempts ELSE 0 END,
           next_attempt_at = NULL, error = CASE WHEN post_targets.status = 'published' THEN post_targets.error ELSE '' END`,
        id, accountId, input.overrides?.[String(accountId)] ?? null,
      )
    }
  })

  const brand = getBrand(ctx, brandId)
  const when = input.scheduled_at ? `${toZonedIso(input.scheduled_at, brand.timezone).slice(0, 16).replace('T', ' ')} · ` : ''
  logActivity(ctx, options.actor, options.id ? '게시물 수정' : input.status === 'scheduled' ? '게시물 예약' : '초안 저장', `${when}${excerpt(input.text)}`, brandId)
  return { post: getPlanned(ctx, id), warnings: issues.filter((issue) => issue.level === 'warning') }
}

export function deletePlanned(ctx: Ctx, id: number, actor: string) {
  const post = postRow(ctx, id)
  if (post.status === 'publishing') throw new AppError(409, '게시 중인 게시물은 지울 수 없습니다. 잠시 뒤에 다시 시도해 주세요.')
  ctx.db.run('DELETE FROM posts WHERE id = ?', id)
  logActivity(ctx, actor, '게시물 삭제', `${excerpt(post.text)}${post.status === 'published' ? ' (올림 기록만 지움, 소셜 네트워크의 글은 남아 있음)' : ''}`, post.brand_id)
}

export function duplicatePlanned(ctx: Ctx, id: number, actor: string): PlannedPost {
  const post = getPlanned(ctx, id)
  const now = Date.now()
  const newId = ctx.db.tx(() => {
    const created = ctx.db.run(
      `INSERT INTO posts (brand_id, text, media, link, status, scheduled_at, source, note, labels, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', NULL, 'web', ?, ?, ?, ?)`,
      post.brand_id, post.text, JSON.stringify(post.media), post.link, post.note, JSON.stringify(post.labels), now, now,
    ).lastId
    for (const target of post.targets) {
      ctx.db.run("INSERT INTO post_targets (post_id, account_id, text_override, status) VALUES (?, ?, ?, 'pending')", created, target.account_id, target.text_override)
    }
    return created
  })
  logActivity(ctx, actor, '게시물 복제', excerpt(post.text), post.brand_id)
  return getPlanned(ctx, newId)
}

// ───────────── 게시 ─────────────

/** 지금 게시. 실패했던 글이면 실패한 계정만 다시 올린다. */
export async function publishNow(ctx: Ctx, id: number, actor: string): Promise<PlannedPost> {
  const post = getPlanned(ctx, id)
  if (post.status === 'publishing') throw new AppError(409, '이미 게시 중입니다.')
  if (post.status === 'published') throw new AppError(409, '이미 모든 계정에 게시된 글입니다.')
  if (post.targets.length === 0) throw new AppError(400, '게시할 계정이 없습니다. 계정을 먼저 골라 주세요.')
  const issues = await validatePlanned(ctx, post.brand_id, {
    text: post.text, media: post.media, link: post.link, status: 'draft', scheduled_at: null,
    account_ids: post.targets.filter((t) => t.status !== 'published').map((t) => t.account_id),
    overrides: Object.fromEntries(post.targets.filter((t) => t.text_override).map((t) => [String(t.account_id), t.text_override as string])),
  }, { strict: true })
  const errors = issues.filter((issue) => issue.level === 'error')
  if (errors.length) throw new AppError(400, errors.map((issue) => issue.message).join(' '))
  const now = Date.now()
  ctx.db.tx(() => {
    ctx.db.run("UPDATE posts SET status = 'publishing', scheduled_at = ?, updated_at = ? WHERE id = ?", now, now, id)
    ctx.db.run("UPDATE post_targets SET status = 'pending', attempts = 0, next_attempt_at = NULL, error = '' WHERE post_id = ? AND status IN ('pending','failed')", id)
  })
  logActivity(ctx, actor, '지금 게시', excerpt(post.text), post.brand_id)
  const targets = ctx.db.all<{ id: number }>("SELECT id FROM post_targets WHERE post_id = ? AND status = 'pending'", id)
  for (const target of targets) await publishTarget(ctx, target.id)
  return getPlanned(ctx, id)
}

/** 한 계정에 올린다. 다른 프로세스와 겹치지 않도록 먼저 '게시 중'으로 바꾼 쪽만 진행한다. */
async function publishTarget(ctx: Ctx, targetId: number) {
  const now = Date.now()
  const claimed = ctx.db.run(
    "UPDATE post_targets SET status = 'publishing', attempts = attempts + 1, next_attempt_at = ? WHERE id = ? AND status = 'pending'",
    now + 10 * MINUTE, targetId,
  ).changes
  if (!claimed) return
  const target = ctx.db.get<TargetDbRow>('SELECT t.*, a.network, a.handle FROM post_targets t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?', targetId) as TargetDbRow
  const post = postRow(ctx, target.post_id)
  const account = getAccount(ctx, target.account_id)
  const media = parseJson<MediaItem[]>(post.media, [])
  const text = target.text_override ?? post.text
  try {
    if (account.status === 'paused') throw new ConnectorError('계정이 일시정지 상태라 게시하지 않았습니다.')
    let result: { externalId: string; url: string }
    if (account.mode === 'demo') {
      result = demoPublish(ctx, account, { text: composedText(text, post.link), media, link: post.link, targetId }, now)
    } else {
      const connector = liveConnector(account.network)
      if (!connector) throw new ConnectorError(`${NETWORKS[account.network].label} 실제 게시는 아직 지원하지 않습니다.`)
      const files = await Promise.all(media.map((item) => loadForPublish(ctx, item)))
      result = await connector.publish(liveRef(ctx, account), { text, media: files, link: post.link })
      ctx.db.run(
        `INSERT OR IGNORE INTO network_posts (account_id, external_id, url, text, kind, thumbnail, published_at, followers_at, post_target_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        account.id, result.externalId, isHttpUrl(result.url) ? result.url : '', composedText(text, post.link),
        media.some((m) => m.kind === 'video') ? 'video' : media.length ? 'image' : post.link ? 'link' : 'text',
        media.find((m) => m.kind === 'image')?.url ?? '', now, account.followers, targetId, now,
      )
    }
    ctx.db.run(
      "UPDATE post_targets SET status = 'published', external_id = ?, url = ?, published_at = ?, error = '', next_attempt_at = NULL WHERE id = ?",
      result.externalId, isHttpUrl(result.url) ? result.url : '', now, targetId,
    )
  } catch (error) {
    const message = error instanceof ConnectorError || error instanceof AppError ? error.message : `게시 중 오류가 났습니다: ${(error as Error).message}`
    const permanent = (error instanceof ConnectorError && error.auth) || (error instanceof AppError && error.status < 500) || account.status === 'paused'
    const attempts = target.attempts
    const retry = !permanent && attempts < MAX_ATTEMPTS
    ctx.db.run(
      'UPDATE post_targets SET status = ?, error = ?, next_attempt_at = ? WHERE id = ?',
      retry ? 'pending' : 'failed', message, retry ? now + 2 ** attempts * MINUTE : null, targetId,
    )
    if (error instanceof ConnectorError && error.auth) {
      ctx.db.run("UPDATE accounts SET status = 'error', status_message = ? WHERE id = ?", message, account.id)
    }
  }
  refreshPostStatus(ctx, post.id)
}

/** 계정별 결과를 모아 게시물 상태를 정한다. */
function refreshPostStatus(ctx: Ctx, postId: number) {
  const post = postRow(ctx, postId)
  if (post.status === 'draft' || post.status === 'scheduled') return
  const targets = ctx.db.all<{ status: TargetStatus; published_at: number | null }>('SELECT status, published_at FROM post_targets WHERE post_id = ?', postId)
  const busy = targets.some((t) => t.status === 'pending' || t.status === 'publishing')
  const ok = targets.filter((t) => t.status === 'published').length
  const status: PlannedStatus = busy ? 'publishing' : targets.length === 0 || ok === 0 ? 'failed' : ok === targets.length ? 'published' : 'partial'
  const publishedAt = targets.reduce<number | null>((max, t) => (t.published_at && (!max || t.published_at > max) ? t.published_at : max), null)
  ctx.db.run('UPDATE posts SET status = ?, published_at = ?, updated_at = ? WHERE id = ?', status, publishedAt, Date.now(), postId)
  if (status !== post.status && !busy) {
    const action = status === 'published' ? '게시 완료' : status === 'partial' ? '일부 계정 게시 실패' : '게시 실패'
    logActivity(ctx, '예약 게시', action, excerpt(post.text), post.brand_id)
  }
}

/** 스케줄러가 30초마다 부른다: 예약 시각이 된 글을 올리고, 실패한 글을 다시 시도한다. */
export async function processDue(ctx: Ctx, now = Date.now()): Promise<number> {
  ctx.db.run("UPDATE posts SET status = 'publishing', updated_at = ? WHERE status = 'scheduled' AND scheduled_at <= ?", now, now)
  // 게시 도중 서버가 꺼져 '게시 중'에 멈춘 계정은 실제로 올라갔을 수도 있어 다시 올리지 않고 실패로 알린다.
  const stuck = ctx.db.all<{ id: number; post_id: number }>("SELECT id, post_id FROM post_targets WHERE status = 'publishing' AND next_attempt_at < ?", now)
  for (const target of stuck) {
    ctx.db.run(
      "UPDATE post_targets SET status = 'failed', error = '게시 도중 서버가 멈췄습니다. 실제로 올라갔는지 확인한 뒤 필요하면 다시 시도해 주세요.', next_attempt_at = NULL WHERE id = ?",
      target.id,
    )
    refreshPostStatus(ctx, target.post_id)
  }
  const due = ctx.db.all<{ id: number }>(
    `SELECT t.id FROM post_targets t JOIN posts p ON p.id = t.post_id
     WHERE p.status = 'publishing' AND t.status = 'pending' AND (t.next_attempt_at IS NULL OR t.next_attempt_at <= ?)
     ORDER BY p.scheduled_at LIMIT 20`,
    now,
  )
  for (const target of due) await publishTarget(ctx, target.id)
  // 대기 계정이 하나도 없는데 '게시 중'으로 남은 글(예: 계정이 모두 지워짐)을 정리한다.
  for (const post of ctx.db.all<{ id: number }>("SELECT id FROM posts WHERE status = 'publishing'")) refreshPostStatus(ctx, post.id)
  return due.length
}
