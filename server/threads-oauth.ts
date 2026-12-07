// Threads 로그인(Meta OAuth)으로 Threads 계정을 연결한다.
//
// 설정: 환경 변수 THREADS_APP_ID·THREADS_APP_SECRET, 또는 관리자가 설정 화면에서 저장한다(앱 시크릿은 암호화해 DB에 둔다).
// Meta 앱 대시보드 › Threads 사용 사례 › 설정에 넣을 주소(PUBLIC_URL 기준, https여야 한다)
// - 올바른 OAuth 리디렉션 URI:   {PUBLIC_URL}/api/threads/oauth/callback
// - 연결 해제 콜백 URL:          {PUBLIC_URL}/api/threads/deauthorize
// - 데이터 삭제 요청 URL:        {PUBLIC_URL}/api/threads/data-deletion
//
// 흐름: 인가 화면(threads.com/oauth/authorize) → 코드 → 짧은 토큰(1시간) → 긴 토큰(60일).
// 긴 토큰은 발급 24시간 뒤부터 갱신할 수 있고, 갱신하면 다시 60일이 된다. 지표 동기화(30분마다)가 토큰을 쓸 때
// 끝나기 30일 안쪽이면 갱신하므로, 올림이 켜져 있고 계정을 일시정지하지 않았다면 다시 로그인할 필요가 없다.
// 돌아오기는 로그인 쿠키로 시작한 사람인지 다시 확인한다(남에게 로그인 링크를 보내 그 사람의 계정을 붙이는 일을 막는다).
// 토큰은 계정 자격 증명에 AES-256-GCM으로 잠가 저장한다.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { processLock } from './bluesky-oauth.ts'
import { ThreadsApiError, threadsEndpoints, threadsProfile, threadsRequest } from './connectors/threads.ts'
import { ConnectorError } from './connectors/types.ts'
import { AppError, getAccount, getBrand, isHttpUrl, logActivity } from './domain.ts'
import type { AccountRow, Ctx } from './domain.ts'
import { removeAccount } from './sync.ts'
import type { ThreadsStatus } from './types.ts'

/**
 * 올림이 Threads에 요청하는 권한. 이것 말고는 할 수 없다(글 지우기·답글 관리·DM 등).
 * - threads_basic: 프로필과 내 글 목록 읽기(필수)
 * - threads_content_publish: 글 올리기
 * - threads_manage_insights: 팔로워 수와 글 지표(조회·좋아요 등) 읽기
 */
export const THREADS_SCOPE = ['threads_basic', 'threads_content_publish', 'threads_manage_insights']

export const THREADS_CALLBACK = '/api/threads/oauth/callback'
export const THREADS_DEAUTHORIZE = '/api/threads/deauthorize'
export const THREADS_DATA_DELETION = '/api/threads/data-deletion'

const ID_SETTING = 'threads_app_id'
const SECRET_SETTING = 'threads_app_secret'
const DAY = 86_400_000
const FLOW_TTL = 15 * 60_000
const MAX_FLOWS = 500
/** 한 사람이 동시에 진행할 수 있는 로그인 수(한 사람이 목록을 채워 남의 로그인을 밀어내지 못하게) */
const MAX_FLOWS_PER_USER = 5
/** 토큰이 이보다 적게 남으면 갱신한다 */
const REFRESH_WITHIN = 30 * DAY
/** Threads는 발급 24시간이 지난 토큰만 갱신해 준다 */
const REFRESH_AFTER = DAY

export type ThreadsOAuthErrorCode = 'denied' | 'expired' | 'mismatch' | 'duplicate' | 'not_configured' | 'session' | 'failed'
export type ThreadsOAuthResult =
  | { ok: true; outcome: 'connected' | 'reconnected'; accountId: number; brandId: number }
  | { ok: false; code: ThreadsOAuthErrorCode; brandId: number | null }

interface Flow {
  user: number
  brand: number
  account: number | null
  expires: number
}

// 진행 중인 로그인. 시작과 돌아오기 모두 웹 서버 한 프로세스에서 하므로 메모리에 둔다(서버를 다시 켜면 다시 시도하면 된다).
const flows = new Map<string, Flow>()

// ───────────── 설정 ─────────────

interface AppConfig {
  appId: string
  appSecret: string
  source: 'env' | 'settings'
}

const envConfigured = () => !!(process.env.THREADS_APP_ID?.trim() && process.env.THREADS_APP_SECRET?.trim())

