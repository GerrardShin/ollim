// Google 계정으로 올림에 로그인하기(OpenID Connect 승인 코드 흐름 + PKCE).
//
// 설정: 환경 변수 GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET, 또는 설정 화면에서 저장한다(보안 비밀번호는 암호화해 DB에 둔다).
// 리디렉션 URI: {PUBLIC_URL}/api/auth/google/callback  ← Google Cloud의 OAuth 클라이언트에 똑같이 등록해야 한다.
//
// 누가 로그인할 수 있나
// - 올림에 이미 있는 사용자만. Google 계정이 있다고 새 사용자를 저절로 만들지 않는다.
// - 처음에는 Google이 확인해 준 이메일이 올림 사용자 이메일과 같을 때 그 사용자에 Google 계정을 묶는다.
//   한 번 묶은 뒤에는 Google 계정 고유 번호(sub)로만 찾는다.
// - 관리자가 아직 없을 때(첫 설정)만 Google 계정으로 첫 관리자를 만들 수 있다. 첫 설정은 이 PC에서만 열린다(index.ts).
//
// ID 토큰은 Google 토큰 엔드포인트에서 HTTPS로 직접 받으므로 서명 검사 대신 발급자·대상·만료·nonce를 확인한다
// (OpenID Connect Core 3.1.3.7, Google OpenID Connect 문서의 안내와 같다).

import { createHash, randomBytes } from 'node:crypto'
import { AppError, logActivity } from './domain.ts'
import type { Ctx } from './domain.ts'
import type { GoogleStatus, Me } from './types.ts'
import { createPendingSignup, signupActive } from './users.ts'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com'])
const ID_SETTING = 'google_client_id'
const SECRET_SETTING = 'google_client_secret'
const FLOW_TTL = 10 * 60_000
const MAX_FLOWS = 500

export const GOOGLE_CALLBACK = '/api/auth/google/callback'
export const GOOGLE_STATE_COOKIE = 'ollim_google'
export const GOOGLE_COOKIE_PATH = '/api/auth/google'

/** login: 로그인 화면, setup: 첫 관리자 만들기, link: 로그인한 사용자에 Google 계정 묶기 */
export type GooglePurpose = 'login' | 'setup' | 'link'
export const GOOGLE_PURPOSES: readonly GooglePurpose[] = ['login', 'setup', 'link']

/** 화면이 ?google_error=코드 로 받아 사람이 읽을 문장으로 바꾼다(src/google.tsx). */
export type GoogleErrorCode =
  | 'not_configured' | 'expired' | 'cancelled' | 'google' | 'network' | 'token' | 'unverified'
  | 'no_user' | 'mismatch' | 'taken' | 'setup_done' | 'session' | 'disabled'

export class GoogleFlowError extends Error {
  readonly code: GoogleErrorCode
  readonly purpose: GooglePurpose
  constructor(code: GoogleErrorCode, purpose: GooglePurpose) {
    super(`Google 로그인 실패: ${code}`)
    this.code = code
    this.purpose = purpose
  }
}

interface Flow {
  purpose: GooglePurpose
  verifier: string
  nonce: string
  userId: number | null
  expires: number
}

// 진행 중인 로그인. 웹 서버 한 프로세스 안에서만 쓰므로 메모리에 둔다(서버를 다시 켜면 다시 시도하면 된다).
const flows = new Map<string, Flow>()

interface ClientConfig {
  clientId: string
  clientSecret: string
  source: 'env' | 'settings'
}

const envConfigured = () => !!(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim())

function clientConfig(ctx: Ctx): ClientConfig | null {
  if (envConfigured()) {
    return { clientId: process.env.GOOGLE_CLIENT_ID!.trim(), clientSecret: process.env.GOOGLE_CLIENT_SECRET!.trim(), source: 'env' }
  }
  const clientId = ctx.db.setting(ID_SETTING)
  const stored = ctx.db.setting(SECRET_SETTING)
  const clientSecret = stored ? ctx.secrets.decryptJson<string>(stored) : null
  return clientId && clientSecret ? { clientId, clientSecret, source: 'settings' } : null
}

