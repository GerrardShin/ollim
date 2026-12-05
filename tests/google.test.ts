// Google 로그인 흐름 검사. 진짜 Google 대신 토큰 엔드포인트만 흉내 내고(fetch 바꿔치기),
// 쿠키를 들고 다니는 작은 '브라우저'로 시작 → Google → 돌아오기를 따라간다.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openContext } from '../server/context.ts'
import type { Ctx } from '../server/domain.ts'
import type { AppState, GoogleStatus } from '../server/types.ts'

const BASE = 'http://test.local'
const CLIENT_ID = '123456789012-ollimtest.apps.googleusercontent.com'
const CLIENT_SECRET = 'GOCSPX-test-only-secret'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'

let ctx: Ctx
let app: ReturnType<typeof createApp>
let dir: string
const realFetch = globalThis.fetch

/** 다음 토큰 요청에 돌려줄 ID 토큰 내용. null이면 Google이 거절한 것처럼 400을 준다. */
let nextClaims: Record<string, unknown> | null = null
let lastTokenRequest: URLSearchParams | null = null

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const fakeIdToken = (claims: Record<string, unknown>) => `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.c2lnbmF0dXJl`

before(async () => {
  delete process.env.GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_SECRET
  dir = mkdtempSync(join(tmpdir(), 'ollim-google-'))
  process.env.DATA_DIR = dir
  ctx = await openContext({ demo: false, baseUrl: BASE })
  app = createApp(ctx, { secureCookie: false })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url !== TOKEN_URL) return realFetch(input, init)
    lastTokenRequest = new URLSearchParams(String(init?.body ?? ''))
    if (!nextClaims) return Response.json({ error: 'invalid_grant' }, { status: 400 })
    return Response.json({ id_token: fakeIdToken(nextClaims), access_token: 'test', token_type: 'Bearer', expires_in: 3599 })
  }) as typeof fetch
})

after(() => {
  globalThis.fetch = realFetch
  ctx.db.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // 윈도에서는 파일 잠금이 늦게 풀릴 수 있다. 임시 폴더라 남아도 괜찮다.
  }
})

/** 쿠키를 기억하는 작은 브라우저 */
class Browser {
  readonly cookies = new Map<string, string>()

  async go(method: string, path: string, body?: unknown, origin = BASE) {
    const headers: Record<string, string> = {}
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    if (method !== 'GET') headers['x-requested-with'] = 'ollim'
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await app.fetch(new Request(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }))
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';')
      const at = pair.indexOf('=')
      const name = pair.slice(0, at).trim()
      const value = pair.slice(at + 1)
      if (!value || attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute))) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    return response
  }

  async json<T>(method: string, path: string, body?: unknown) {
    const response = await this.go(method, path, body)
    return { status: response.status, data: (await response.json()) as T }
  }
}

const claimsFor = (nonce: string, extra: Record<string, unknown> = {}) => ({
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  exp: Math.floor(Date.now() / 1000) + 3600,
  iat: Math.floor(Date.now() / 1000),
  nonce,
  sub: 'google-sub-owner',
  email: 'Owner@Example.com',
  email_verified: true,
  name: '주인장',
  ...extra,
})

/**
 * 시작 → (가짜) Google → 돌아오기를 따라간다. makeClaims가 null을 주면 Google이 코드를 거절한 것으로 본다.
 * callbackFrom을 주면 돌아오는 요청을 그 브라우저가 보낸다(다른 브라우저에 끼워 넣기 검사).
 */
async function googleFlow(
  browser: Browser,
  purpose: 'login' | 'setup' | 'link',
  makeClaims: (nonce: string) => Record<string, unknown> | null,
  options: { callbackFrom?: Browser; error?: string } = {},
) {
  const start = await browser.go('GET', `/api/auth/google/start?purpose=${purpose}`)
  assert.equal(start.status, 302)
  const location = new URL(start.headers.get('location')!, BASE)
  if (location.origin !== 'https://accounts.google.com') return { location, back: null as string | null }
  nextClaims = makeClaims(location.searchParams.get('nonce')!)
  const state = location.searchParams.get('state')!
  const query = options.error ? `error=${options.error}` : 'code=test-code'
  const response = await (options.callbackFrom ?? browser).go('GET', `/api/auth/google/callback?state=${encodeURIComponent(state)}&${query}`)
  assert.equal(response.status, 302)
  return { location, back: response.headers.get('location') }
}