function appConfig(ctx: Ctx): AppConfig | null {
  if (envConfigured()) return { appId: process.env.THREADS_APP_ID!.trim(), appSecret: process.env.THREADS_APP_SECRET!.trim(), source: 'env' }
  const appId = ctx.db.setting(ID_SETTING)
  const stored = ctx.db.setting(SECRET_SETTING)
  const appSecret = stored ? ctx.secrets.decryptJson<string>(stored) : null
  return appId && appSecret ? { appId, appSecret, source: 'settings' } : null
}

export const threadsRedirectUri = (ctx: Ctx) => `${ctx.baseUrl}${THREADS_CALLBACK}`

/** 화면에 보일 Threads 연결 상태. 관리자가 아니면 앱 ID·주소는 비운다(app.ts). */
export function threadsStatus(ctx: Ctx): ThreadsStatus {
  const found = appConfig(ctx)
  const https = new URL(ctx.baseUrl).protocol === 'https:'
  const reason = !https
    ? 'Threads 로그인은 올림이 https 공개 주소(PUBLIC_URL)로 열려 있어야 쓸 수 있습니다. Meta가 https 주소로만 돌려보냅니다.'
    : !found
      ? '관리자가 설정 › 내 계정에서 Threads 앱(Meta 개발자 앱)을 먼저 등록해야 합니다.'
      : ''
  return {
    enabled: https && !!found,
    configured: !!found,
    source: found?.source ?? null,
    app_id: found?.appId ?? null,
    redirect_uri: threadsRedirectUri(ctx),
    deauthorize_url: `${ctx.baseUrl}${THREADS_DEAUTHORIZE}`,
    data_deletion_url: `${ctx.baseUrl}${THREADS_DATA_DELETION}`,
    reason,
  }
}

const APP_ID = /^\d{5,25}$/
const APP_SECRET = /^[A-Za-z0-9]{16,64}$/

export function saveThreadsConfig(ctx: Ctx, input: { app_id: string; app_secret: string }, actor: string): ThreadsStatus {
  if (envConfigured()) throw new AppError(409, '환경 변수(THREADS_APP_ID·THREADS_APP_SECRET)로 설정돼 있어 화면에서는 바꿀 수 없습니다.')
  const appId = input.app_id.trim()
  const appSecret = input.app_secret.trim()
  if (!APP_ID.test(appId)) throw new AppError(400, 'Threads 앱 ID를 확인해 주세요. 숫자로만 된 값입니다(Meta 앱 ID가 아니라 Threads 앱 ID).')
  if (!APP_SECRET.test(appSecret)) throw new AppError(400, 'Threads 앱 시크릿을 확인해 주세요. 영문·숫자로 된 값을 앞뒤 공백 없이 붙여 넣어 주세요.')
  ctx.db.tx(() => {
    ctx.db.setSetting(ID_SETTING, appId)
    ctx.db.setSetting(SECRET_SETTING, ctx.secrets.encryptJson(appSecret))
  })
  logActivity(ctx, actor, 'Threads 앱 설정 저장', appId)
  return threadsStatus(ctx)
}

export function removeThreadsConfig(ctx: Ctx, actor: string): ThreadsStatus {
  if (envConfigured()) throw new AppError(409, '환경 변수로 설정돼 있습니다. 끄려면 THREADS_APP_ID·THREADS_APP_SECRET 환경 변수를 지워 주세요.')
  ctx.db.tx(() => {
    ctx.db.setSetting(ID_SETTING, null)
    ctx.db.setSetting(SECRET_SETTING, null)
  })
  logActivity(ctx, actor, 'Threads 앱 설정 삭제')
  return threadsStatus(ctx)
}

// ───────────── 연결 시작과 마무리 ─────────────

function pruneFlows(userId: number, now = Date.now()) {
  for (const [key, flow] of flows) if (flow.expires < now) flows.delete(key)
  const mine = [...flows].filter(([, flow]) => flow.user === userId)
  for (const [key] of mine.slice(0, Math.max(0, mine.length - MAX_FLOWS_PER_USER + 1))) flows.delete(key)
  while (flows.size >= MAX_FLOWS) flows.delete(flows.keys().next().value as string)
}