export const googleRedirectUri = (ctx: Ctx) => `${ctx.baseUrl}${GOOGLE_CALLBACK}`

export function googleStatus(ctx: Ctx): GoogleStatus {
  const found = clientConfig(ctx)
  return { enabled: !!found, source: found?.source ?? null, client_id: found?.clientId ?? null, redirect_uri: googleRedirectUri(ctx) }
}

// ───────────── 설정 저장·삭제 ─────────────

const CLIENT_ID = /^[\w.-]+\.apps\.googleusercontent\.com$/
const CLIENT_SECRET = /^[\w.~+/=-]{8,200}$/

export function saveGoogleConfig(ctx: Ctx, input: { client_id: string; client_secret: string }, actor: string): GoogleStatus {
  if (envConfigured()) throw new AppError(409, '환경 변수(GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET)로 설정돼 있어 화면에서는 바꿀 수 없습니다.')
  const clientId = input.client_id.trim()
  const clientSecret = input.client_secret.trim()
  if (!CLIENT_ID.test(clientId)) throw new AppError(400, '클라이언트 ID를 확인해 주세요. .apps.googleusercontent.com 으로 끝나는 값입니다.')
  if (!CLIENT_SECRET.test(clientSecret)) throw new AppError(400, '클라이언트 보안 비밀번호를 확인해 주세요. 앞뒤 공백 없이 그대로 붙여 넣어 주세요.')
  ctx.db.tx(() => {
    ctx.db.setSetting(ID_SETTING, clientId)
    ctx.db.setSetting(SECRET_SETTING, ctx.secrets.encryptJson(clientSecret))
  })
  logActivity(ctx, actor, 'Google 로그인 설정 저장', clientId)
  return googleStatus(ctx)
}

export function removeGoogleConfig(ctx: Ctx, actor: string): GoogleStatus {
  if (envConfigured()) throw new AppError(409, '환경 변수로 설정돼 있습니다. 끄려면 GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET 환경 변수를 지워 주세요.')
  if (ctx.db.get("SELECT 1 FROM users WHERE pw_hash = '' LIMIT 1")) {
    throw new AppError(409, '비밀번호 없이 Google로만 로그인하는 사용자가 있어 지울 수 없습니다. 내 계정에서 비밀번호를 먼저 만들어 주세요.')
  }
  ctx.db.tx(() => {
    ctx.db.setSetting(ID_SETTING, null)
    ctx.db.setSetting(SECRET_SETTING, null)
  })
  logActivity(ctx, actor, 'Google 로그인 설정 삭제')
  return googleStatus(ctx)
}

export function unlinkGoogle(ctx: Ctx, me: Me) {
  const row = ctx.db.get<{ pw_hash: string }>('SELECT pw_hash FROM users WHERE id = ?', me.id)
  if (!row?.pw_hash) throw new AppError(409, '비밀번호가 없는 계정은 Google 연결을 끊으면 로그인할 수 없습니다. 비밀번호를 먼저 만들어 주세요.')
  ctx.db.run('UPDATE users SET google_sub = NULL, google_email = NULL WHERE id = ?', me.id)
  logActivity(ctx, me.name, 'Google 계정 연결 끊기')
}

// ───────────── 로그인 흐름 ─────────────

function sweep() {
  const now = Date.now()
  for (const [state, flow] of flows) if (flow.expires < now) flows.delete(state)
  // 로그인 없이 시작할 수 있는 요청이라 개수를 묶어 둔다. 가장 오래된 것부터 버린다.
  while (flows.size >= MAX_FLOWS) flows.delete(flows.keys().next().value!)
}

