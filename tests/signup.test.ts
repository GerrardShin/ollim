// Google로 처음 온 사람의 가입 검사. 진짜 Google 대신 토큰 엔드포인트만 흉내 낸다(google.test.ts와 같은 방식).
// - 관리자가 가입 받기를 켜고 운영자 정보를 넣어야 받는다.
// - Google 로그인을 마치면 바로 만들지 않고 동의 화면(이용약관·개인정보처리방침·만 14세 이상)을 거친다.
// - 가입한 사람은 일반 사용자(member)이고 동의한 이용약관·개인정보처리방침 판과 때가 남는다.
// - 이용약관이 생기기 전에 가입한 사람은 다음에 들어올 때 약관 동의만 따로 받는다.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openContext } from '../server/context.ts'
import type { Ctx } from '../server/domain.ts'
import { PRIVACY_VERSION } from '../server/privacy.ts'
import { TERMS_VERSION } from '../server/terms.ts'
import type { AppState, SignupSettings } from '../server/types.ts'

const BASE = 'http://test.local'
const CLIENT_ID = '123456789012-signuptest.apps.googleusercontent.com'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'

let ctx: Ctx
let app: ReturnType<typeof createApp>
let dir: string
const realFetch = globalThis.fetch
let nextClaims: Record<string, unknown> | null = null

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const fakeIdToken = (claims: Record<string, unknown>) => `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.c2lnbmF0dXJl`

class Browser {
  readonly cookies = new Map<string, string>()

  async go(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {}
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    if (method !== 'GET') headers['x-requested-with'] = 'ollim'
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await app.fetch(new Request(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }))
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

  async json<T = any>(method: string, path: string, body?: unknown) {
    const response = await this.go(method, path, body)
    const text = await response.text()
    let data: T
    try {
      data = JSON.parse(text)
    } catch {
      data = text as T
    }
    return { status: response.status, data }
  }
}

const claimsFor = (nonce: string, who: { sub: string; email: string; name: string }) => ({
  iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000),
  nonce, sub: who.sub, email: who.email, email_verified: true, name: who.name,
})

/** 시작 → (가짜) Google → 돌아오기. 돌아온 주소(Location)를 준다. */
async function googleLogin(browser: Browser, who: { sub: string; email: string; name: string }): Promise<string> {
  const start = await browser.go('GET', '/api/auth/google/start?purpose=login')
  assert.equal(start.status, 302)
  const location = new URL(start.headers.get('location')!, BASE)
  assert.equal(location.origin, 'https://accounts.google.com')
  nextClaims = claimsFor(location.searchParams.get('nonce')!, who)
  const back = await browser.go('GET', `/api/auth/google/callback?state=${encodeURIComponent(location.searchParams.get('state')!)}&code=test-code`)
  assert.equal(back.status, 302)
  return back.headers.get('location')!
}

let admin: Browser
const NEWBIE = { sub: 'google-sub-newbie', email: 'newbie@example.com', name: '새 손님' }

before(async () => {
  for (const name of ['SMTP_HOST', 'ANTHROPIC_API_KEY', 'XAI_API_KEY']) delete process.env[name]
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID
  process.env.GOOGLE_CLIENT_SECRET = 'GOCSPX-signup-test-only'
  dir = mkdtempSync(join(tmpdir(), 'ollim-signup-'))
  process.env.DATA_DIR = dir
  process.env.OLLIM_KEY_STORE ??= 'file'
  ctx = await openContext({ demo: false, baseUrl: BASE })
  app = createApp(ctx, { secureCookie: false })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url !== TOKEN_URL) return realFetch(input, init)
    if (!nextClaims) return Response.json({ error: 'invalid_grant' }, { status: 400 })
    return Response.json({ id_token: fakeIdToken(nextClaims), access_token: 'test', token_type: 'Bearer', expires_in: 3599 })
  }) as typeof fetch
  admin = new Browser()
  assert.equal((await admin.json('POST', '/api/setup', { name: '운영자', email: 'admin@example.com', password: 'admin-password-1' })).status, 200)
})

after(() => {
  globalThis.fetch = realFetch
  delete process.env.GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_SECRET
  ctx.db.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // 윈도에서는 파일 잠금이 늦게 풀릴 수 있다. 임시 폴더라 남아도 괜찮다.
  }
})

