// 소셜 로그인(OAuth)으로 계정을 연결하는 공통 흐름. Threads·Instagram·Facebook 페이지·LinkedIn이 함께 쓴다.
// (Bluesky는 AT Protocol OAuth라 bluesky-oauth.ts가 따로 맡는다.)
//
// 네트워크마다 다른 것(인가 주소, 코드 → 토큰 바꾸기, 프로필, 토큰 갱신)은 SocialProvider로 받고,
// 같은 것(앱 설정 저장, 로그인 시작·돌아오기, 시작한 사람 확인, 계정 만들기·다시 연결, 토큰 갱신 잠금,
// Meta 연결 해제·데이터 삭제 알림)은 여기서 한다.
//
// 앱 설정: 환경 변수(예: THREADS_APP_ID·THREADS_APP_SECRET) 또는 관리자가 설정 화면에서 저장한다(시크릿은 암호화).
// 개발자 앱에 넣을 주소(PUBLIC_URL 기준, https여야 한다)
// - 리디렉션 URI:            {PUBLIC_URL}/api/{network}/oauth/callback
// - 연결 해제 콜백(Meta만):  {PUBLIC_URL}/api/{network}/deauthorize
// - 데이터 삭제 요청(Meta만): {PUBLIC_URL}/api/{network}/data-deletion
//
// 토큰은 계정 자격 증명에 AES-256-GCM으로 잠가 저장한다. 갱신할 수 있는 네트워크는 끝나기 전에 잠금 안에서 갱신한다
// (웹 서버와 MCP(stdio)가 같은 DB를 쓰므로 한 쪽만 갱신하게).
// 돌아오기는 로그인 쿠키로 시작한 사람인지 다시 확인한다(남에게 로그인 링크를 보내 그 사람의 계정을 붙이는 일을 막는다).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { processLock } from './bluesky-oauth.ts'
import { ConnectorError } from './connectors/types.ts'
import { AppError, getAccount, getBrand, isHttpUrl, logActivity } from './domain.ts'
import type { AccountRow, Ctx } from './domain.ts'
import { NETWORKS } from './networks.ts'
import { removeAccount } from './sync.ts'
import { socialProvider } from './social-registry.ts'
import type { SocialAppStatus, SocialNetwork } from './types.ts'

const DAY = 86_400_000
const FLOW_TTL = 15 * 60_000
const MAX_FLOWS = 500
/** 한 사람이 동시에 진행할 수 있는 로그인 수(한 사람이 목록을 채워 남의 로그인을 밀어내지 못하게) */
const MAX_FLOWS_PER_USER = 5

export interface AppConfig {
  appId: string
  appSecret: string
  /** 로그인 구성 ID(Facebook Login for Business의 config_id). 구성 칸이 있는 네트워크에서 넣었을 때만 있다 */
  configId?: string
  source: 'env' | 'settings'
}

/** 로그인으로 받은, 연결할 계정 하나(Facebook은 허락한 페이지마다 하나씩 온다) */
export interface SocialGrant {
  externalId: string
  handle: string
  displayName: string
  avatarUrl: string
  token: string
  /** 토큰이 끝나는 때. 끝나지 않는 토큰(Facebook 페이지)은 null */
  expiresAt: number | null
  /** 자격 증명에 함께 둘 값(예: person_id = 로그인한 사람의 ID. Meta 연결 해제 알림을 맞춰 보는 데 쓴다) */
  extra?: Record<string, string>
}

