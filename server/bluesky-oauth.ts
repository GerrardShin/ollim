// Bluesky 로그인(AT Protocol OAuth)으로 계정을 연결한다.
// 앱 비밀번호를 받지 않는다. 사용자가 Bluesky 화면에서 직접 로그인해 허락하면, 올림은 꼭 필요한 권한
// (글 올리기·사진 올리기·알림 읽기)만 담긴 토큰을 받는다. 토큰은 DPoP로 이 서버가 만든 열쇠에 묶여 있어
// 토큰만 훔쳐서는 쓸 수 없고, DB에는 AES-256-GCM으로 잠가 저장한다.
//
// 연결 방식은 올림 주소(PUBLIC_URL)에 따라 정해진다.
// - loopback: 이 PC(localhost)에서 열 때. 공개 클라이언트라 Bluesky가 로그인을 최대 14일만 유지한다.
// - web: PUBLIC_URL이 https 공개 주소일 때. 이 서버가 클라이언트 정보와 공개 열쇠를 내보이는 기밀 클라이언트라
//   로그인이 훨씬 오래(최대 2년, 3개월 넘게 쓰지 않으면 만료) 유지된다.

import { randomBytes } from 'node:crypto'
import { JoseKey, NodeOAuthClient, OAuthCallbackError, OAuthResolverError, OAuthResponseError, buildAtprotoLoopbackClientMetadata, isExpectedSessionError } from '@atproto/oauth-client-node'
import type { NodeOAuthClientOptions, NodeSavedSession, NodeSavedSessionStore, NodeSavedState, NodeSavedStateStore, OAuthSession, RuntimeLock } from '@atproto/oauth-client-node'
import { blueskyProfile, normalizeBlueskyHandle } from './connectors/bluesky.ts'
import { ConnectorError } from './connectors/types.ts'
import type { OAuthChannel } from './connectors/types.ts'
import { AppError, getAccount, getBrand, isHttpUrl, logActivity } from './domain.ts'
import type { AccountRow, Ctx } from './domain.ts'
import type { BlueskyOAuthStatus } from './types.ts'

/**
 * 올림이 Bluesky에 요청하는 권한. 이것 말고는 할 수 없다(글 지우기·팔로우·프로필 바꾸기·DM 읽기 등).
 * - repo:app.bsky.feed.post?action=create: 새 글과 답글 만들기
 * - blob:image/*: 글에 붙일 사진 올리기
 * - rpc:...listNotifications: 인박스에 넣을 답글·멘션 알림 읽기(Bluesky AppView로 가는 요청)
 */
export const BLUESKY_OAUTH_SCOPE = [
  'atproto',
  'repo:app.bsky.feed.post?action=create',
  'blob:image/*',
  'rpc:app.bsky.notification.listNotifications?aud=did:web:api.bsky.app%23bsky_appview',
].join(' ')

export const BLUESKY_OAUTH_CALLBACK = '/api/bluesky/oauth/callback'
export const BLUESKY_CLIENT_METADATA = '/api/bluesky/oauth/client-metadata.json'
export const BLUESKY_JWKS = '/api/bluesky/oauth/jwks.json'
/** Bluesky 서버가 공개(루프백) 클라이언트에 주는 최대 로그인 유지 기간 */
export const LOOPBACK_SESSION_DAYS = 14

const DAY = 86_400_000
const STATE_TTL = 60 * 60_000
const LOCK_TTL = 45_000
const LOCK_WAIT = 50_000
const KEY_SETTING = 'bluesky_oauth_key'
const DEFAULT_ENTRY = 'https://bsky.social'
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const ENDED = 'Bluesky 로그인이 끝났습니다(유지 기간이 지났거나 Bluesky에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.'
const MOVED = '올림 주소(PUBLIC_URL)가 이 계정을 연결할 때와 달라 Bluesky 로그인을 쓸 수 없습니다. 주소를 되돌리거나 계정 연결 화면에서 다시 연결해 주세요.'