test('가입을 받지 않을 때: 처음 보는 Google 계정은 no_user로 돌아가고 사용자가 생기지 않는다', async () => {
  const state = (await new Browser().json<AppState>('GET', '/api/state')).data
  assert.equal(state.signup.open, false)
  assert.equal(await googleLogin(new Browser(), NEWBIE), '/?google_error=no_user')
  assert.equal(ctx.db.get('SELECT 1 FROM users WHERE email = ?', NEWBIE.email), undefined)
})

test('가입 설정: 운영자 정보 없이는 켤 수 없고, 넣으면 개인정보처리방침에 적힌다', async () => {
  const missing = await admin.json<{ error: string }>('PUT', '/api/admin/signup', { open: true, operator_name: '', operator_email: '', brand_limit: 3, storage_mb: 500 })
  assert.equal(missing.status, 400)
  const saved = await admin.json<SignupSettings>('PUT', '/api/admin/signup', {
    open: true, operator_name: '올림 <운영팀>', operator_email: 'help@example.com', brand_limit: 3, storage_mb: 500,
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.active, true)
  assert.deepEqual(saved.data.missing, [])
  assert.equal(saved.data.privacy_version, PRIVACY_VERSION)
  assert.equal((await new Browser().json<AppState>('GET', '/api/state')).data.signup.open, true)

  const page = await new Browser().go('GET', '/privacy')
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /개인정보처리방침/)
  assert.ok(html.includes('올림 &lt;운영팀&gt;'), '운영자 이름은 HTML로 해석되지 않게 바꿔 넣는다')
  assert.ok(html.includes('help@example.com'))
  assert.ok(html.includes(PRIVACY_VERSION))
})

test('처음 보는 Google 계정은 동의 화면을 거쳐 일반 사용자로 가입한다', async () => {
  const browser = new Browser()
  assert.equal(await googleLogin(browser, NEWBIE), '/?signup=1')
  // 아직 사용자를 만들지 않았다. 가입 대기만 있다.
  assert.equal(ctx.db.get('SELECT 1 FROM users WHERE email = ?', NEWBIE.email), undefined)
  const state = (await browser.json<AppState>('GET', '/api/state')).data
  assert.equal(state.user, null)
  assert.deepEqual(state.pending_signup, { email: NEWBIE.email, name: NEWBIE.name })
  // 가입 대기 쿠키가 없는 다른 브라우저에는 보이지 않는다.
  assert.equal((await new Browser().json<AppState>('GET', '/api/state')).data.pending_signup, null)

  // 세 동의가 모두 있어야 한다.
  assert.equal((await browser.json('POST', '/api/signup', { name: '새 손님', agree_terms: false, agree_privacy: true, agree_age: true })).status, 400)
  assert.equal((await browser.json('POST', '/api/signup', { name: '새 손님', agree_privacy: true, agree_age: true })).status, 400, '이용약관 동의를 빼면 받지 않는다')
  assert.equal((await browser.json('POST', '/api/signup', { name: '새 손님', agree_terms: true, agree_privacy: false, agree_age: true })).status, 400)
  assert.equal((await browser.json('POST', '/api/signup', { name: '새 손님', agree_terms: true, agree_privacy: true, agree_age: false })).status, 400)
  assert.equal((await browser.json('POST', '/api/signup', { name: ' ', agree_terms: true, agree_privacy: true, agree_age: true })).status, 400)
  assert.equal((await new Browser().json('POST', '/api/signup', { name: '남', agree_terms: true, agree_privacy: true, agree_age: true })).status, 410, '쿠키 없이는 가입할 수 없다')

  const done = await browser.json('POST', '/api/signup', { name: '새 손님', agree_terms: true, agree_privacy: true, agree_age: true })
  assert.equal(done.status, 200)
  const me = (await browser.json<AppState>('GET', '/api/state')).data
  assert.equal(me.user?.email, NEWBIE.email)
  assert.equal(me.user?.role, 'member')
  assert.equal(me.user?.has_password, false)
  assert.equal(me.pending_signup, null)
  assert.equal(me.user?.needs_terms, false)
  const row = ctx.db.get<{ role: string; privacy_version: string; privacy_agreed_at: number; terms_version: string; terms_agreed_at: number; google_sub: string }>(
    'SELECT role, privacy_version, privacy_agreed_at, terms_version, terms_agreed_at, google_sub FROM users WHERE email = ?', NEWBIE.email,
  )!
  assert.equal(row.role, 'member')
  assert.equal(row.privacy_version, PRIVACY_VERSION)
  assert.ok(Date.now() - row.privacy_agreed_at < 60_000)
  assert.equal(row.terms_version, TERMS_VERSION)
  assert.ok(Date.now() - row.terms_agreed_at < 60_000)
  assert.equal(row.google_sub, NEWBIE.sub)
  assert.equal(ctx.db.value('SELECT COUNT(*) FROM pending_signups'), 0)
  // 새 사용자는 브랜드가 없다(첫 브랜드 만들기 화면으로 간다). 관리자 브랜드도 보이지 않는다.
  assert.deepEqual((await browser.json('GET', '/api/brands')).data, [])

  // 다음부터는 같은 Google 계정으로 바로 로그인한다.
  assert.equal(await googleLogin(new Browser(), NEWBIE), '/')
})