export interface SocialProvider {
  network: SocialNetwork
  /** 화면·기록에 쓰는 이름(예: 'Threads') */
  label: string
  /** 앱 설정 칸 이름(예: 'Threads 앱 ID') */
  idLabel: string
  secretLabel: string
  env: { id: string; secret: string }
  idPattern: RegExp
  secretPattern: RegExp
  /** 받을 권한(화면 안내에도 쓴다) */
  scope: string[]
  /**
   * 세 번째 칸(선택): 로그인 구성 ID. Instagram은 이 값을 넣으면 통합 로그인(Facebook Login for Business 구성),
   * 비우면 Instagram 로그인 방식으로 연결한다.
   */
  configField?: { label: string; env: string; pattern: RegExp; hint: string }
  /** 구성 ID로 연결할 때 구성에 넣어야 하는 권한(화면 안내용) */
  configScope?: string[]
  authorizeUrl(app: AppConfig, redirectUri: string, state: string): string
  /** 돌아온 코드를 토큰으로 바꾸고 연결할 계정(들)을 준다. */
  exchange(app: AppConfig, code: string, redirectUri: string): Promise<SocialGrant[]>
  /** 토큰 갱신. 없으면 갱신하지 않고, 끝나면 다시 연결해야 한다. app은 관리자가 앱 설정을 지웠으면 null이다(Threads·Instagram 갱신은 시크릿이 필요 없다). */
  refresh?(app: AppConfig | null, token: string): Promise<{ token: string; expiresAt: number }>
  /** 끝나기 이만큼 안쪽이면 갱신한다 */
  refreshWithin?: number
  /** 발급하고 이만큼 지나야 갱신해 준다 */
  refreshAfter?: number
  /** 갱신 실패가 '토큰이 이미 무효'라는 뜻인지 */
  isTokenInvalid(error: unknown): boolean
  /** 오류를 사람이 읽을 문장으로(auth면 다시 연결) */
  explain(error: unknown): ConnectorError
  /** 연결을 해제할 때 그 네트워크에 토큰 취소를 요청한다(YouTube 개발자 정책은 해제 즉시 취소를 요구한다). 실패해도 던지지 않는다. */
  revoke?(token: string): Promise<void>
  /** Meta처럼 연결 해제·데이터 삭제 알림(signed_request)을 보내는지 */
  metaCallbacks: boolean
  /** 끝나면 다시 연결해 달라는 문장 */
  endedMessage: string
}

// 등록부는 순환 import를 피하려고 social-registry.ts에 둔다.
export { registerSocialProvider, socialProvider, socialProviders } from './social-registry.ts'

export type SocialOAuthErrorCode = 'denied' | 'expired' | 'mismatch' | 'duplicate' | 'not_configured' | 'session' | 'empty' | 'failed'
export type SocialOAuthResult =
  | { ok: true; outcome: 'connected' | 'reconnected'; accountIds: number[]; brandId: number }
  | { ok: false; code: SocialOAuthErrorCode; brandId: number | null }

interface Flow {
  network: SocialNetwork
  user: number
  brand: number
  account: number | null
  expires: number
}

// 진행 중인 로그인. 시작과 돌아오기 모두 웹 서버 한 프로세스에서 하므로 메모리에 둔다(서버를 다시 켜면 다시 시도하면 된다).
const flows = new Map<string, Flow>()

// ───────────── 앱 설정 ─────────────

const settingKeys = (network: SocialNetwork) => ({ id: `${network}_app_id`, secret: `${network}_app_secret`, config: `${network}_config_id`, members: `${network}_members_open` })

function envConfigured(provider: SocialProvider) {
  return !!(process.env[provider.env.id]?.trim() && process.env[provider.env.secret]?.trim())
}

export function appConfig(ctx: Ctx, provider: SocialProvider): AppConfig | null {
  if (envConfigured(provider)) {
    const configId = provider.configField ? process.env[provider.configField.env]?.trim() : undefined
    return { appId: process.env[provider.env.id]!.trim(), appSecret: process.env[provider.env.secret]!.trim(), ...(configId && { configId }), source: 'env' }
  }
  const keys = settingKeys(provider.network)
  const appId = ctx.db.setting(keys.id)
  const stored = ctx.db.setting(keys.secret)
  const appSecret = stored ? ctx.secrets.decryptJson<string>(stored) : null
  const configId = provider.configField ? ctx.db.setting(keys.config) : null
  return appId && appSecret ? { appId, appSecret, ...(configId && { configId }), source: 'settings' } : null
}