export type BlueskyOAuthErrorCode = 'denied' | 'expired' | 'mismatch' | 'duplicate' | 'session' | 'failed'
export type BlueskyOAuthResult =
  | { ok: true; outcome: 'connected' | 'reconnected' | 'upgraded'; accountId: number; brandId: number }
  | { ok: false; code: BlueskyOAuthErrorCode; brandId: number | null }

/** 인가를 시작할 때 저장해 두었다가 돌아왔을 때 꺼내는 값 */
interface FlowState {
  user: number
  brand: number
  account: number | null
}

// ───────────── 연결 방식 ─────────────

export function blueskyOAuthStatus(ctx: Ctx): BlueskyOAuthStatus {
  const url = new URL(ctx.baseUrl)
  if (url.protocol === 'https:') return { available: true, mode: 'web', session_days: null, reason: '' }
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) {
    return { available: true, mode: 'loopback', session_days: LOOPBACK_SESSION_DAYS, reason: '' }
  }
  return {
    available: false,
    mode: null,
    session_days: null,
    reason: 'Bluesky 로그인은 올림을 이 PC에서(localhost) 열거나 https 공개 주소(PUBLIC_URL)가 있을 때만 쓸 수 있습니다. 지금은 앱 비밀번호로 연결해 주세요.',
  }
}

/** Bluesky가 로그인 뒤 돌려보낼 주소. 루프백 방식은 localhost가 아니라 127.0.0.1이어야 한다(Bluesky 규칙). */
export function blueskyRedirectUri(ctx: Ctx): string {
  const url = new URL(ctx.baseUrl)
  if (url.protocol === 'https:') return `${ctx.baseUrl}${BLUESKY_OAUTH_CALLBACK}`
  return `http://127.0.0.1${url.port ? `:${url.port}` : ''}${BLUESKY_OAUTH_CALLBACK}`
}

// ───────────── 클라이언트 ─────────────

type TestOptions = Pick<NodeOAuthClientOptions, 'fetch' | 'allowHttp' | 'plcDirectoryUrl' | 'handleResolver'>
let testOptions: TestOptions | null = null

/** 테스트 전용: 진짜 Bluesky 대신 가짜 서버를 쓰게 한다. 바꾼 뒤 만드는 클라이언트부터 적용된다. */
export function setBlueskyOAuthTestOptions(options: TestOptions | null) {
  testOptions = options
}

const clients = new WeakMap<Ctx, Promise<NodeOAuthClient>>()

function clientFor(ctx: Ctx): Promise<NodeOAuthClient> {
  let client = clients.get(ctx)
  if (!client) {
    client = createClient(ctx)
    clients.set(ctx, client)
    client.catch(() => clients.delete(ctx))
  }
  return client
}

async function createClient(ctx: Ctx): Promise<NodeOAuthClient> {
  const status = blueskyOAuthStatus(ctx)
  if (!status.mode) throw new AppError(400, status.reason)
  const redirectUri = blueskyRedirectUri(ctx)
  const common = { stateStore: stateStore(ctx), sessionStore: sessionStore(ctx), requestLock: processLock(ctx), ...testOptions }
  if (status.mode === 'loopback') {
    return new NodeOAuthClient({
      ...common,
      clientMetadata: buildAtprotoLoopbackClientMetadata({ scope: BLUESKY_OAUTH_SCOPE, redirect_uris: [redirectUri] }),
    })
  }
  return new NodeOAuthClient({
    ...common,
    clientMetadata: {
      client_id: `${ctx.baseUrl}${BLUESKY_CLIENT_METADATA}`,
      client_name: 'Ollim',
      client_uri: ctx.baseUrl,
      redirect_uris: [redirectUri as `https://${string}`],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: BLUESKY_OAUTH_SCOPE,
      application_type: 'web',
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: 'ES256',
      dpop_bound_access_tokens: true,
      jwks_uri: `${ctx.baseUrl}${BLUESKY_JWKS}`,
    },
    keyset: [await signingKey(ctx)],
  })
}