/** Threads 로그인 화면 주소를 만든다. account_id가 있으면 그 계정을 다시 연결한다. */
export function startThreadsOAuth(ctx: Ctx, userId: number, input: { brand_id: number; account_id?: number }): string {
  const status = threadsStatus(ctx)
  const config = appConfig(ctx)
  if (!status.enabled || !config) throw new AppError(400, status.reason)
  getBrand(ctx, input.brand_id)
  if (input.account_id !== undefined) {
    const account = getAccount(ctx, input.account_id)
    if (account.brand_id !== input.brand_id || account.network !== 'threads' || account.mode !== 'live') {
      throw new AppError(400, 'Threads에 실제로 연결한 계정만 다시 연결할 수 있습니다.')
    }
  }
  pruneFlows(userId)
  const state = randomBytes(24).toString('base64url')
  flows.set(state, { user: userId, brand: input.brand_id, account: input.account_id ?? null, expires: Date.now() + FLOW_TTL })
  const url = new URL(threadsEndpoints().authorize)
  url.searchParams.set('client_id', config.appId)
  url.searchParams.set('redirect_uri', threadsRedirectUri(ctx))
  url.searchParams.set('scope', THREADS_SCOPE.join(','))
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('state', state)
  return url.href
}

/**
 * Threads에서 돌아온 요청을 마무리하고 계정을 만들거나 바꾼다. 실패해도 예외 대신 이유 코드를 돌려준다.
 * sessionUserId는 돌아온 브라우저의 로그인 사용자다. 시작한 사람과 다르면(남에게 받은 링크로 로그인한 경우) 붙이지 않는다.
 */