test('가입 대기는 30분이 지나거나 취소하면 끝나고, 가입을 닫으면 마칠 수 없다', async () => {
  const later = { sub: 'google-sub-later', email: 'later@example.com', name: '나중' }
  const browser = new Browser()
  assert.equal(await googleLogin(browser, later), '/?signup=1')
  assert.equal((await browser.json('POST', '/api/signup/cancel')).status, 200)
  assert.equal((await browser.json<AppState>('GET', '/api/state')).data.pending_signup, null)

  assert.equal(await googleLogin(browser, later), '/?signup=1')
  ctx.db.run('UPDATE pending_signups SET expires_at = ?', Date.now() - 1)
  assert.equal((await browser.json('POST', '/api/signup', { name: '나중', agree_terms: true, agree_privacy: true, agree_age: true })).status, 410)

  assert.equal(await googleLogin(browser, later), '/?signup=1')
  await admin.json('PUT', '/api/admin/signup', { open: false, operator_name: '올림 <운영팀>', operator_email: 'help@example.com', brand_limit: 3, storage_mb: 500 })
  assert.equal((await browser.json('POST', '/api/signup', { name: '나중', agree_terms: true, agree_privacy: true, agree_age: true })).status, 403)
  assert.equal(ctx.db.get('SELECT 1 FROM users WHERE email = ?', later.email), undefined)
})

test('이용약관이 생기기 전에 가입한 사용자에게는 약관 동의를 따로 받고, 관리자에게는 묻지 않는다', async () => {
  const id = ctx.db.value<number>('SELECT id FROM users WHERE email = ?', NEWBIE.email)!
  ctx.db.run('UPDATE users SET terms_version = NULL, terms_agreed_at = NULL WHERE id = ?', id)
  const browser = new Browser()
  assert.equal(await googleLogin(browser, NEWBIE), '/')
  assert.equal((await browser.json<AppState>('GET', '/api/state')).data.user?.needs_terms, true)
  assert.equal((await admin.json<AppState>('GET', '/api/state')).data.user?.needs_terms, false)

  assert.equal((await new Browser().json('POST', '/api/me/terms')).status, 401)
  assert.equal((await browser.json('POST', '/api/me/terms')).status, 200)
  assert.equal((await browser.json<AppState>('GET', '/api/state')).data.user?.needs_terms, false)
  const row = ctx.db.get<{ terms_version: string; terms_agreed_at: number }>('SELECT terms_version, terms_agreed_at FROM users WHERE id = ?', id)!
  assert.equal(row.terms_version, TERMS_VERSION)
  assert.ok(Date.now() - row.terms_agreed_at < 60_000)
})

test('이용을 멈춘 사용자는 Google로도 로그인하지 못한다', async () => {
  const id = ctx.db.value<number>('SELECT id FROM users WHERE email = ?', NEWBIE.email)!
  assert.equal((await admin.json('POST', `/api/admin/users/${id}/disable`)).status, 200)
  assert.equal(await googleLogin(new Browser(), NEWBIE), '/?google_error=disabled')
  assert.equal((await admin.json('POST', `/api/admin/users/${id}/enable`)).status, 200)
  assert.equal(await googleLogin(new Browser(), NEWBIE), '/')
})