test('설정 전: 로그인 화면에 Google 버튼이 없고, 시작하면 not_configured로 돌아온다', async () => {
  const browser = new Browser()
  const state = (await browser.json<AppState>('GET', '/api/state')).data
  assert.equal(state.setupNeeded, true)
  assert.deepEqual(state.google, { enabled: false, redirect_uri: `${BASE}/api/auth/google/callback` })
  const { location } = await googleFlow(browser, 'setup', () => null)
  assert.equal(location.pathname + location.search, '/?google_error=not_configured')
})

test('첫 설정: Google 설정을 저장하고 Google 계정으로 비밀번호 없는 관리자를 만든다', async () => {
  const browser = new Browser()
  assert.equal((await browser.json('PUT', '/api/setup/google', { client_id: 'not-a-client-id', client_secret: CLIENT_SECRET })).status, 400)
  const saved = await browser.json<GoogleStatus>('PUT', '/api/setup/google', { client_id: CLIENT_ID, client_secret: CLIENT_SECRET })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.data, { enabled: true, source: 'settings', client_id: CLIENT_ID, redirect_uri: `${BASE}/api/auth/google/callback` })
  // 보안 비밀번호는 암호문으로만 남는다.
  const stored = ctx.db.setting('google_client_secret')!
  assert.ok(stored.startsWith('v1:') && !stored.includes(CLIENT_SECRET))

  const { location, back } = await googleFlow(browser, 'setup', (nonce) => claimsFor(nonce))
  assert.equal(location.searchParams.get('client_id'), CLIENT_ID)
  assert.equal(location.searchParams.get('redirect_uri'), `${BASE}/api/auth/google/callback`)
  assert.equal(location.searchParams.get('response_type'), 'code')
  assert.equal(location.searchParams.get('scope'), 'openid email profile')
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(location.searchParams.get('code_challenge')!.length, 43)
  assert.equal(back, '/')
  // 토큰 교환에 PKCE 검증값과 보안 비밀번호를 함께 보낸다.
  assert.equal(lastTokenRequest!.get('grant_type'), 'authorization_code')
  assert.equal(lastTokenRequest!.get('client_secret'), CLIENT_SECRET)
  assert.ok((lastTokenRequest!.get('code_verifier') ?? '').length >= 43)

  const state = (await browser.json<AppState>('GET', '/api/state')).data
  assert.equal(state.setupNeeded, false)
  assert.equal(state.user?.email, 'owner@example.com')
  assert.equal(state.user?.has_password, false)
  assert.equal(state.user?.google_email, 'Owner@Example.com')
  // 관리자가 생긴 뒤에는 로그인 없이 설정을 바꿀 수 없다.
  assert.equal((await new Browser().json('PUT', '/api/setup/google', { client_id: CLIENT_ID, client_secret: CLIENT_SECRET })).status, 409)
})

test('Google로 로그인: 묶인 계정은 들어오고, 비밀번호가 없는 계정은 비밀번호 로그인이 안 된다', async () => {
  const browser = new Browser()
  const { back } = await googleFlow(browser, 'login', (nonce) => claimsFor(nonce))
  assert.equal(back, '/')
  assert.equal((await browser.json<AppState>('GET', '/api/state')).data.user?.email, 'owner@example.com')
  assert.equal((await new Browser().json('POST', '/api/login', { email: 'owner@example.com', password: '' })).status, 401)
})

test('다른 브라우저에 끼워 넣은 응답, nonce·대상·이메일 확인이 틀린 토큰, 취소는 모두 막는다', async () => {
  const cases: [string, Parameters<typeof googleFlow>[2], Parameters<typeof googleFlow>[3]?][] = [
    ['expired', (nonce) => claimsFor(nonce), { callbackFrom: new Browser() }],
    ['token', () => claimsFor('wrong-nonce')],
    ['token', (nonce) => claimsFor(nonce, { aud: 'someone-else.apps.googleusercontent.com' })],
    ['token', (nonce) => claimsFor(nonce, { iss: 'https://evil.example' })],
    ['token', (nonce) => claimsFor(nonce, { exp: Math.floor(Date.now() / 1000) - 600 })],
    ['token', () => null],
    ['unverified', (nonce) => claimsFor(nonce, { email_verified: false })],
    ['cancelled', (nonce) => claimsFor(nonce), { error: 'access_denied' }],
  ]
  for (const [code, makeClaims, options] of cases) {
    const browser = new Browser()
    const { back } = await googleFlow(browser, 'login', makeClaims, options)
    assert.equal(back, `/?google_error=${code}`, code)
    assert.equal(browser.cookies.has('ollim_session'), false, code)
  }
})

