// 계정·경쟁사 연결과 지표 동기화.

import { liveConnector, liveRef } from './connectors/index.ts'
import { ConnectorError } from './connectors/types.ts'
import type { PostSnapshot, ProfileSnapshot } from './connectors/types.ts'
import { AppError, getAccount, getBrand, getCompetitor, isHttpUrl, logActivity, toAccountSummary, toCompetitor } from './domain.ts'
import type { AccountRow, CompetitorRow, Ctx } from './domain.ts'
import { NETWORKS, canPublishManually, isManualNetwork, isNetwork, normalizeHandle, normalizeManualHandle } from './networks.ts'
import type { Network } from './networks.ts'
import { refreshPostStatus } from './planner.ts'
import { seeded } from './random.ts'
import { advanceDemoAccount, advanceDemoCompetitor, defaultFollowers, simulateAccountHistory } from './simulate.ts'
import { DAY, HOUR, MINUTE, todayIn } from './time.ts'
import type { AccountInput, AccountSummary, Competitor } from './types.ts'

const MAX_COMPETITORS = 20

/** 외부에서 받은 주소는 http(s)일 때만 저장한다(화면에서 링크로 쓰므로 javascript: 같은 주소를 막는다). */
const safeUrl = (url: string) => (url && isHttpUrl(url) ? url : '')

function checkHandle(handle: string): string {
  const clean = normalizeHandle(handle)
  if (!clean) throw new AppError(400, '핸들을 넣어 주세요.')
  if (clean.length > 100 || /\s/.test(clean)) throw new AppError(400, '핸들에는 공백을 넣을 수 없고 100자 이내여야 합니다.')
  return clean
}