export const socialRedirectUri = (ctx: Ctx, network: SocialNetwork) => `${ctx.baseUrl}/api/${network}/oauth/callback`

export function socialStatus(ctx: Ctx, provider: SocialProvider): SocialAppStatus {
  const found = appConfig(ctx, provider)
  const https = new URL(ctx.baseUrl).protocol === 'https:'
  const reason = !https
    ? `${provider.label} 로그인은 올림이 https 공개 주소(PUBLIC_URL)로 열려 있어야 쓸 수 있습니다.`
    : !found
      ? `관리자가 설정 › 내 계정에서 ${provider.label} 앱을 먼저 등록해야 합니다.`
      : ''
  return {
    network: provider.network,
    enabled: https && !!found,
    members_open: ctx.db.setting(settingKeys(provider.network).members) === '1',
    configured: !!found,
    source: found?.source ?? null,
    app_id: found?.appId ?? null,
    config_id: found?.configId ?? null,
    config_field: provider.configField ? { label: provider.configField.label, hint: provider.configField.hint } : null,
    redirect_uri: socialRedirectUri(ctx, provider.network),
    deauthorize_url: provider.metaCallbacks ? `${ctx.baseUrl}/api/${provider.network}/deauthorize` : null,
    data_deletion_url: provider.metaCallbacks ? `${ctx.baseUrl}/api/${provider.network}/data-deletion` : null,
    scope: found?.configId && provider.configScope ? provider.configScope : provider.scope,
    reason,
  }
}

export function saveSocialConfig(
  ctx: Ctx, provider: SocialProvider, input: { app_id: string; app_secret: string; config_id?: string }, actor: string,
): SocialAppStatus {
  if (envConfigured(provider)) {
    throw new AppError(409, `환경 변수(${provider.env.id}·${provider.env.secret})로 설정돼 있어 화면에서는 바꿀 수 없습니다.`)
  }
  const appId = input.app_id.trim()
  const appSecret = input.app_secret.trim()
  if (!provider.idPattern.test(appId)) throw new AppError(400, `${provider.idLabel}를 확인해 주세요. 개발자 앱 화면의 값을 앞뒤 공백 없이 그대로 붙여 넣어 주세요.`)
  if (!provider.secretPattern.test(appSecret)) throw new AppError(400, `${provider.secretLabel}을 확인해 주세요. 개발자 앱 화면의 값을 앞뒤 공백 없이 그대로 붙여 넣어 주세요.`)
  const configId = (input.config_id ?? '').trim()
  if (configId && (!provider.configField || !provider.configField.pattern.test(configId))) {
    throw new AppError(400, `${provider.configField?.label ?? '구성 ID'}를 확인해 주세요. 숫자로 된 값입니다.`)
  }
  const keys = settingKeys(provider.network)
  ctx.db.tx(() => {
    ctx.db.setSetting(keys.id, appId)
    ctx.db.setSetting(keys.secret, ctx.secrets.encryptJson(appSecret))
    ctx.db.setSetting(keys.config, configId || null)
  })
  logActivity(ctx, actor, `${provider.label} 앱 설정 저장`, appId)
  return socialStatus(ctx, provider)
}

export function removeSocialConfig(ctx: Ctx, provider: SocialProvider, actor: string): SocialAppStatus {
  if (envConfigured(provider)) {
    throw new AppError(409, `환경 변수로 설정돼 있습니다. 끄려면 ${provider.env.id}·${provider.env.secret} 환경 변수를 지워 주세요.`)
  }
  const keys = settingKeys(provider.network)
  ctx.db.tx(() => {
    ctx.db.setSetting(keys.id, null)
    ctx.db.setSetting(keys.secret, null)
    ctx.db.setSetting(keys.config, null)
    ctx.db.setSetting(keys.members, null)
  })
  logActivity(ctx, actor, `${provider.label} 앱 설정 삭제`)
  return socialStatus(ctx, provider)
}