/** Google 로그인 화면 주소와, 브라우저 쿠키에 넣을 state를 만든다. */
export function startGoogle(ctx: Ctx, purpose: GooglePurpose, userId: number | null): { url: string; state: string } {
  const found = clientConfig(ctx)
  if (!found) throw new GoogleFlowError('not_configured', purpose)
  sweep()
  const state = randomBytes(24).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const nonce = randomBytes(16).toString('base64url')
  flows.set(state, { purpose, verifier, nonce, userId, expires: Date.now() + FLOW_TTL })
  const params = new URLSearchParams({
    client_id: found.clientId,
    redirect_uri: googleRedirectUri(ctx),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  })
  return { url: `${AUTH_URL}?${params}`, state }
}

interface IdClaims {
  iss?: unknown
  aud?: unknown
  exp?: unknown
  nonce?: unknown
  sub?: unknown
  email?: unknown
  email_verified?: unknown
  name?: unknown
}

function decodeIdToken(token: string): IdClaims | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as unknown
    return claims && typeof claims === 'object' ? (claims as IdClaims) : null
  } catch {
    return null
  }
}

async function exchangeCode(ctx: Ctx, found: ClientConfig, code: string, flow: Flow) {
  let response: Response
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        code,
        client_id: found.clientId,
        client_secret: found.clientSecret,
        redirect_uri: googleRedirectUri(ctx),
        grant_type: 'authorization_code',
        code_verifier: flow.verifier,
      }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new GoogleFlowError('network', flow.purpose)
  }
  const data = (await response.json().catch(() => null)) as { id_token?: unknown } | null
  if (!response.ok || typeof data?.id_token !== 'string') throw new GoogleFlowError('token', flow.purpose)
  const claims = decodeIdToken(data.id_token)
  if (!claims) throw new GoogleFlowError('token', flow.purpose)
  const audience: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  const expiresAt = typeof claims.exp === 'number' ? claims.exp * 1000 : 0
  if (
    !ISSUERS.has(String(claims.iss)) ||
    !audience.includes(found.clientId) ||
    expiresAt < Date.now() - 60_000 ||
    claims.nonce !== flow.nonce ||
    typeof claims.sub !== 'string' || !claims.sub
  ) {
    throw new GoogleFlowError('token', flow.purpose)
  }
  const verified = claims.email_verified === true || claims.email_verified === 'true'
  if (!verified || typeof claims.email !== 'string' || !claims.email.includes('@')) throw new GoogleFlowError('unverified', flow.purpose)
  return { sub: claims.sub, email: claims.email, name: typeof claims.name === 'string' ? claims.name.trim() : '' }
}

/** Google 로그인을 마친 결과. signup이면 처음 보는 계정이라 동의 화면에서 가입을 마쳐야 한다(token은 가입 대기 쿠키로 준다). */
export type GoogleResult = { purpose: GooglePurpose; userId: number } | { purpose: 'signup'; token: string }

/**
 * Google이 돌려보낸 요청을 마무리한다. 성공하면 로그인시킬(또는 연결을 마친) 사용자 번호를 돌려준다.
 * 처음 보는 Google 계정이면, 가입을 받는 중일 때만 가입 대기를 만든다(아직 사용자를 만들지 않는다).
 * 실패하면 GoogleFlowError(화면에 보여 줄 코드와, 어느 화면으로 돌아갈지 정하는 목적)를 던진다.
 */