export async function addAccount(ctx: Ctx, brandId: number, input: AccountInput, actor: string): Promise<AccountSummary> {
  const brand = getBrand(ctx, brandId)
  if (!isNetwork(input.network)) throw new AppError(400, '지원하지 않는 네트워크입니다.')
  const network = input.network
  const info = NETWORKS[network]
  const now = Date.now()
  let id: number

  // 네이버 블로그처럼 공식 글쓰기 API가 없는 네트워크는 실제 모드·체험 모드 모두 직접 게시(manual)로만 추가한다.
  if (isManualNetwork(network) && input.mode !== 'manual') {
    throw new AppError(400, `${info.label}은 공식 글쓰기 API가 없어 직접 게시 방식(mode: manual)으로만 추가할 수 있습니다.`)
  }
  if (input.mode === 'manual' && !canPublishManually(network)) {
    throw new AppError(400, `직접 게시 방식(manual)은 ${info.label}에 쓸 수 없습니다. 자동 게시로 연결해 주세요.`)
  }

  if (input.mode === 'manual') {
    const blog = network === 'naver_blog'
    // 비밀번호 같은 자격 증명은 받지도, 저장하지도 않는다(직접 게시에서는 올림이 그 네트워크에 접속하지 않는다).
    if (input.credentials && Object.keys(input.credentials).length > 0) {
      throw new AppError(400, `직접 게시는 비밀번호 같은 로그인 정보를 받지 않습니다. ${blog ? '블로그 아이디' : `${info.label} 아이디`}만 넣어 주세요.`)
    }
    const handle = normalizeManualHandle(network, input.handle ?? '')
    if (!handle) {
      throw new AppError(400, blog
        ? '블로그 아이디는 blog.naver.com/ 뒤의 글자(영문·숫자·_·-)만 넣어 주세요.'
        : `${info.label} 아이디를 확인해 주세요. 프로필 주소를 그대로 붙여넣어도 됩니다.`)
    }
    if (ctx.db.get('SELECT 1 FROM accounts WHERE brand_id = ? AND network = ? AND handle = ?', brandId, network, handle)) {
      throw new AppError(409, `이미 추가된 ${blog ? '블로그' : '계정'}입니다: ${handle}`)
    }
    id = ctx.db.run(
      "INSERT INTO accounts (brand_id, network, mode, handle, display_name, created_at) VALUES (?, ?, 'manual', ?, ?, ?)",
      brandId, network, handle, (input.display_name ?? '').trim().slice(0, 60) || brand.name, now,
    ).lastId
    logActivity(ctx, actor, '직접 게시 계정 추가', `${info.label} ${handle}`, brandId)
    return toAccountSummary(getAccount(ctx, id))
  }

  if (input.mode === 'live') {
    const connector = liveConnector(network)
    if (!connector) throw new AppError(400, `${info.label}은 아직 실제 연결을 지원하지 않습니다. ${info.liveNote} 지금은 데모 계정으로 체험해 보세요.`)
    let connected: Awaited<ReturnType<typeof connector.connect>>
    try {
      connected = await connector.connect(checkHandle(input.handle), input.credentials ?? {})
    } catch (error) {
      throw new AppError(400, error instanceof ConnectorError ? error.message : `${info.label}에 연결하지 못했습니다.`)
    }
    const { profile, credentials } = connected
    if (ctx.db.get('SELECT 1 FROM accounts WHERE brand_id = ? AND network = ? AND handle = ?', brandId, network, profile.handle)) {
      throw new AppError(409, `이미 연결된 계정입니다: @${profile.handle}`)
    }
    id = ctx.db.run(
      `INSERT INTO accounts (brand_id, network, mode, handle, display_name, avatar_url, external_id, credentials, followers, created_at)
       VALUES (?, ?, 'live', ?, ?, ?, ?, ?, ?, ?)`,
      brandId, network, profile.handle, profile.displayName, profile.avatarUrl, profile.externalId, ctx.secrets.encryptJson(credentials),
      profile.followers, now,
    ).lastId
    logActivity(ctx, actor, '계정 연결', `${info.label} @${profile.handle}`, brandId)
    try {
      await syncAccount(ctx, id)
    } catch {
      // 첫 동기화 실패는 계정 상태(오류 메시지)에 남기고 연결 자체는 유지한다.
    }
  } else {
    const handle = checkHandle(input.handle)
    if (ctx.db.get('SELECT 1 FROM accounts WHERE brand_id = ? AND network = ? AND handle = ?', brandId, network, handle)) {
      throw new AppError(409, `이미 추가된 계정입니다: @${handle}`)
    }
    id = ctx.db.run(
      "INSERT INTO accounts (brand_id, network, mode, handle, display_name, created_at) VALUES (?, ?, 'demo', ?, ?, ?)",
      brandId, network, handle, (input.display_name ?? '').trim().slice(0, 60) || brand.name, now,
    ).lastId
    const random = seeded('new-demo', brandId, network, handle)
    simulateAccountHistory(ctx, getAccount(ctx, id), Math.round(defaultFollowers(network) * (0.6 + random() * 0.9)))
    logActivity(ctx, actor, '데모 계정 추가', `${info.label} @${handle}`, brandId)
  }
  return toAccountSummary(getAccount(ctx, id))
}