/** 기밀 클라이언트가 자기를 증명할 때 쓰는 서명 열쇠. 한 번 만들어 암호화해 둔다. */
async function signingKey(ctx: Ctx): Promise<JoseKey> {
  const read = async () => {
    const saved = ctx.db.setting(KEY_SETTING)
    const jwk = saved ? ctx.secrets.decryptJson<Record<string, unknown>>(saved) : null
    return jwk ? JoseKey.fromJWK(jwk) : null
  }
  const existing = await read()
  if (existing) return existing
  const key = await JoseKey.generate(['ES256'], `ollim-${randomBytes(6).toString('hex')}`)
  // 웹 서버와 MCP가 동시에 만들 수 있으니, 먼저 저장된 열쇠가 있으면 그것을 함께 쓴다.
  ctx.db.tx(() => {
    const saved = ctx.db.setting(KEY_SETTING)
    if (!saved || !ctx.secrets.decryptJson(saved)) ctx.db.setSetting(KEY_SETTING, ctx.secrets.encryptJson(key.privateJwk))
  })
  return (await read()) ?? key
}

/** web 방식일 때 Bluesky가 가져가는 클라이언트 정보. 루프백 방식이면 null */
export async function blueskyClientMetadata(ctx: Ctx): Promise<unknown> {
  if (blueskyOAuthStatus(ctx).mode !== 'web') return null
  return (await clientFor(ctx)).clientMetadata
}

/** web 방식일 때 내보이는 공개 열쇠 목록. 루프백 방식이면 null */
export async function blueskyJwks(ctx: Ctx): Promise<unknown> {
  if (blueskyOAuthStatus(ctx).mode !== 'web') return null
  return (await clientFor(ctx)).jwks
}

// ───────────── 저장소와 잠금 ─────────────

function stateStore(ctx: Ctx): NodeSavedStateStore {
  return {
    async set(key, value) {
      const now = Date.now()
      ctx.db.run('DELETE FROM bluesky_oauth_states WHERE created_at < ?', now - STATE_TTL)
      ctx.db.run('INSERT OR REPLACE INTO bluesky_oauth_states (key, value, created_at) VALUES (?, ?, ?)', key, ctx.secrets.encryptJson(value), now)
    },
    async get(key) {
      const row = ctx.db.get<{ value: string; created_at: number }>('SELECT value, created_at FROM bluesky_oauth_states WHERE key = ?', key)
      if (!row || Date.now() - row.created_at > STATE_TTL) return undefined
      return ctx.secrets.decryptJson<NodeSavedState>(row.value) ?? undefined
    },
    async del(key) {
      ctx.db.run('DELETE FROM bluesky_oauth_states WHERE key = ?', key)
    },
  }
}