export async function finishGoogle(
  ctx: Ctx,
  query: { state?: string; code?: string; error?: string },
  cookieState: string | undefined,
): Promise<GoogleResult> {
  const state = query.state ?? ''
  const flow = state ? flows.get(state) : undefined
  if (state) flows.delete(state)
  // 이 브라우저에서 시작한 요청인지(쿠키의 state와 같은지)까지 확인해 남이 만든 로그인 응답을 끼워 넣지 못하게 한다.
  if (!flow || flow.expires < Date.now() || !cookieState || cookieState !== state) throw new GoogleFlowError('expired', flow?.purpose ?? 'login')
  if (query.error) throw new GoogleFlowError(query.error === 'access_denied' ? 'cancelled' : 'google', flow.purpose)
  if (!query.code) throw new GoogleFlowError('google', flow.purpose)
  const found = clientConfig(ctx)
  if (!found) throw new GoogleFlowError('not_configured', flow.purpose)
  const google = await exchangeCode(ctx, found, query.code, flow)

  if (flow.purpose === 'setup') {
    const userId = ctx.db.tx(() => {
      if (ctx.db.get('SELECT 1 FROM users LIMIT 1')) throw new GoogleFlowError('setup_done', 'setup')
      const name = (google.name || google.email.split('@')[0]).slice(0, 40)
      // 비밀번호 없이 만든다(pw_hash가 빈 값이면 비밀번호 로그인은 늘 실패한다). 나중에 내 계정에서 만들 수 있다.
      const id = ctx.db.run(
        "INSERT INTO users (email, name, pw_hash, created_at, google_sub, google_email, role) VALUES (?, ?, ?, ?, ?, ?, 'admin')",
        google.email.toLowerCase(), name, '', Date.now(), google.sub, google.email,
      ).lastId
      // 관리자를 만들기 전에 있던(주인이 없는) 브랜드는 첫 관리자의 것으로 한다.
      ctx.db.run('UPDATE brands SET owner_id = ? WHERE owner_id IS NULL', id)
      return id
    })
    logActivity(ctx, google.name || google.email, '관리자 계정 만들기(Google)', google.email)
    return { purpose: 'setup', userId }
  }

  if (flow.purpose === 'link') {
    const me = flow.userId ? ctx.db.get<{ id: number; name: string }>('SELECT id, name FROM users WHERE id = ?', flow.userId) : undefined
    if (!me) throw new GoogleFlowError('session', 'link')
    if (ctx.db.get('SELECT 1 FROM users WHERE google_sub = ? AND id != ?', google.sub, me.id)) throw new GoogleFlowError('taken', 'link')
    ctx.db.run('UPDATE users SET google_sub = ?, google_email = ? WHERE id = ?', google.sub, google.email, me.id)
    logActivity(ctx, me.name, 'Google 계정 연결', google.email)
    return { purpose: 'link', userId: me.id }
  }

  const linked = ctx.db.get<{ id: number; disabled_at: number | null }>('SELECT id, disabled_at FROM users WHERE google_sub = ?', google.sub)
  if (linked) {
    if (linked.disabled_at) throw new GoogleFlowError('disabled', 'login')
    ctx.db.run('UPDATE users SET google_email = ? WHERE id = ?', google.email, linked.id)
    return { purpose: 'login', userId: linked.id }
  }
  const byEmail = ctx.db.get<{ id: number; name: string; google_sub: string | null; disabled_at: number | null }>(
    'SELECT id, name, google_sub, disabled_at FROM users WHERE email = ?', google.email,
  )
  if (!byEmail) {
    // 처음 보는 Google 계정: 가입을 받는 중이면 동의 화면으로 보낸다(Google이 확인한 이메일만 여기까지 온다).
    if (signupActive(ctx, true)) return { purpose: 'signup', token: createPendingSignup(ctx, { sub: google.sub, email: google.email, name: google.name || google.email.split('@')[0] }) }
    throw new GoogleFlowError('no_user', 'login')
  }
  if (byEmail.disabled_at) throw new GoogleFlowError('disabled', 'login')
  if (byEmail.google_sub) throw new GoogleFlowError('mismatch', 'login')
  ctx.db.run('UPDATE users SET google_sub = ?, google_email = ? WHERE id = ?', google.sub, google.email, byEmail.id)
  logActivity(ctx, byEmail.name, 'Google 계정 연결(첫 로그인)', google.email)
  return { purpose: 'login', userId: byEmail.id }
}