export async function finishThreadsOAuth(ctx: Ctx, params: URLSearchParams, sessionUserId: number | null): Promise<ThreadsOAuthResult> {
  const state = params.get('state') ?? ''
  const flow = flows.get(state)
  flows.delete(state)
  if (!flow || flow.expires < Date.now()) return { ok: false, code: 'expired', brandId: flow?.brand ?? null }
  if (sessionUserId !== flow.user) return { ok: false, code: 'session', brandId: null }
  if (params.get('error')) return { ok: false, code: params.get('error') === 'access_denied' ? 'denied' : 'failed', brandId: flow.brand }
  const config = appConfig(ctx)
  if (!config) return { ok: false, code: 'not_configured', brandId: flow.brand }
  // Meta는 돌려보내는 주소 끝에 '#_'를 붙인다. 브라우저는 # 뒤를 보내지 않지만, 혹시 섞여 오면 떼어 낸다.
  const code = (params.get('code') ?? '').replace(/#_?$/, '')
  if (!code) return { ok: false, code: 'failed', brandId: flow.brand }

  let token: string
  let expiresAt: number
  let profile: Awaited<ReturnType<typeof threadsProfile>>
  try {
    const short = await threadsRequest<{ access_token: string; user_id?: string | number }>('/oauth/access_token', {
      method: 'POST',
      params: { client_id: config.appId, client_secret: config.appSecret, code, grant_type: 'authorization_code', redirect_uri: threadsRedirectUri(ctx) },
    })
    const long = await threadsRequest<{ access_token: string; expires_in?: number }>('/access_token', {
      params: { grant_type: 'th_exchange_token', client_secret: config.appSecret, access_token: short.access_token },
    })
    token = long.access_token
    expiresAt = Date.now() + (Number(long.expires_in) > 0 ? Number(long.expires_in) * 1000 : 60 * DAY)
    profile = await threadsProfile(token)
  } catch (error) {
    console.error('Threads 로그인을 마무리하지 못했습니다:', (error as Error)?.message ?? error)
    return { ok: false, code: 'failed', brandId: flow.brand }
  }

  const userName = ctx.db.value<string>('SELECT name FROM users WHERE id = ?', flow.user)
  // 시작한 사용자의 브랜드인지 다시 확인한다(그사이 브랜드나 사용자가 지워졌을 수 있다).
  if (userName === undefined || !ctx.db.get('SELECT 1 FROM brands WHERE id = ? AND owner_id = ?', flow.brand, flow.user)) {
    return { ok: false, code: 'failed', brandId: null }
  }

  try {
    return saveConnection(ctx, flow, userName, profile, token, expiresAt)
  } catch (error) {
    // 동시에 두 번 연결하는 등으로 DB 규칙에 걸려도 화면에는 원시 오류 대신 '실패'로 돌려보낸다.
    console.error('Threads 계정을 저장하지 못했습니다:', (error as Error)?.message ?? error)
    return { ok: false, code: 'failed', brandId: flow.brand }
  }
}

function saveConnection(
  ctx: Ctx, flow: Flow, userName: string, profile: Awaited<ReturnType<typeof threadsProfile>>, token: string, expiresAt: number,
): ThreadsOAuthResult {
  const now = Date.now()
  const userId = profile.externalId
  const credentials = ctx.secrets.encryptJson({ auth: 'oauth', token, user_id: userId, issued_at: String(now) })
  const avatar = isHttpUrl(profile.avatarUrl) ? profile.avatarUrl : ''

  const adopt = (account: AccountRow): ThreadsOAuthResult => {
    // 핸들이 바뀌었는데 같은 브랜드에 그 핸들이 이미 있으면 핸들은 그대로 둔다(sync.ts의 applyProfile과 같다).
    const taken = profile.handle !== account.handle &&
      ctx.db.get("SELECT 1 FROM accounts WHERE brand_id = ? AND network = 'threads' AND handle = ? AND id != ?", account.brand_id, profile.handle, account.id)
    const handle = taken ? account.handle : profile.handle
    ctx.db.run(
      `UPDATE accounts SET credentials = ?, external_id = ?, handle = ?, display_name = ?, avatar_url = ?, auth = 'oauth', auth_expires_at = ?,
         status = 'ok', status_message = '' WHERE id = ?`,
      credentials, userId, handle, profile.displayName, avatar, expiresAt, account.id,
    )
    logActivity(ctx, userName, '계정 다시 연결', `Threads @${profile.handle} (Threads 로그인)`, account.brand_id)
    return { ok: true, outcome: 'reconnected', accountId: account.id, brandId: account.brand_id }
  }

  if (flow.account !== null) {
    const account = ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE id = ? AND brand_id = ? AND network = 'threads' AND mode = 'live'", flow.account, flow.brand)
    if (!account) return { ok: false, code: 'failed', brandId: flow.brand }
    if (account.external_id && account.external_id !== userId) return { ok: false, code: 'mismatch', brandId: flow.brand }
    return adopt(account)
  }
  const same =
    ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE brand_id = ? AND network = 'threads' AND mode = 'live' AND external_id = ?", flow.brand, userId) ??
    ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE brand_id = ? AND network = 'threads' AND handle = ?", flow.brand, profile.handle)
  if (same && (same.mode !== 'live' || (same.external_id && same.external_id !== userId))) return { ok: false, code: 'duplicate', brandId: flow.brand }
  if (same) return adopt(same)
  const id = ctx.db.run(
    `INSERT INTO accounts (brand_id, network, mode, handle, display_name, avatar_url, external_id, credentials, followers, auth, auth_expires_at, created_at)
     VALUES (?, 'threads', 'live', ?, ?, ?, ?, ?, 0, 'oauth', ?, ?)`,
    flow.brand, profile.handle, profile.displayName, avatar, userId, credentials, expiresAt, now,
  ).lastId
  logActivity(ctx, userName, '계정 연결', `Threads @${profile.handle} (Threads 로그인)`, flow.brand)
  return { ok: true, outcome: 'connected', accountId: id, brandId: flow.brand }
}

// ───────────── 토큰 쓰기와 갱신 ─────────────

const ENDED = 'Threads 로그인이 끝났습니다(60일 넘게 갱신하지 못했거나 Threads에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.'

interface StoredToken {
  token: string
  issuedAt: number
  expiresAt: number
}

function storedToken(ctx: Ctx, accountId: number): StoredToken | null {
  const row = ctx.db.get<Pick<AccountRow, 'credentials' | 'auth_expires_at'>>('SELECT credentials, auth_expires_at FROM accounts WHERE id = ?', accountId)
  const credentials = row ? ctx.secrets.decryptJson<Record<string, string>>(row.credentials) : null
  if (!row || !credentials?.token) return null
  return { token: credentials.token, issuedAt: Number(credentials.issued_at) || 0, expiresAt: row.auth_expires_at ?? 0 }
}

const needsRefresh = (stored: StoredToken, now: number) => stored.expiresAt - now < REFRESH_WITHIN && now - stored.issuedAt > REFRESH_AFTER

/**
 * 계정의 접근 토큰을 준다. 끝나기 30일 안쪽이고 발급 24시간이 지났으면 먼저 갱신한다.
 * 웹 서버와 MCP(stdio)가 같은 DB를 쓰므로, 갱신은 잠금 안에서 DB를 다시 읽고 한 쪽만 한다.
 * 갱신이 네트워크 문제로 실패해도 지금 토큰이 아직 살아 있으면 그대로 쓴다.
 */
export async function threadsAccessToken(ctx: Ctx, accountId: number, now = Date.now()): Promise<string> {
  const stored = storedToken(ctx, accountId)
  if (!stored) throw new ConnectorError(ENDED, true)
  if (stored.expiresAt && stored.expiresAt <= now) throw new ConnectorError(ENDED, true)
  if (!needsRefresh(stored, now)) return stored.token
  return processLock(ctx)(`threads-refresh:${accountId}`, async () => {
    const latest = storedToken(ctx, accountId)
    if (!latest) throw new ConnectorError(ENDED, true)
    if (!needsRefresh(latest, now)) return latest.token
    try {
      const refreshed = await threadsRequest<{ access_token: string; expires_in?: number }>('/refresh_access_token', {
        params: { grant_type: 'th_refresh_token', access_token: latest.token },
      })
      const issuedAt = Date.now()
      const expiresAt = issuedAt + (Number(refreshed.expires_in) > 0 ? Number(refreshed.expires_in) * 1000 : 60 * DAY)
      const row = ctx.db.get<Pick<AccountRow, 'credentials'>>('SELECT credentials FROM accounts WHERE id = ?', accountId)
      const credentials = (row && ctx.secrets.decryptJson<Record<string, string>>(row.credentials)) ?? {}
      ctx.db.run(
        'UPDATE accounts SET credentials = ?, auth_expires_at = ? WHERE id = ?',
        ctx.secrets.encryptJson({ ...credentials, token: refreshed.access_token, issued_at: String(issuedAt) }), expiresAt, accountId,
      )
      return refreshed.access_token
    } catch (error) {
      // 토큰이 무효(190)라고 하면 끝난 것이다. 그 밖의 실패는 지금 토큰이 아직 살아 있으면 그대로 쓰고 다음에 다시 갱신한다.
      if (error instanceof ThreadsApiError && error.code === 190) throw new ConnectorError(ENDED, true)
      if (latest.expiresAt > Date.now()) return latest.token
      if (error instanceof ThreadsApiError && error.auth) throw new ConnectorError(ENDED, true)
      throw error instanceof ConnectorError ? error : new ConnectorError(`Threads 로그인을 갱신하지 못했습니다: ${(error as Error)?.message ?? error}`)
    }
  })
}

// ───────────── Meta가 보내는 연결 해제·데이터 삭제 알림 ─────────────

/** Meta의 signed_request(서명.내용)를 앱 시크릿으로 확인하고 Threads 사용자 ID를 꺼낸다. 틀리면 null */
export function readSignedRequest(ctx: Ctx, signed: string | undefined | null): string | null {
  const config = appConfig(ctx)
  if (!config || !signed) return null
  const [signature, payload] = signed.split('.')
  if (!signature || !payload) return null
  const expected = createHmac('sha256', config.appSecret).update(payload).digest()
  const given = Buffer.from(signature, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { algorithm?: string; user_id?: string | number }
    if (String(data.algorithm ?? '').toUpperCase() !== 'HMAC-SHA256' || data.user_id === undefined) return null
    return String(data.user_id)
  } catch {
    return null
  }
}

/** 사용자가 Threads에서 올림 연결을 끊었다: 그 사용자의 토큰을 지우고 계정을 '오류(다시 연결 필요)'로 둔다. */
export function deauthorizeThreadsUser(ctx: Ctx, userId: string): number {
  const accounts = ctx.db.all<AccountRow>("SELECT * FROM accounts WHERE network = 'threads' AND mode = 'live' AND external_id = ?", userId)
  for (const account of accounts) {
    ctx.db.run(
      "UPDATE accounts SET credentials = ?, status = 'error', status_message = ?, auth_expires_at = NULL WHERE id = ?",
      ctx.secrets.encryptJson({ auth: 'oauth', user_id: userId }), 'Threads에서 올림 연결을 끊었습니다. 다시 쓰려면 계정 연결 화면에서 다시 연결해 주세요.', account.id,
    )
    logActivity(ctx, 'Threads', '계정 연결 끊김', `Threads @${account.handle} (Threads에서 연결 해제)`, account.brand_id)
  }
  return accounts.length
}

/** 사용자가 Threads에서 데이터 삭제를 요청했다: 그 사용자의 Threads 계정과 지표·게시 기록을 지운다. 확인 코드를 돌려준다. */
export function deleteThreadsUserData(ctx: Ctx, userId: string): { url: string; confirmation_code: string } {
  const accounts = ctx.db.all<{ id: number }>("SELECT id FROM accounts WHERE network = 'threads' AND mode = 'live' AND external_id = ?", userId)
  for (const { id } of accounts) removeAccount(ctx, id, 'Threads 데이터 삭제 요청')
  const code = randomBytes(8).toString('hex')
  return { url: `${ctx.baseUrl}/privacy`, confirmation_code: code }
}