/** 실제 계정의 프로필·게시물·알림을 가져와 저장하고, 데모 계정은 빠진 날짜를 채운다. */
export async function syncAccount(ctx: Ctx, accountId: number, now = Date.now()): Promise<AccountSummary> {
  const account = getAccount(ctx, accountId)
  // 직접 게시 계정은 올림이 그 네트워크에 접속하지 않아 지표를 가져오지 않는다. 계정 상태는 건드리지 않는다(오류로 만들지 않는다).
  if (account.mode === 'manual') throw new AppError(400, `${NETWORKS[account.network].label} 직접 게시 계정은 지표 동기화를 제공하지 않습니다.`)
  if (account.status === 'paused') throw new AppError(409, '일시정지된 계정은 동기화하지 않습니다. 먼저 다시 켜 주세요.')
  if (account.mode === 'demo') {
    advanceDemoAccount(ctx, account, now)
    return toAccountSummary(getAccount(ctx, accountId))
  }
  const connector = liveConnector(account.network)
  if (!connector) throw new AppError(400, '이 네트워크는 실제 동기화를 지원하지 않습니다.')
  try {
    const { profile, posts, inbox } = await connector.fetchAccount(liveRef(ctx, account))
    const brand = getBrand(ctx, account.brand_id)
    const firstSync = account.last_synced_at === null
    ctx.db.tx(() => {
      applyProfile(ctx, account, profile, now)
      ctx.db.run(
        `INSERT INTO account_daily (account_id, date, followers) VALUES (?, ?, ?)
         ON CONFLICT(account_id, date) DO UPDATE SET followers = excluded.followers`,
        account.id, todayIn(brand.timezone, now), profile.followers,
      )
      upsertPosts(ctx, account.id, posts, profile.followers, now)
      for (const item of inbox) {
        // 처음 연결할 때 들어온 오래된 알림은 '읽음'으로 넣어 새 항목이 쌓여 보이지 않게 한다.
        const status = firstSync && now - item.receivedAt > 3 * DAY ? 'read' : 'new'
        ctx.db.run(
          `INSERT OR IGNORE INTO inbox_items (account_id, kind, external_id, author_handle, author_name, author_avatar, text, post_url, post_excerpt, ref, received_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          account.id, item.kind, item.externalId, item.authorHandle, item.authorName, safeUrl(item.authorAvatar), item.text, safeUrl(item.postUrl),
          item.postExcerpt, item.ref, item.receivedAt, status,
        )
      }
    })
  } catch (error) {
    const message = error instanceof ConnectorError ? error.message : `동기화하지 못했습니다: ${(error as Error).message}`
    if (error instanceof ConnectorError && error.auth) {
      ctx.db.run("UPDATE accounts SET status = 'error', status_message = ? WHERE id = ?", message, account.id)
    } else {
      ctx.db.run('UPDATE accounts SET status_message = ? WHERE id = ?', message, account.id)
    }
    throw new AppError(502, message)
  }
  return toAccountSummary(getAccount(ctx, accountId))
}

function applyProfile(ctx: Ctx, account: AccountRow, profile: ProfileSnapshot, now: number) {
  // 핸들이 바뀌었으면 따라가되, 같은 브랜드에 이미 그 핸들이 있으면 그대로 둔다.
  const taken = profile.handle !== account.handle &&
    ctx.db.get('SELECT 1 FROM accounts WHERE brand_id = ? AND network = ? AND handle = ?', account.brand_id, account.network, profile.handle)
  ctx.db.run(
    `UPDATE accounts SET handle = ?, display_name = ?, avatar_url = ?, external_id = ?, followers = ?, last_synced_at = ?, status = 'ok', status_message = ''
     WHERE id = ?`,
    taken ? account.handle : profile.handle, profile.displayName, safeUrl(profile.avatarUrl), profile.externalId, profile.followers, now, account.id,
  )
}

function upsertPosts(ctx: Ctx, accountId: number, posts: PostSnapshot[], followers: number, now: number) {
  for (const post of posts) {
    ctx.db.run(
      `INSERT INTO network_posts (account_id, external_id, url, text, kind, thumbnail, published_at, likes, comments, shares, saves,
         impressions, reach, video_views, clicks, followers_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, external_id) DO UPDATE SET url = excluded.url, text = excluded.text, kind = excluded.kind,
         thumbnail = excluded.thumbnail, likes = excluded.likes, comments = excluded.comments, shares = excluded.shares, saves = excluded.saves,
         impressions = excluded.impressions, reach = excluded.reach, video_views = excluded.video_views, clicks = excluded.clicks,
         updated_at = excluded.updated_at`,
      accountId, post.externalId, safeUrl(post.url), post.text, post.kind, safeUrl(post.thumbnail), post.publishedAt, post.likes, post.comments, post.shares,
      post.saves, post.impressions, post.reach, post.videoViews, post.clicks, followers, now,
    )
  }
}

export function setAccountStatus(ctx: Ctx, accountId: number, status: 'ok' | 'paused', actor: string): AccountSummary {
  const account = getAccount(ctx, accountId)
  ctx.db.run("UPDATE accounts SET status = ?, status_message = '' WHERE id = ?", status, accountId)
  logActivity(ctx, actor, status === 'paused' ? '계정 일시정지' : '계정 다시 켜기', `${NETWORKS[account.network].label} @${account.handle}`, account.brand_id)
  return toAccountSummary(getAccount(ctx, accountId))
}

export function removeAccount(ctx: Ctx, accountId: number, actor: string) {
  const account = getAccount(ctx, accountId)
  // 직접 게시 대기·일부 실패 글 중 이 계정이 들어 있던 글은 지운 뒤 상태를 다시 계산한다
  // (예: 남은 직접 게시 대기 계정을 지우면 그 글이 '직접 게시 대기'에 멈춰 있지 않게).
  const affected = ctx.db.all<{ post_id: number }>(
    "SELECT DISTINCT t.post_id FROM post_targets t JOIN posts p ON p.id = t.post_id WHERE t.account_id = ? AND p.status IN ('manual','partial')",
    accountId,
  )
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM accounts WHERE id = ?', accountId)
    for (const { post_id } of affected) {
      // 남은 대상이 없으면 다시 계산하지 않는다(빈 목록은 '실패'로 계산돼 실패 기록이 남는다). 아래에서 초안으로 돌린다.
      if (ctx.db.value<number>('SELECT COUNT(*) FROM post_targets WHERE post_id = ?', post_id)) refreshPostStatus(ctx, post_id, actor)
    }
    // 대상 계정이 모두 사라진 미게시 글은 초안으로 돌린다.
    ctx.db.run(
      `UPDATE posts SET status = 'draft' WHERE brand_id = ? AND status IN ('scheduled','failed','manual','partial')
       AND NOT EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = posts.id)`,
      account.brand_id,
    )
  })
  logActivity(ctx, actor, '계정 연결 해제', `${NETWORKS[account.network].label} @${account.handle}`, account.brand_id)
}

// ───────────── 경쟁사 ─────────────

function applyPublic(ctx: Ctx, competitor: CompetitorRow, profile: ProfileSnapshot, posts: PostSnapshot[], now: number) {
  const brand = getBrand(ctx, competitor.brand_id)
  ctx.db.tx(() => {
    ctx.db.run(
      "UPDATE competitors SET display_name = ?, avatar_url = ?, last_synced_at = ?, status = 'ok', status_message = '' WHERE id = ?",
      profile.displayName, safeUrl(profile.avatarUrl), now, competitor.id,
    )
    ctx.db.run(
      `INSERT INTO competitor_daily (competitor_id, date, followers, posts_count) VALUES (?, ?, ?, ?)
       ON CONFLICT(competitor_id, date) DO UPDATE SET followers = excluded.followers, posts_count = excluded.posts_count`,
      competitor.id, todayIn(brand.timezone, now), profile.followers, profile.postsCount,
    )
    for (const post of posts) {
      ctx.db.run(
        `INSERT INTO competitor_posts (competitor_id, external_id, url, text, kind, published_at, likes, comments, shares)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(competitor_id, external_id) DO UPDATE SET likes = excluded.likes, comments = excluded.comments, shares = excluded.shares, text = excluded.text`,
        competitor.id, post.externalId, safeUrl(post.url), post.text, post.kind, post.publishedAt, post.likes, post.comments, post.shares,
      )
    }
  })
}

export async function addCompetitor(ctx: Ctx, brandId: number, network: Network, rawHandle: string, actor: string): Promise<Competitor> {
  getBrand(ctx, brandId)
  if (!isNetwork(network)) throw new AppError(400, '지원하지 않는 네트워크입니다.')
  if (isManualNetwork(network)) throw new AppError(400, `${NETWORKS[network].label}은 공개 지표를 가져올 공식 API가 없어 경쟁사 비교를 제공하지 않습니다.`)
  let handle = checkHandle(rawHandle)
  const count = ctx.db.value<number>('SELECT COUNT(*) FROM competitors WHERE brand_id = ?', brandId) ?? 0
  if (count >= MAX_COMPETITORS) throw new AppError(400, `경쟁사는 브랜드마다 ${MAX_COMPETITORS}개까지 추적할 수 있습니다.`)
  const connector = liveConnector(network)
  const now = Date.now()
  let fetched: { profile: ProfileSnapshot; posts: PostSnapshot[] } | null = null
  if (connector?.fetchPublic) {
    try {
      fetched = await connector.fetchPublic(handle)
      handle = fetched.profile.handle
    } catch (error) {
      throw new AppError(400, error instanceof ConnectorError ? error.message : '공개 프로필을 불러오지 못했습니다.')
    }
  }
  if (ctx.db.get('SELECT 1 FROM competitors WHERE brand_id = ? AND network = ? AND handle = ?', brandId, network, handle)) {
    throw new AppError(409, `이미 추적 중인 경쟁사입니다: @${handle}`)
  }
  const id = ctx.db.run(
    'INSERT INTO competitors (brand_id, network, handle, display_name, mode, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    brandId, network, handle, fetched?.profile.displayName || handle, fetched ? 'live' : 'demo', now,
  ).lastId
  const competitor = getCompetitor(ctx, id)
  if (fetched) applyPublic(ctx, competitor, fetched.profile, fetched.posts, now)
  else advanceDemoCompetitor(ctx, competitor, now)
  logActivity(ctx, actor, '경쟁사 추가', `${NETWORKS[network].label} @${handle}${fetched ? '' : ' (데모 데이터)'}`, brandId)
  return toCompetitor(getCompetitor(ctx, id))
}

export async function syncCompetitor(ctx: Ctx, id: number, now = Date.now()): Promise<Competitor> {
  const competitor = getCompetitor(ctx, id)
  if (competitor.mode === 'demo') {
    advanceDemoCompetitor(ctx, competitor, now)
  } else {
    const connector = liveConnector(competitor.network)
    if (!connector?.fetchPublic) throw new AppError(400, '이 네트워크는 공개 데이터를 가져올 수 없습니다.')
    try {
      const { profile, posts } = await connector.fetchPublic(competitor.handle)
      applyPublic(ctx, competitor, profile, posts, now)
    } catch (error) {
      const message = error instanceof ConnectorError ? error.message : '공개 데이터를 가져오지 못했습니다.'
      ctx.db.run("UPDATE competitors SET status = 'error', status_message = ? WHERE id = ?", message, id)
      throw new AppError(502, message)
    }
  }
  return toCompetitor(getCompetitor(ctx, id))
}

export function removeCompetitor(ctx: Ctx, id: number, actor: string) {
  const competitor = getCompetitor(ctx, id)
  ctx.db.run('DELETE FROM competitors WHERE id = ?', id)
  logActivity(ctx, actor, '경쟁사 삭제', `${NETWORKS[competitor.network].label} @${competitor.handle}`, competitor.brand_id)
}

// ───────────── 주기 동기화 ─────────────

let running = false

/** 스케줄러가 몇 분마다 부른다. 실제 계정 30분, 데모 계정 1시간, 경쟁사 6시간 간격으로 새로 가져온다. */
export async function syncDue(ctx: Ctx, now = Date.now()) {
  if (running) return
  running = true
  try {
    // 이용을 멈춘 사용자의 브랜드는 동기화하지 않는다.
    const active = 'brand_id NOT IN (SELECT b.id FROM brands b JOIN users u ON u.id = b.owner_id WHERE u.disabled_at IS NOT NULL)'
    const accounts = ctx.db.all<AccountRow>(
      `SELECT * FROM accounts WHERE status != 'paused' AND mode != 'manual' AND ${active} AND (last_synced_at IS NULL
         OR (mode = 'live' AND last_synced_at < ?) OR (mode = 'demo' AND last_synced_at < ?))`,
      now - 30 * MINUTE, now - HOUR,
    )
    for (const account of accounts) {
      await syncAccount(ctx, account.id, now).catch(() => null)
    }
    const competitors = ctx.db.all<CompetitorRow>(`SELECT * FROM competitors WHERE ${active} AND (last_synced_at IS NULL OR last_synced_at < ?)`, now - 6 * HOUR)
    for (const competitor of competitors) {
      await syncCompetitor(ctx, competitor.id, now).catch(() => null)
    }
  } finally {
    running = false
  }
}