function sessionStore(ctx: Ctx): NodeSavedSessionStore {
  return {
    async set(did, value) {
      ctx.db.run(
        `INSERT INTO bluesky_oauth_sessions (did, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(did) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        did, ctx.secrets.encryptJson(value), Date.now(),
      )
    },
    async get(did) {
      const value = ctx.db.value<string>('SELECT value FROM bluesky_oauth_sessions WHERE did = ?', did)
      return value ? ctx.secrets.decryptJson<NodeSavedSession>(value) ?? undefined : undefined
    },
    async del(did) {
      ctx.db.run('DELETE FROM bluesky_oauth_sessions WHERE did = ?', did)
    },
  }
}

/**
 * 웹 서버와 MCP(stdio) 프로세스가 같은 갱신 토큰을 동시에 쓰지 않게 하는 잠금.
 * Bluesky의 갱신 토큰은 한 번만 쓸 수 있어서, 둘이 동시에 갱신하면 한쪽 로그인이 끊긴다.
 * 두 프로세스가 같은 SQLite 파일을 쓰므로 그 안의 표 한 줄을 잠금으로 쓴다.
 */
export function processLock(ctx: Ctx): RuntimeLock {
  return async (name, fn) => {
    const owner = `${process.pid}:${randomBytes(6).toString('hex')}`
    const deadline = Date.now() + LOCK_WAIT
    for (;;) {
      const now = Date.now()
      ctx.db.run('DELETE FROM locks WHERE name = ? AND expires_at < ?', name, now)
      if (ctx.db.run('INSERT OR IGNORE INTO locks (name, owner, expires_at) VALUES (?, ?, ?)', name, owner, now + LOCK_TTL).changes === 1) break
      if (now > deadline) throw new Error('다른 작업이 같은 로그인 정보를 갱신하는 중입니다. 잠시 뒤에 다시 시도해 주세요.')
      await new Promise((resolve) => setTimeout(resolve, 80 + Math.random() * 80))
    }
    try {
      return await fn()
    } finally {
      ctx.db.run('DELETE FROM locks WHERE name = ? AND owner = ?', name, owner)
    }
  }
}

// ───────────── 연결 시작과 마무리 ─────────────

/** Bluesky 로그인 화면 주소를 만든다. account_id가 있으면 그 계정을 다시 연결(또는 앱 비밀번호에서 바꾸기)한다. */
export async function startBlueskyOAuth(
  ctx: Ctx,
  userId: number,
  input: { brand_id: number; handle?: string; account_id?: number },
): Promise<string> {
  getBrand(ctx, input.brand_id)
  let target = (input.handle ?? '').trim().replace(/^@+/, '')
  if (input.account_id !== undefined) {
    const account = getAccount(ctx, input.account_id)
    if (account.brand_id !== input.brand_id || account.network !== 'bluesky' || account.mode !== 'live') {
      throw new AppError(400, 'Bluesky에 실제로 연결한 계정만 다시 연결할 수 있습니다.')
    }
    target = account.external_id || account.handle
  }
  const client = await clientFor(ctx)
  const flow: FlowState = { user: userId, brand: input.brand_id, account: input.account_id ?? null }
  try {
    const url = await client.authorize(target ? normalizeBlueskyHandle(target) : DEFAULT_ENTRY, {
      state: JSON.stringify(flow),
      ui_locales: 'ko en',
      signal: AbortSignal.timeout(20_000),
    })
    return url.href
  } catch (error) {
    throw new AppError(400, startError(error))
  }
}

function startError(error: unknown): string {
  if (error instanceof AppError) return error.message
  const name = (error as Error)?.name
  if (name === 'TimeoutError' || name === 'AbortError') return 'Bluesky가 제때 답하지 않았습니다. 잠시 뒤에 다시 시도해 주세요.'
  if (error instanceof OAuthResolverError) return '그 핸들의 Bluesky 계정이나 로그인 서버를 찾지 못했습니다. 핸들을 다시 확인해 주세요.'
  if (error instanceof OAuthResponseError) {
    return `Bluesky가 로그인 요청을 받지 않았습니다(${[error.error, error.errorDescription].filter(Boolean).join(': ') || `HTTP ${error.status}`}).`
  }
  return `Bluesky 로그인을 시작하지 못했습니다: ${(error as Error)?.message ?? error}`
}

function parseFlow(raw: string | null | undefined): FlowState | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<FlowState>
    if (!Number.isSafeInteger(value.user) || !Number.isSafeInteger(value.brand)) return null
    return { user: value.user!, brand: value.brand!, account: Number.isSafeInteger(value.account) ? value.account! : null }
  } catch {
    return null
  }
}

/**
 * Bluesky에서 돌아온 요청을 마무리하고 계정을 만들거나 바꾼다. 실패해도 예외 대신 이유 코드를 돌려준다.
 * sessionUserId는 돌아온 브라우저의 로그인 사용자다. web 방식(https)은 같은 주소로 돌아오므로 시작한 사람과 같은지 확인한다
 * (남에게 로그인 링크를 보내 그 사람의 계정을 붙이는 일을 막는다). 이 PC 방식은 127.0.0.1로 돌아와 쿠키가 없어 확인할 수 없다.
 */
export async function finishBlueskyOAuth(ctx: Ctx, params: URLSearchParams, sessionUserId: number | null = null): Promise<BlueskyOAuthResult> {
  let client: NodeOAuthClient
  let session: OAuthSession
  let rawState: string | null
  try {
    client = await clientFor(ctx)
    // 돌아올 주소는 하나뿐이라 라이브러리가 클라이언트 정보의 첫 주소를 그대로 쓴다.
    ;({ session, state: rawState } = await client.callback(params))
  } catch (error) {
    const flow = error instanceof OAuthCallbackError ? parseFlow(error.state) : null
    const message = String((error as Error)?.message ?? '')
    const code: BlueskyOAuthErrorCode = params.get('error') === 'access_denied' ? 'denied' : /Unknown authorization session|Missing "state"/.test(message) ? 'expired' : 'failed'
    if (code === 'failed') console.error('Bluesky 로그인을 마무리하지 못했습니다:', message)
    return { ok: false, code, brandId: flow?.brand ?? null }
  }

  const did = session.did
  const flow = parseFlow(rawState)
  const userName = flow ? ctx.db.value<string>('SELECT name FROM users WHERE id = ?', flow.user) : undefined
  // 시작한 사용자의 브랜드인지 다시 확인한다(그사이 브랜드나 사용자가 지워졌을 수 있다).
  if (!flow || userName === undefined || !ctx.db.get('SELECT 1 FROM brands WHERE id = ? AND owner_id = ?', flow.brand, flow.user)) {
    await pruneBlueskySessions(ctx)
    return { ok: false, code: 'failed', brandId: null }
  }
  if (blueskyOAuthStatus(ctx).mode === 'web' && sessionUserId !== flow.user) {
    await pruneBlueskySessions(ctx)
    return { ok: false, code: 'session', brandId: null }
  }

  const profile = await blueskyProfile(did).catch(() => null)
  const handle = profile?.handle ?? did
  const now = Date.now()
  const expiresAt = blueskyOAuthStatus(ctx).mode === 'loopback' ? now + LOOPBACK_SESSION_DAYS * DAY : null
  // 어느 클라이언트(올림 주소)로 받은 로그인인지 함께 적어 둔다. 주소가 바뀐 뒤 갱신하다 로그인이 지워지는 일을 막는 데 쓴다.
  const credentials = ctx.secrets.encryptJson({ auth: 'oauth', did, client: client.clientMetadata.client_id })

  /** 있던 계정을 Bluesky 로그인 방식으로 바꾼다. 앱 비밀번호는 이때 지운다. 지난 지표와 예약 글은 그대로 둔다. */
  const adopt = (account: AccountRow): BlueskyOAuthResult => {
    const outcome = account.auth === 'oauth' ? 'reconnected' : 'upgraded'
    ctx.db.run(
      "UPDATE accounts SET credentials = ?, external_id = ?, auth = 'oauth', auth_expires_at = ?, status = 'ok', status_message = '' WHERE id = ?",
      credentials, did, expiresAt, account.id,
    )
    logActivity(ctx, userName, outcome === 'reconnected' ? '계정 다시 연결' : '계정 연결 방식 변경', `Bluesky @${handle} (Bluesky 로그인)`, account.brand_id)
    return { ok: true, outcome, accountId: account.id, brandId: account.brand_id }
  }

  let result: BlueskyOAuthResult
  if (flow.account !== null) {
    const account = ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE id = ? AND network = 'bluesky' AND mode = 'live'", flow.account)
    if (!account) result = { ok: false, code: 'failed', brandId: flow.brand }
    else if (account.external_id && account.external_id !== did) result = { ok: false, code: 'mismatch', brandId: account.brand_id }
    else result = adopt(account)
  } else {
    // 같은 브랜드에 이미 연결된 같은 계정이면 새로 만들지 않고 그 계정을 바꾼다.
    const same =
      ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE brand_id = ? AND network = 'bluesky' AND mode = 'live' AND external_id = ?", flow.brand, did) ??
      ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE brand_id = ? AND network = 'bluesky' AND handle = ?", flow.brand, handle)
    if (same && (same.mode !== 'live' || (same.external_id && same.external_id !== did))) {
      // 같은 핸들의 데모 계정이나 다른 Bluesky 계정이 이미 있다.
      result = { ok: false, code: 'duplicate', brandId: flow.brand }
    } else if (same) {
      result = adopt(same)
    } else {
      const id = ctx.db.run(
        `INSERT INTO accounts (brand_id, network, mode, handle, display_name, avatar_url, external_id, credentials, followers, auth, auth_expires_at, created_at)
         VALUES (?, 'bluesky', 'live', ?, ?, ?, ?, ?, ?, 'oauth', ?, ?)`,
        flow.brand, handle, profile?.displayName ?? '', profile && isHttpUrl(profile.avatarUrl) ? profile.avatarUrl : '', did, credentials,
        profile?.followers ?? 0, expiresAt, now,
      ).lastId
      logActivity(ctx, userName, '계정 연결', `Bluesky @${handle} (Bluesky 로그인)`, flow.brand)
      result = { ok: true, outcome: 'connected', accountId: id, brandId: flow.brand }
    }
  }
  if (result.ok) {
    // 같은 Bluesky 계정을 다른 브랜드에도 Bluesky 로그인으로 연결해 두었다면 그쪽도 새 로그인을 함께 쓴다(로그인은 계정마다 하나).
    ctx.db.run("UPDATE accounts SET auth_expires_at = ? WHERE network = 'bluesky' AND auth = 'oauth' AND external_id = ?", expiresAt, did)
    ctx.db.run(
      "UPDATE accounts SET status = 'ok', status_message = '' WHERE network = 'bluesky' AND auth = 'oauth' AND external_id = ? AND status = 'error'",
      did,
    )
  } else {
    await pruneBlueskySessions(ctx)
  }
  return result
}

/** 어느 계정도 쓰지 않는 Bluesky 로그인은 Bluesky에 폐기를 요청하고 지운다. 계정·브랜드를 지운 뒤에 부른다. */
export async function pruneBlueskySessions(ctx: Ctx): Promise<number> {
  const unused = ctx.db.all<{ did: string }>(
    `SELECT did FROM bluesky_oauth_sessions s WHERE NOT EXISTS (
       SELECT 1 FROM accounts a WHERE a.network = 'bluesky' AND a.mode = 'live' AND a.auth = 'oauth' AND a.external_id = s.did)`,
  )
  if (unused.length === 0) return 0
  const client = await clientFor(ctx).catch(() => null)
  for (const { did } of unused) {
    try {
      await client?.revoke(did)
    } catch {
      // 폐기 요청이 실패해도(이미 끝난 로그인 등) 저장해 둔 토큰은 지운다.
    }
    ctx.db.run('DELETE FROM bluesky_oauth_sessions WHERE did = ?', did)
  }
  return unused.length
}

// ───────────── 커넥터가 쓰는 요청 통로 ─────────────

/**
 * 저장된 로그인을 되살려 요청 통로를 만든다. 토큰이 곧 끝나면 잠금 안에서 갱신한다.
 * expectedClient는 연결할 때 쓴 클라이언트 ID다. 지금 클라이언트와 다르면(PUBLIC_URL이 바뀌었거나 MCP와 웹 서버의
 * 설정이 다르면) 갱신하다 라이브러리가 로그인을 지워 버리므로, 그 전에 멈추고 알린다.
 */
export async function blueskyChannel(ctx: Ctx, did: string, expectedClient?: string): Promise<OAuthChannel> {
  let session: OAuthSession
  try {
    const client = await clientFor(ctx)
    if (expectedClient && client.clientMetadata.client_id !== expectedClient) throw new ConnectorError(MOVED, true)
    session = await client.restore(did)
  } catch (error) {
    throw sessionError(error)
  }
  return {
    did: session.did,
    async send(path, init) {
      try {
        return await session.fetchHandler(path, init)
      } catch (error) {
        throw sessionError(error)
      }
    },
  }
}

function sessionError(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error
  if (error instanceof AppError) return new ConnectorError(error.message, true)
  if (isExpectedSessionError(error)) return new ConnectorError(ENDED, true)
  const name = (error as Error)?.name
  if (name === 'TimeoutError' || name === 'AbortError') return new ConnectorError('Bluesky에 연결하지 못했습니다(시간 초과).')
  return new ConnectorError(`Bluesky에 연결하지 못했습니다: ${(error as Error)?.message ?? error}`)
}