/**
 * 자동 게시를 모든 회원에게 열거나 닫는다. 앱 심사를 통과하기 전에는 테스터로 초대한 계정만 로그인할 수 있어,
 * 닫아 두면 회원에게는 직접 게시를 먼저 권한다(초대받은 회원은 그래도 연결할 수 있다).
 */
export function setSocialMembersOpen(ctx: Ctx, provider: SocialProvider, open: boolean, actor: string): SocialAppStatus {
  if (open && !appConfig(ctx, provider)) throw new AppError(400, `${provider.label} 앱을 먼저 등록해 주세요.`)
  ctx.db.setSetting(settingKeys(provider.network).members, open ? '1' : null)
  logActivity(ctx, actor, `${provider.label} 자동 게시`, open ? '모든 회원에게 엶' : '회원에게 닫음')
  return socialStatus(ctx, provider)
}

// ───────────── 연결 시작과 마무리 ─────────────

function pruneFlows(userId: number, now = Date.now()) {
  for (const [key, flow] of flows) if (flow.expires < now) flows.delete(key)
  const mine = [...flows].filter(([, flow]) => flow.user === userId)
  for (const [key] of mine.slice(0, Math.max(0, mine.length - MAX_FLOWS_PER_USER + 1))) flows.delete(key)
  while (flows.size >= MAX_FLOWS) flows.delete(flows.keys().next().value as string)
}

/** 로그인 화면 주소를 만든다. account_id가 있으면 그 계정을 다시 연결한다. */
export function startSocialOAuth(ctx: Ctx, provider: SocialProvider, userId: number, input: { brand_id: number; account_id?: number }): string {
  const status = socialStatus(ctx, provider)
  const config = appConfig(ctx, provider)
  if (!status.enabled || !config) throw new AppError(400, status.reason)
  getBrand(ctx, input.brand_id)
  if (input.account_id !== undefined) {
    const account = getAccount(ctx, input.account_id)
    // 직접 게시 계정은 로그인하면 자동 게시로 바뀐다(예약한 글은 그대로 이어진다).
    if (account.brand_id !== input.brand_id || account.network !== provider.network || account.mode === 'demo') {
      throw new AppError(400, `${provider.label} 자동 게시나 직접 게시 계정만 로그인으로 이어 갈 수 있습니다.`)
    }
  }
  pruneFlows(userId)
  const state = randomBytes(24).toString('base64url')
  flows.set(state, { network: provider.network, user: userId, brand: input.brand_id, account: input.account_id ?? null, expires: Date.now() + FLOW_TTL })
  return provider.authorizeUrl(config, socialRedirectUri(ctx, provider.network), state)
}

/**
 * 돌아온 요청을 마무리하고 계정을 만들거나 바꾼다. 실패해도 예외 대신 이유 코드를 돌려준다.
 * sessionUserId는 돌아온 브라우저의 로그인 사용자다. 시작한 사람과 다르면(남에게 받은 링크로 로그인한 경우) 붙이지 않는다.
 */