test('모르는 Google 계정은 로그인할 수 없고 사용자를 새로 만들지 않는다', async () => {
  const before = ctx.db.value<number>('SELECT COUNT(*) FROM users')
  const { back } = await googleFlow(new Browser(), 'login', (nonce) => claimsFor(nonce, { sub: 'stranger', email: 'stranger@example.com' }))
  assert.equal(back, '/?google_error=no_user')
  assert.equal(ctx.db.value<number>('SELECT COUNT(*) FROM users'), before)
  // 같은 이메일이어도 이미 다른 Google 계정과 묶인 사용자면 막는다.
  const mismatch = await googleFlow(new Browser(), 'login', (nonce) => claimsFor(nonce, { sub: 'impostor' }))
  assert.equal(mismatch.back, '/?google_error=mismatch')
})

test('비밀번호 없는 계정: 연결 끊기·설정 지우기는 막고, 비밀번호를 만든 뒤에는 된다', async () => {
  const owner = new Browser()
  await googleFlow(owner, 'login', (nonce) => claimsFor(nonce))
  assert.equal((await owner.json('DELETE', '/api/me/google')).status, 409)
  assert.equal((await owner.json('DELETE', '/api/google')).status, 409)

  assert.equal((await owner.json('POST', '/api/me/password', { current: '', next: 'new-password-1' })).status, 200)
  assert.equal((await owner.json<AppState>('GET', '/api/state')).data.user?.has_password, true)
  assert.equal((await new Browser().json('POST', '/api/login', { email: 'owner@example.com', password: 'new-password-1' })).status, 200)

  assert.equal((await owner.json('DELETE', '/api/me/google')).status, 200)
  assert.equal((await owner.json<AppState>('GET', '/api/state')).data.user?.google_email, null)
  // 연결을 끊은 뒤에도 Google이 확인한 이메일이 같으면 첫 로그인 때 다시 묶는다.
  const relogin = await googleFlow(new Browser(), 'login', (nonce) => claimsFor(nonce, { sub: 'google-sub-owner-2' }))
  assert.equal(relogin.back, '/')
})

test('로그인한 사용자는 다른 Google 계정을 연결할 수 있고, 남의 계정에 묶인 Google 계정은 막는다', async () => {
  const owner = new Browser()
  assert.equal((await owner.json('POST', '/api/login', { email: 'owner@example.com', password: 'new-password-1' })).status, 200)
  const linked = await googleFlow(owner, 'link', (nonce) => claimsFor(nonce, { sub: 'google-sub-work', email: 'work@example.com' }))
  assert.equal(linked.back, '/settings?tab=account&google=linked')
  assert.equal((await owner.json<AppState>('GET', '/api/state')).data.user?.google_email, 'work@example.com')

  ctx.db.run("INSERT INTO users (email, name, pw_hash, created_at, google_sub, google_email) VALUES ('second@example.com', '둘째', 'x', 0, 'google-sub-second', 'second@example.com')")
  const taken = await googleFlow(owner, 'link', (nonce) => claimsFor(nonce, { sub: 'google-sub-second', email: 'second@example.com' }))
  assert.equal(taken.back, '/settings?tab=account&google_error=taken')
  // 로그인하지 않은 채 연결을 시작하면 로그인 화면으로 돌려보낸다.
  const anonymous = await googleFlow(new Browser(), 'link', () => null)
  assert.equal(anonymous.location.pathname + anonymous.location.search, '/?google_error=session')
})

test('설정 API는 로그인이 필요하고, 비밀번호 있는 사용자만 남으면 설정을 지울 수 있다', async () => {
  assert.equal((await new Browser().json('GET', '/api/google')).status, 401)
  assert.equal((await new Browser().json('PUT', '/api/google', { client_id: CLIENT_ID, client_secret: CLIENT_SECRET })).status, 401)
  const owner = new Browser()
  await owner.json('POST', '/api/login', { email: 'owner@example.com', password: 'new-password-1' })
  const removed = await owner.json<GoogleStatus>('DELETE', '/api/google')
  assert.equal(removed.status, 200)
  assert.equal(removed.data.enabled, false)
  assert.equal((await owner.json<AppState>('GET', '/api/state')).data.google.enabled, false)
  assert.equal((await owner.json<GoogleStatus>('PUT', '/api/google', { client_id: CLIENT_ID, client_secret: CLIENT_SECRET })).data.enabled, true)
})

test('PUBLIC_URL과 다른 주소로 시작하면 쿠키가 같은 곳에 붙도록 그 주소로 한 번 옮긴다', async () => {
  const response = await new Browser().go('GET', '/api/auth/google/start?purpose=login', undefined, 'http://127.0.0.1:4400')
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), `${BASE}/api/auth/google/start?purpose=login&moved=1`)
})