export async function finishSocialOAuth(ctx: Ctx, provider: SocialProvider, params: URLSearchParams, sessionUserId: number | null): Promise<SocialOAuthResult> {
  const state = params.get('state') ?? ''
  const flow = flows.get(state)
  flows.delete(state)
  if (!flow || flow.network !== provider.network || flow.expires < Date.now()) return { ok: false, code: 'expired', brandId: flow?.brand ?? null }
  if (sessionUserId !== flow.user) return { ok: false, code: 'session', brandId: null }
  if (params.get('error')) {
    const error = params.get('error')
    return { ok: false, code: error === 'access_denied' || error === 'user_cancelled_login' || error === 'user_cancelled_authorize' ? 'denied' : 'failed', brandId: flow.brand }
  }
  const config = appConfig(ctx, provider)
  if (!config) return { ok: false, code: 'not_configured', brandId: flow.brand }
  // Meta는 돌려보내는 주소 끝에 '#_'를 붙인다. 브라우저는 # 뒤를 보내지 않지만, 혹시 섞여 오면 떼어 낸다.
  const code = (params.get('code') ?? '').replace(/#_?$/, '')
  if (!code) return { ok: false, code: 'failed', brandId: flow.brand }

  let grants: SocialGrant[]
  try {
    grants = await provider.exchange(config, code, socialRedirectUri(ctx, provider.network))
  } catch (error) {
    console.error(`${provider.label} 로그인을 마무리하지 못했습니다:`, (error as Error)?.message ?? error)
    return { ok: false, code: 'failed', brandId: flow.brand }
  }
  if (grants.length === 0) return { ok: false, code: 'empty', brandId: flow.brand }

  const userName = ctx.db.value<string>('SELECT name FROM users WHERE id = ?', flow.user)
  // 시작한 사용자의 브랜드인지 다시 확인한다(그사이 브랜드나 사용자가 지워졌을 수 있다).
  if (userName === undefined || !ctx.db.get('SELECT 1 FROM brands WHERE id = ? AND owner_id = ?', flow.brand, flow.user)) {
    return { ok: false, code: 'failed', brandId: null }
  }
  try {
    return saveGrants(ctx, provider, flow, userName, grants)
  } catch (error) {
    // 동시에 두 번 연결하는 등으로 DB 규칙에 걸려도 화면에는 원시 오류 대신 '실패'로 돌려보낸다.
    console.error(`${provider.label} 계정을 저장하지 못했습니다:`, (error as Error)?.message ?? error)
    return { ok: false, code: 'failed', brandId: flow.brand }
  }
}

function saveGrants(ctx: Ctx, provider: SocialProvider, flow: Flow, userName: string, grants: SocialGrant[]): SocialOAuthResult {
  const network = provider.network
  const now = Date.now()
  const label = provider.label

  const credentialsOf = (grant: SocialGrant) =>
    ctx.secrets.encryptJson({ ...grant.extra, auth: 'oauth', token: grant.token, user_id: grant.externalId, issued_at: String(now) })

  const adopt = (account: AccountRow, grant: SocialGrant) => {
    // 핸들이 바뀌었는데 같은 브랜드에 그 핸들이 이미 있으면 핸들은 그대로 둔다(sync.ts의 applyProfile과 같다).
    const taken = grant.handle !== account.handle &&
      ctx.db.get('SELECT 1 FROM accounts WHERE brand_id = ? AND network = ? AND handle = ? AND id != ?', account.brand_id, network, grant.handle, account.id)
    ctx.db.run(
      `UPDATE accounts SET mode = 'live', credentials = ?, external_id = ?, handle = ?, display_name = ?, avatar_url = ?, auth = 'oauth', auth_expires_at = ?,
         status = 'ok', status_message = '' WHERE id = ?`,
      credentialsOf(grant), grant.externalId, taken ? account.handle : grant.handle, grant.displayName, isHttpUrl(grant.avatarUrl) ? grant.avatarUrl : '',
      grant.expiresAt, account.id,
    )
    logActivity(ctx, userName, account.mode === 'manual' ? '자동 게시로 바꿈' : '계정 다시 연결', `${label} @${grant.handle} (${label} 로그인)`, account.brand_id)
    return account.id
  }

  if (flow.account !== null) {
    const account = ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE id = ? AND brand_id = ? AND network = ? AND mode != 'demo'", flow.account, flow.brand, network)
    if (!account) return { ok: false, code: 'failed', brandId: flow.brand }
    const manual = account.mode === 'manual'
    // 직접 게시 계정은 아이디만 알고 있어 아이디(또는 채널·페이지 번호)로 찾는다. 다른 계정으로 로그인했는데 그대로 바꾸면
    // 예약해 둔 글이 엉뚱한 계정에 올라가므로, 맞는 것이 없으면 멈춘다.
    // LinkedIn만은 프로필 주소용 아이디를 앱에 주지 않아 견줄 수 없다. 로그인한 사람 한 명뿐이라 그 사람으로 본다.
    const typed = account.handle.toLowerCase()
    const byHandle = () => grants.find((g) => g.handle.toLowerCase() === typed || g.externalId.toLowerCase() === typed) ?? (!manual || network === 'linkedin' ? grants[0] : null)
    const grant = grants.find((g) => g.externalId === account.external_id) ?? (account.external_id ? null : byHandle())
    if (!grant) return { ok: false, code: 'mismatch', brandId: flow.brand }
    // 같은 계정이 이미 자동 게시로 연결돼 있으면 둘이 되지 않게 멈춘다.
    if (manual && ctx.db.get("SELECT 1 FROM accounts WHERE brand_id = ? AND network = ? AND external_id = ? AND id != ?", flow.brand, network, grant.externalId, account.id)) {
      return { ok: false, code: 'duplicate', brandId: flow.brand }
    }
    return { ok: true, outcome: manual ? 'connected' : 'reconnected', accountIds: [ctx.db.tx(() => adopt(account, grant))], brandId: flow.brand }
  }

  // 같은 핸들의 데모 계정이나 다른 실제 계정이 있으면 하나도 붙이지 않는다(일부만 붙이면 헷갈린다).
  // 같은 아이디의 직접 게시 계정이 있으면 새로 만들지 않고 자동 게시로 바꾼다.
  const plan = grants.map((grant) => {
    const same =
      ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE brand_id = ? AND network = ? AND mode = 'live' AND external_id = ?", flow.brand, network, grant.externalId) ??
      ctx.db.get<AccountRow>(
        "SELECT * FROM accounts WHERE brand_id = ? AND network = ? AND (handle = ? OR (mode = 'manual' AND lower(handle) = lower(?)))",
        flow.brand, network, grant.handle, grant.handle,
      )
    return { grant, same }
  })
  if (plan.some(({ grant, same }) => same && (same.mode === 'demo' || (same.external_id && same.external_id !== grant.externalId)))) {
    return { ok: false, code: 'duplicate', brandId: flow.brand }
  }
  const ids = ctx.db.tx(() =>
    plan.map(({ grant, same }) => {
      if (same) return adopt(same, grant)
      const id = ctx.db.run(
        `INSERT INTO accounts (brand_id, network, mode, handle, display_name, avatar_url, external_id, credentials, followers, auth, auth_expires_at, created_at)
         VALUES (?, ?, 'live', ?, ?, ?, ?, ?, 0, 'oauth', ?, ?)`,
        flow.brand, network, grant.handle, grant.displayName, isHttpUrl(grant.avatarUrl) ? grant.avatarUrl : '', grant.externalId, credentialsOf(grant),
        grant.expiresAt, now,
      ).lastId
      logActivity(ctx, userName, '계정 연결', `${label} @${grant.handle} (${label} 로그인)`, flow.brand)
      return id
    }),
  )
  return { ok: true, outcome: plan.every(({ same }) => same?.mode === 'live') ? 'reconnected' : 'connected', accountIds: ids, brandId: flow.brand }
}

// ───────────── 토큰 쓰기와 갱신 ─────────────

interface StoredToken {
  token: string
  issuedAt: number
  /** 0이면 끝나지 않는 토큰 */
  expiresAt: number
}

function storedToken(ctx: Ctx, accountId: number): StoredToken | null {
  const row = ctx.db.get<Pick<AccountRow, 'credentials' | 'auth_expires_at'>>('SELECT credentials, auth_expires_at FROM accounts WHERE id = ?', accountId)
  const credentials = row ? ctx.secrets.decryptJson<Record<string, string>>(row.credentials) : null
  if (!row || !credentials?.token) return null
  return { token: credentials.token, issuedAt: Number(credentials.issued_at) || 0, expiresAt: row.auth_expires_at ?? 0 }
}

function needsRefresh(provider: SocialProvider, stored: StoredToken, now: number) {
  if (!provider.refresh || !stored.expiresAt) return false
  return stored.expiresAt - now < (provider.refreshWithin ?? 30 * DAY) && now - stored.issuedAt > (provider.refreshAfter ?? DAY)
}

/**
 * 계정의 접근 토큰을 준다. 갱신할 수 있는 네트워크는 끝나기 전에 먼저 갱신한다.
 * 갱신은 잠금 안에서 DB를 다시 읽고 한 쪽만 한다. 갱신이 실패해도 지금 토큰이 아직 살아 있으면 그대로 쓴다.
 */
export async function socialAccessToken(ctx: Ctx, provider: SocialProvider, accountId: number, now = Date.now()): Promise<string> {
  const ended = new ConnectorError(provider.endedMessage, true)
  const stored = storedToken(ctx, accountId)
  if (!stored) throw ended
  if (stored.expiresAt && stored.expiresAt <= now) throw ended
  if (!needsRefresh(provider, stored, now)) return stored.token
  return processLock(ctx)(`${provider.network}-refresh:${accountId}`, async () => {
    const latest = storedToken(ctx, accountId)
    if (!latest) throw ended
    if (!needsRefresh(provider, latest, now)) return latest.token
    try {
      const refreshed = await provider.refresh!(appConfig(ctx, provider), latest.token)
      const row = ctx.db.get<Pick<AccountRow, 'credentials'>>('SELECT credentials FROM accounts WHERE id = ?', accountId)
      const credentials = (row && ctx.secrets.decryptJson<Record<string, string>>(row.credentials)) ?? {}
      ctx.db.run(
        'UPDATE accounts SET credentials = ?, auth_expires_at = ? WHERE id = ?',
        ctx.secrets.encryptJson({ ...credentials, token: refreshed.token, issued_at: String(Date.now()) }), refreshed.expiresAt, accountId,
      )
      return refreshed.token
    } catch (error) {
      // 토큰이 무효라고 하면 끝난 것이다. 그 밖의 실패는 지금 토큰이 아직 살아 있으면 그대로 쓰고 다음에 다시 갱신한다.
      if (provider.isTokenInvalid(error)) throw ended
      if (latest.expiresAt > Date.now()) return latest.token
      throw provider.explain(error)
    }
  })
}

// ───────────── Meta가 보내는 연결 해제·데이터 삭제 알림 ─────────────

/** Meta의 signed_request(서명.내용)를 앱 시크릿으로 확인하고 사용자 ID를 꺼낸다. 틀리면 null */
export function readSignedRequest(ctx: Ctx, provider: SocialProvider, signed: string | undefined | null): string | null {
  const config = appConfig(ctx, provider)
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

/**
 * 알림의 사용자 ID에 해당하는 계정. Instagram·Threads는 계정 ID 그대로, Facebook은 페이지가 아니라 사람의 ID라
 * 연결할 때 저장해 둔 user_id(로그인한 사람)로도 찾는다.
 */
function accountsOfUser(ctx: Ctx, provider: SocialProvider, userId: string): AccountRow[] {
  const rows = ctx.db.all<AccountRow>("SELECT * FROM accounts WHERE network = ? AND mode = 'live'", provider.network)
  return rows.filter((row) => {
    if (row.external_id === userId) return true
    const credentials = ctx.secrets.decryptJson<Record<string, string>>(row.credentials)
    return credentials?.person_id === userId
  })
}

/** 사용자가 그 네트워크에서 올림 연결을 끊었다: 토큰을 지우고 계정을 '오류(다시 연결 필요)'로 둔다. */
export function deauthorizeSocialUser(ctx: Ctx, provider: SocialProvider, userId: string): number {
  const accounts = accountsOfUser(ctx, provider, userId)
  for (const account of accounts) {
    // 토큰만 지우고 person_id는 남긴다. Meta는 연결 해제 뒤에 데이터 삭제 요청을 보내는데, 그때도 이 계정을 찾아야 한다.
    const before = ctx.secrets.decryptJson<Record<string, string>>(account.credentials) ?? {}
    ctx.db.run(
      "UPDATE accounts SET credentials = ?, status = 'error', status_message = ?, auth_expires_at = NULL WHERE id = ?",
      ctx.secrets.encryptJson({ auth: 'oauth', user_id: account.external_id, ...(before.person_id && { person_id: before.person_id }) }),
      `${provider.label}에서 올림 연결을 끊었습니다. 다시 쓰려면 계정 연결 화면에서 다시 연결해 주세요.`, account.id,
    )
    logActivity(ctx, provider.label, '계정 연결 끊김', `${provider.label} @${account.handle} (${provider.label}에서 연결 해제)`, account.brand_id)
  }
  return accounts.length
}

/** 사용자가 데이터 삭제를 요청했다: 그 사용자의 계정과 지표·게시 기록을 지운다. 확인 코드를 돌려준다. */
export function deleteSocialUserData(ctx: Ctx, provider: SocialProvider, userId: string): { url: string; confirmation_code: string } {
  for (const { id } of accountsOfUser(ctx, provider, userId)) removeAccount(ctx, id, `${provider.label} 데이터 삭제 요청`)
  return { url: `${ctx.baseUrl}/privacy`, confirmation_code: randomBytes(8).toString('hex') }
}

/** 계정을 지우기 전에 부른다: 그 계정의 토큰을 네트워크에서도 취소한다(지원하는 네트워크만, 실패는 무시). */
export async function revokeSocialAccount(ctx: Ctx, account: AccountRow): Promise<void> {
  await revokeSocialAccounts(ctx, [account])
}

/**
 * 여러 계정을 한꺼번에 지우기 전에 부른다(브랜드 삭제·탈퇴·관리자의 회원 삭제).
 * Google은 토큰 하나를 취소하면 같은 앱이 그 사람에게 받은 권한을 모두 거두므로, 같은 채널(network·external_id)을
 * 지우지 않고 남는 다른 실제 계정이 있으면 취소하지 않는다. 지울 계정끼리 같은 채널이면 그중 하나(마지막)만 취소한다.
 * 실패는 삼킨다(올림 쪽 토큰은 어차피 지운다).
 */
export async function revokeSocialAccounts(ctx: Ctx, accounts: AccountRow[]): Promise<void> {
  const removing = new Set(accounts.map((account) => account.id))
  const groups = new Map<string, { account: AccountRow; token: string }>()
  for (const account of accounts) {
    if (account.mode !== 'live' || !socialProvider(account.network)?.revoke) continue
    const token = ctx.secrets.decryptJson<Record<string, string>>(account.credentials)?.token
    if (!token) continue
    // 채널 번호를 모르는 계정은 다른 계정과 묶지 않는다.
    groups.set(account.external_id ? `${account.network}:${account.external_id}` : `id:${account.id}`, { account, token })
  }
  for (const { account, token } of groups.values()) {
    const provider = socialProvider(account.network)!
    if (account.external_id) {
      const others = ctx.db.all<{ id: number }>(
        "SELECT id FROM accounts WHERE network = ? AND external_id = ? AND mode = 'live'", account.network, account.external_id,
      )
      if (others.some(({ id }) => !removing.has(id))) continue
    }
    try {
      await provider.revoke!(token)
    } catch {
      // 이미 끝났거나 취소된 토큰이면 실패할 수 있다. 올림 쪽 토큰은 어차피 지운다.
    }
  }
}

/** 화면에 보일 이름(예: 'Threads') */
export const socialLabel = (network: SocialNetwork) => NETWORKS[network].label
