// Threads 로그인과 게시: 가짜 Threads(Graph API·인가 화면)를 띄워 처음부터 끝까지 확인한다.
// 앱 설정, 로그인 시작·돌아오기(코드 → 짧은 토큰 → 긴 토큰), 계정 만들기·다시 연결, 지표 동기화,
// 글·캐러셀 게시(컨테이너 → 처리 대기 → 올리기), 첨부 검사, 토큰 갱신과 만료, 연결 해제·데이터 삭제 알림을 본다.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { liveRef } from '../server/connectors/index.ts'
import { setThreadsTestEndpoints, threads, threadsProvider } from '../server/connectors/threads.ts'
import { ConnectorError } from '../server/connectors/types.ts'
import { getAccount } from '../server/domain.ts'
import type { AccountRow } from '../server/domain.ts'
import { processDue } from '../server/planner.ts'
import { socialAccessToken } from '../server/social-oauth.ts'
import type { AppState, Brand, PlannedPost, SaveResult, SocialAppStatus } from '../server/types.ts'
import { setup } from './helpers.ts'

const ORIGIN = 'https://ollim.test'
const APP_ID = '1234567890123'
const APP_SECRET = 'abcdef0123456789abcdef0123456789'
const DAY = 86_400_000

// ───────────── 가짜 Threads ─────────────

interface Call {
  method: string
  path: string
  params: Record<string, string>
}

const fake = {
  calls: [] as Call[],
  /** 토큰 → Threads 사용자 ID */
  tokens: new Map<string, string>(),
  users: new Map([
    ['9001', { username: 'ollim_tester', name: '올림 테스터' }],
    ['9002', { username: 'someone_else', name: '다른 사람' }],
  ]),
  codes: new Map([
    ['good-code', '9001'],
    ['other-code', '9002'],
  ]),
  /** 이 토큰으로 오는 요청은 만료 오류(190)로 답한다 */
  dead: new Set<string>(),
  refreshCount: 0,
  /** true면 threads_publish에 500으로 답한다(올라갔는지 모르는 상황) */
  failPublish: false,
  container: 0,
  /** 컨테이너 ID → 상태를 몇 번 물었는지 */
  checks: new Map<string, number>(),
  reset() {
    this.calls = []
    this.dead.clear()
    this.refreshCount = 0
    this.failPublish = false
  },
}

let server: ReturnType<typeof createServer>
let graph = ''

const tokenError = { error: { message: 'Error validating access token: Session has expired', type: 'OAuthException', code: 190 } }

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake')
    let raw = ''
    for await (const chunk of req) raw += chunk
    const params = Object.fromEntries(req.method === 'POST' ? new URLSearchParams(raw) : url.searchParams)
    fake.calls.push({ method: req.method ?? 'GET', path: url.pathname, params })
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const path = url.pathname
    if (path === '/oauth/access_token' && req.method === 'POST') {
      const user = fake.codes.get(params.code)
      if (params.client_id !== APP_ID || params.client_secret !== APP_SECRET || !user) {
        return send(400, { error_type: 'OAuthException', code: 400, error_message: 'Invalid code' })
      }
      if (params.redirect_uri !== `${ORIGIN}/api/threads/oauth/callback` || params.grant_type !== 'authorization_code') {
        return send(400, { error_type: 'OAuthException', code: 400, error_message: 'redirect_uri mismatch' })
      }
      fake.tokens.set(`short-${user}`, user)
      return send(200, { access_token: `short-${user}`, user_id: Number(user) })
    }
    if (path === '/access_token') {
      const user = fake.tokens.get(params.access_token)
      if (params.grant_type !== 'th_exchange_token' || params.client_secret !== APP_SECRET || !user) return send(400, tokenError)
      fake.tokens.set(`long-${user}`, user)
      return send(200, { access_token: `long-${user}`, token_type: 'bearer', expires_in: 5_184_000 })
    }
    if (path === '/refresh_access_token') {
      const user = fake.tokens.get(params.access_token)
      if (params.grant_type !== 'th_refresh_token' || !user || fake.dead.has(params.access_token)) return send(400, tokenError)
      fake.refreshCount += 1
      const next = `refreshed-${fake.refreshCount}-${user}`
      fake.tokens.set(next, user)
      return send(200, { access_token: next, token_type: 'bearer', expires_in: 5_184_000 })
    }
    // 여기부터는 토큰이 필요한 Graph API
    const token = params.access_token
    const user = fake.tokens.get(token)
    if (!user || fake.dead.has(token)) return send(400, tokenError)
    const parts = path.split('/').filter(Boolean) // ['v1.0', id, edge?]
    const [, id, edge] = parts
    if (id === 'me' && !edge) {
      const info = fake.users.get(user)!
      return send(200, { id: user, username: info.username, name: info.name, threads_profile_picture_url: 'https://cdn.threads.test/a.jpg' })
    }
    if (edge === 'threads_insights') return send(200, { data: [{ name: 'followers_count', period: 'day', total_value: { value: 321 } }] })
    if (edge === 'threads' && req.method === 'GET') {
      return send(200, {
        data: [
          { id: 'p-1', media_type: 'TEXT_POST', text: '예전 글', permalink: 'https://www.threads.com/@ollim_tester/post/p1', timestamp: '2026-12-01T10:00:00+0000' },
          { id: 'p-2', media_type: 'REPOST_FACADE', timestamp: '2026-12-02T10:00:00+0000' },
        ],
      })
    }
    if (edge === 'insights') {
      return send(200, {
        data: ['views:100', 'likes:5', 'replies:2', 'reposts:1', 'quotes:1', 'shares:0'].map((pair) => {
          const [name, value] = pair.split(':')
          return { name, period: 'lifetime', values: [{ value: Number(value) }] }
        }),
      })
    }
    if (edge === 'threads' && req.method === 'POST') {
      fake.container += 1
      return send(200, { id: `c-${fake.container}` })
    }
    if (edge === 'threads_publish' && fake.failPublish) return send(500, { error: { message: 'An unknown error occurred', type: 'OAuthException', code: 1 } })
    if (edge === 'threads_publish') return send(200, { id: `m-${params.creation_id}` })
    if (id.startsWith('c-') && !edge) {
      const seen = (fake.checks.get(id) ?? 0) + 1
      fake.checks.set(id, seen)
      // 사진·캐러셀은 처음 한 번 '처리 중'으로 답한다.
      return send(200, { id, status: seen === 1 ? 'IN_PROGRESS' : 'FINISHED' })
    }
    if (id.startsWith('m-') && !edge) return send(200, { id, permalink: `https://www.threads.com/@ollim_tester/post/${id}` })
    return send(404, { error: { message: `no route ${req.method} ${path}`, code: 100 } })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  graph = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  setThreadsTestEndpoints({ graph, authorize: `${graph}/oauth/authorize`, pollMs: 5, videoPollMs: 5, waitMs: 2000, videoWaitMs: 2000 })
})

after(() => {
  setThreadsTestEndpoints(null)
  server.close()
})

// ───────────── 도구 ─────────────

async function env() {
  const e = await setup({ baseUrl: ORIGIN })
  const brand = (await e.call<Brand[]>('GET', '/api/brands')).data[0]
  return { ...e, brand }
}

async function configure(e: Awaited<ReturnType<typeof env>>) {
  const saved = await e.call<SocialAppStatus>('PUT', '/api/threads', { app_id: APP_ID, app_secret: APP_SECRET })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  return saved.data
}

/** 로그인을 시작하고 가짜 Threads가 code를 주며 돌려보낸 것처럼 돌아온다. 돌아간 주소(Location)를 준다. */
async function login(e: Awaited<ReturnType<typeof env>>, code: string, body: Record<string, number> = {}) {
  const started = await e.call<{ url: string }>('POST', '/api/threads/oauth/start', { brand_id: e.brand.id, ...body })
  assert.equal(started.status, 200, JSON.stringify(started.data))
  const state = new URL(started.data.url).searchParams.get('state')!
  const back = await e.call('GET', `/api/threads/oauth/callback?code=${code}&state=${encodeURIComponent(state)}`)
  assert.equal(back.status, 302)
  return back.headers.get('location') ?? ''
}

const threadsAccounts = (e: Awaited<ReturnType<typeof env>>) =>
  e.ctx.db.all<AccountRow>("SELECT * FROM accounts WHERE network = 'threads' AND mode = 'live' ORDER BY id")

function signed(payload: Record<string, unknown>, secret = APP_SECRET) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${createHmac('sha256', secret).update(body).digest('base64url')}.${body}`
}


/** 돌아오기 뒤 첫 동기화는 응답한 뒤에 돈다. 실제 계정이 모두 한 번 동기화될 때까지 기다린다. */
async function settled(e: { ctx: { db: { all<T>(sql: string, ...args: unknown[]): T[] } } }, network: string) {
  for (let i = 0; i < 200; i += 1) {
    const rows = e.ctx.db.all<{ last_synced_at: number | null; status: string }>("SELECT last_synced_at, status FROM accounts WHERE network = ? AND mode = 'live'", network)
    if (rows.length > 0 && rows.every((r) => r.last_synced_at !== null || r.status === 'error')) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

// ───────────── 테스트 ─────────────

test('Threads 앱 설정: 없으면 꺼져 있고, 값을 확인해 저장하면 켜진다', async () => {
  const e = await env()
  try {
    const state = (await e.call<AppState>('GET', '/api/state')).data
    assert.equal(state.social_login.threads.enabled, false)
    assert.match(state.social_login.threads.reason, /Threads 앱/)
    const status = (await e.call<SocialAppStatus>('GET', '/api/threads')).data
    assert.equal(status.redirect_uri, `${ORIGIN}/api/threads/oauth/callback`)
    assert.equal(status.deauthorize_url, `${ORIGIN}/api/threads/deauthorize`)
    assert.equal(status.data_deletion_url, `${ORIGIN}/api/threads/data-deletion`)

    assert.equal((await e.call('PUT', '/api/threads', { app_id: 'abc', app_secret: APP_SECRET })).status, 400)
    assert.equal((await e.call('PUT', '/api/threads', { app_id: APP_ID, app_secret: 'short' })).status, 400)
    // 설정 전에는 로그인을 시작할 수 없다.
    assert.equal((await e.call('POST', '/api/threads/oauth/start', { brand_id: e.brand.id })).status, 400)

    const saved = await configure(e)
    assert.equal(saved.enabled, true)
    assert.equal(saved.app_id, APP_ID)
    assert.equal(saved.source, 'settings')
    // 시크릿은 평문으로 저장하지 않는다.
    assert.ok(!JSON.stringify(e.ctx.db.all('SELECT * FROM settings')).includes(APP_SECRET))
    assert.equal((await e.call<AppState>('GET', '/api/state')).data.social_login.threads.enabled, true)
  } finally {
    e.close()
  }
})

test('https가 아니면 Threads 로그인을 쓸 수 없다', async () => {
  const e = await setup({ baseUrl: 'http://localhost:4400' })
  try {
    await e.call('PUT', '/api/threads', { app_id: APP_ID, app_secret: APP_SECRET })
    const state = (await e.call<AppState>('GET', '/api/state')).data
    assert.equal(state.social_login.threads.enabled, false)
    assert.match(state.social_login.threads.reason, /https/)
  } finally {
    e.close()
  }
})

test('Threads 로그인으로 계정을 연결하고 첫 동기화까지 한다', async () => {
  const e = await env()
  try {
    await configure(e)
    fake.reset()
    const started = await e.call<{ url: string }>('POST', '/api/threads/oauth/start', { brand_id: e.brand.id })
    const url = new URL(started.data.url)
    assert.equal(`${url.origin}${url.pathname}`, `${graph}/oauth/authorize`)
    assert.equal(url.searchParams.get('client_id'), APP_ID)
    assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}/api/threads/oauth/callback`)
    assert.equal(url.searchParams.get('scope'), 'threads_basic,threads_content_publish,threads_manage_insights')
    assert.equal(url.searchParams.get('response_type'), 'code')
    const state = url.searchParams.get('state')!
    assert.ok(state.length >= 30)

    // Meta가 붙이는 '#_'가 섞여 와도 떼어 낸다.
    const back = await e.call('GET', `/api/threads/oauth/callback?code=${encodeURIComponent('good-code#_')}&state=${encodeURIComponent(state)}`)
    assert.equal(back.status, 302)
    assert.equal(back.headers.get('location'), `${ORIGIN}/connections?threads=connected`)
    await settled(e, 'threads')

    const [account] = threadsAccounts(e)
    assert.equal(account.handle, 'ollim_tester')
    assert.equal(account.display_name, '올림 테스터')
    assert.equal(account.external_id, '9001')
    assert.equal(account.auth, 'oauth')
    assert.equal(account.status, 'ok')
    assert.equal(account.followers, 321)
    assert.ok(Math.abs((account.auth_expires_at ?? 0) - (Date.now() + 60 * DAY)) < 60_000)
    // 토큰은 암호화해 저장한다.
    assert.ok(!account.credentials.includes('long-9001'))
    assert.equal(e.ctx.secrets.decryptJson<Record<string, string>>(account.credentials)?.token, 'long-9001')

    // 다시 연결하면(새로고침 등) 같은 state는 다시 쓸 수 없다.
    const replay = await e.call('GET', `/api/threads/oauth/callback?code=good-code&state=${encodeURIComponent(state)}`)
    assert.equal(replay.headers.get('location'), `${ORIGIN}/connections?threads_error=expired`)

    // 첫 동기화: 내 글만(다시 올린 글 제외) 지표와 함께 들어간다.
    const posts = e.ctx.db.all<{ external_id: string; likes: number; comments: number; shares: number; impressions: number }>(
      'SELECT * FROM network_posts WHERE account_id = ?', account.id,
    )
    assert.deepEqual(posts.map((p) => p.external_id), ['p-1'])
    assert.equal(posts[0].likes, 5)
    assert.equal(posts[0].comments, 2)
    assert.equal(posts[0].shares, 2)
    assert.equal(posts[0].impressions, 100)

    // 화면에 보일 계정 요약
    const summary = (await e.call<Brand[]>('GET', '/api/brands')).data.find((b) => b.id === e.brand.id)!.accounts.find((a) => a.id === account.id)!
    assert.equal(summary.mode, 'live')
    assert.equal(summary.auth, 'oauth')
    assert.equal(summary.profile_url, 'https://www.threads.com/@ollim_tester')

    // 같은 계정으로 다시 로그인하면 새로 만들지 않고 그 계정을 바꾼다.
    assert.equal(await login(e, 'good-code'), `${ORIGIN}/connections?threads=reconnected`)
    assert.equal(threadsAccounts(e).length, 1)
  } finally {
    e.close()
  }
})

test('거절·다른 계정으로 다시 연결·같은 핸들의 데모 계정은 연결하지 않는다', async () => {
  const e = await env()
  try {
    await configure(e)
    const started = await e.call<{ url: string }>('POST', '/api/threads/oauth/start', { brand_id: e.brand.id })
    const state = new URL(started.data.url).searchParams.get('state')!
    const denied = await e.call('GET', `/api/threads/oauth/callback?error=access_denied&error_reason=user_denied&state=${encodeURIComponent(state)}`)
    assert.equal(denied.headers.get('location'), `${ORIGIN}/connections?threads_error=denied`)

    assert.equal(await login(e, 'good-code'), `${ORIGIN}/connections?threads=connected`)
    const [account] = threadsAccounts(e)
    assert.equal(await login(e, 'other-code', { account_id: account.id }), `${ORIGIN}/connections?threads_error=mismatch`)

    // 데모 계정과 같은 핸들이면 겹친다고 알린다.
    await e.call('POST', `/api/brands/${e.brand.id}/accounts`, { network: 'threads', mode: 'demo', handle: 'someone_else' })
    assert.equal(await login(e, 'other-code'), `${ORIGIN}/connections?threads_error=duplicate`)

    // 틀린 코드
    assert.equal(await login(e, 'bad-code'), `${ORIGIN}/connections?threads_error=failed`)
    // Threads는 앱 비밀번호 방식으로 연결하지 않는다.
    const direct = await e.call('POST', `/api/brands/${e.brand.id}/accounts`, { network: 'threads', mode: 'live', handle: 'x', credentials: {} })
    assert.equal(direct.status, 400)
    // 경쟁사는 공개 API가 없어 데모 데이터로 추가된다.
    const competitor = await e.call<{ mode: string }>('POST', `/api/brands/${e.brand.id}/competitors`, { network: 'threads', handle: 'rival' })
    assert.equal(competitor.status, 200)
    assert.equal(competitor.data.mode, 'demo')
  } finally {
    e.close()
  }
})

test('모든 회원에게 자동 게시 열기: 앱을 등록한 뒤에만 열리고, 앱 설정을 지우면 함께 닫힌다', async () => {
  const e = await env()
  try {
    const opened = async () => (await e.call<AppState>('GET', '/api/state')).data.social_login.threads
    assert.equal((await e.call('PUT', '/api/threads/members', { open: true })).status, 400)
    await configure(e)
    // 앱을 등록해도 심사 전일 수 있으니, 관리자가 열기 전까지는 닫혀 있다.
    assert.deepEqual(await opened(), { enabled: true, reason: '', members_open: false })

    const result = await e.call<SocialAppStatus>('PUT', '/api/threads/members', { open: true })
    assert.equal(result.status, 200)
    assert.equal(result.data.members_open, true)
    assert.equal((await opened()).members_open, true)
    assert.equal((await e.call<SocialAppStatus>('PUT', '/api/threads/members', { open: false })).data.members_open, false)
    assert.equal((await e.call('PUT', '/api/threads/members', { open: 'yes' })).status, 400)

    await e.call('PUT', '/api/threads/members', { open: true })
    assert.equal((await e.call<SocialAppStatus>('DELETE', '/api/threads')).data.members_open, false)
    // 일반 회원은 바꿀 수 없다.
    e.ctx.db.run("UPDATE users SET role = 'member'")
    assert.equal((await e.call('PUT', '/api/threads/members', { open: true })).status, 403)
  } finally {
    e.close()
  }
})

test('직접 게시 계정에 로그인하면 자동 게시로 바뀌고, 예약해 둔 글도 저절로 올라간다', async () => {
  const e = await env()
  try {
    await configure(e)
    const path = `/api/brands/${e.brand.id}/accounts`
    const manual = (await e.call<{ id: number; mode: string }>('POST', path, { network: 'threads', mode: 'manual', handle: 'Ollim_Tester' })).data
    assert.equal(manual.mode, 'manual')
    const plan = async (text: string, scheduled_at: number) => (await e.call<SaveResult>('POST', `/api/brands/${e.brand.id}/planned`, {
      text, media: [], account_ids: [manual.id], scheduled_at, status: 'scheduled',
    })).data.post
    const now = Date.now()
    const waiting = await plan('바꾸기 전에 직접 올릴 차례가 된 글', now + 60_000)
    const later = await plan('바꾼 뒤에 올라갈 글', now + 120_000)
    await processDue(e.ctx, now + 61_000)

    // 다른 계정으로 로그인하면 예약 글이 엉뚱한 곳에 올라가므로 바꾸지 않는다.
    assert.equal(await login(e, 'other-code', { account_id: manual.id }), `${ORIGIN}/connections?threads_error=mismatch`)
    assert.equal(getAccount(e.ctx, manual.id).mode, 'manual')

    fake.reset()
    assert.equal(await login(e, 'good-code', { account_id: manual.id }), `${ORIGIN}/connections?threads=connected`)
    await settled(e, 'threads')
    const account = getAccount(e.ctx, manual.id)
    assert.equal(account.mode, 'live')
    assert.equal(account.handle, 'ollim_tester')
    assert.equal(account.external_id, '9001')
    assert.equal(account.status, 'ok')
    assert.equal(threadsAccounts(e).length, 1)

    await processDue(e.ctx, now + 121_000)
    const planned = (await e.call<PlannedPost[]>('GET', `/api/brands/${e.brand.id}/planned`)).data
    const auto = planned.find((p) => p.id === later.id)!
    assert.equal(auto.status, 'published', JSON.stringify(auto.targets))
    assert.match(auto.targets[0].url, /^https:\/\/www\.threads\.com\//)

    // 이미 '직접 게시 대기'였던 글은 저절로 올라가지 않고, 사용자가 마무리할 수 있다.
    const target = planned.find((p) => p.id === waiting.id)!.targets[0]
    assert.equal(target.status, 'manual')
    const done = await e.call<PlannedPost>('POST', `/api/targets/${target.id}/manual-done`, {})
    assert.equal(done.status, 200, JSON.stringify(done.data))
    assert.equal(done.data.status, 'published')
    // 자동 게시로 바뀐 계정의 '게시 완료'는 되돌리지 않는다(다시 직접 올릴 계정이 아니다).
    assert.equal((await e.call('POST', `/api/targets/${target.id}/manual-undo`)).status, 400)
  } finally {
    e.close()
  }
})

test('계정 추가로 로그인해도 같은 아이디의 직접 게시 계정이 있으면 새로 만들지 않고 바꾼다', async () => {
  const e = await env()
  try {
    await configure(e)
    const path = `/api/brands/${e.brand.id}/accounts`
    const manual = (await e.call<{ id: number }>('POST', path, { network: 'threads', mode: 'manual', handle: 'OLLIM_tester' })).data
    assert.equal(await login(e, 'good-code'), `${ORIGIN}/connections?threads=connected`)
    assert.deepEqual(threadsAccounts(e).map((a) => a.id), [manual.id])

    // 같은 계정이 이미 자동 게시로 연결돼 있으면, 다른 이름으로 적어 둔 직접 게시 계정을 또 바꾸지 않는다.
    const other = (await e.call<{ id: number }>('POST', path, { network: 'threads', mode: 'manual', handle: '9001' })).data
    assert.equal(await login(e, 'good-code', { account_id: other.id }), `${ORIGIN}/connections?threads_error=duplicate`)
    assert.equal(getAccount(e.ctx, other.id).mode, 'manual')

    // 체험용 계정은 로그인으로 바꾸지 않는다.
    const demo = e.brand.accounts.find((a) => a.network === 'threads' && a.mode === 'demo')
    assert.ok(demo)
    assert.equal((await e.call('POST', '/api/threads/oauth/start', { brand_id: e.brand.id, account_id: demo.id })).status, 400)
  } finally {
    e.close()
  }
})

test('플래너에서 Threads에 글을 올린다(링크는 본문 끝과 미리보기 카드로)', async () => {
  const e = await env()
  try {
    await configure(e)
    await login(e, 'good-code')
    const [account] = threadsAccounts(e)
    fake.reset()
    const saved = await e.call<SaveResult>('POST', `/api/brands/${e.brand.id}/planned`, {
      text: '올림에서 보낸 Threads 글', media: [], link: 'https://ollim.test/hello', account_ids: [account.id], scheduled_at: null, status: 'draft',
    })
    assert.equal(saved.status, 200, JSON.stringify(saved.data))
    const published = await e.call<PlannedPost>('POST', `/api/planned/${saved.data.post.id}/publish`)
    assert.equal(published.data.status, 'published', JSON.stringify(published.data.targets))
    const target = published.data.targets[0]
    assert.equal(target.url, 'https://www.threads.com/@ollim_tester/post/m-c-' + fake.container)

    const create = fake.calls.find((c) => c.method === 'POST' && c.path === '/v1.0/9001/threads')!
    assert.equal(create.params.media_type, 'TEXT')
    assert.equal(create.params.text, '올림에서 보낸 Threads 글\n\nhttps://ollim.test/hello')
    assert.equal(create.params.link_attachment, 'https://ollim.test/hello')
    assert.equal(create.params.access_token, 'long-9001')
    const publish = fake.calls.find((c) => c.path === '/v1.0/9001/threads_publish')!
    assert.equal(publish.params.creation_id, `c-${fake.container}`)
    // 올라간 글은 지표 목록에도 바로 들어간다.
    assert.ok(e.ctx.db.get('SELECT 1 FROM network_posts WHERE account_id = ? AND external_id = ?', account.id, `m-c-${fake.container}`))
  } finally {
    e.close()
  }
})

test('사진 여러 장은 캐러셀로 올리고, 처리가 끝날 때까지 기다린다', async () => {
  const e = await env()
  try {
    await configure(e)
    await login(e, 'good-code')
    const ref = liveRef(e.ctx, getAccount(e.ctx, threadsAccounts(e)[0].id))
    fake.reset()
    const png = (name: string) => ({ kind: 'image' as const, mime: 'image/png', data: Buffer.alloc(10), alt: `${name} 설명`, url: `${ORIGIN}/media/${name}.png` })
    const result = await threads.publish(ref, { text: '사진 두 장', media: [png('a'), png('b')], link: '' })
    assert.match(result.url, /^https:\/\/www\.threads\.com\/@ollim_tester\/post\/m-c-\d+$/)
    const creates = fake.calls.filter((c) => c.method === 'POST' && c.path === '/v1.0/9001/threads')
    assert.equal(creates.length, 3)
    assert.deepEqual(creates.slice(0, 2).map((c) => [c.params.media_type, c.params.image_url, c.params.is_carousel_item, c.params.alt_text]), [
      ['IMAGE', `${ORIGIN}/media/a.png`, 'true', 'a 설명'],
      ['IMAGE', `${ORIGIN}/media/b.png`, 'true', 'b 설명'],
    ])
    assert.equal(creates[2].params.media_type, 'CAROUSEL')
    assert.equal(creates[2].params.text, '사진 두 장')
    assert.equal(creates[2].params.children.split(',').length, 2)
    // 컨테이너마다 '처리 중'이 끝날 때까지 상태를 다시 물었다.
    const statusChecks = fake.calls.filter((c) => c.method === 'GET' && /^\/v1\.0\/c-\d+$/.test(c.path))
    assert.ok(statusChecks.length >= 6)
  } finally {
    e.close()
  }
})

test('Threads가 받지 못하는 첨부는 올리기 전에 막는다', async () => {
  const e = await env()
  try {
    await configure(e)
    await login(e, 'good-code')
    const ref = liveRef(e.ctx, getAccount(e.ctx, threadsAccounts(e)[0].id))
    fake.reset()
    const webp = { kind: 'image' as const, mime: 'image/webp', data: Buffer.alloc(10), alt: '', url: `${ORIGIN}/media/a.webp` }
    await assert.rejects(threads.publish(ref, { text: 'x', media: [webp], link: '' }), /JPG·PNG/)
    const local = { kind: 'image' as const, mime: 'image/png', data: Buffer.alloc(10), alt: '', url: 'http://localhost:4400/media/a.png' }
    await assert.rejects(threads.publish(ref, { text: 'x', media: [local], link: '' }), /https 공개 주소/)
    const big = { kind: 'image' as const, mime: 'image/jpeg', data: Buffer.alloc(8 * 1024 * 1024 + 1), alt: '', url: `${ORIGIN}/media/a.jpg` }
    await assert.rejects(threads.publish(ref, { text: 'x', media: [big], link: '' }), /8MB/)
    assert.equal(fake.calls.length, 0)
  } finally {
    e.close()
  }
})

test('토큰은 끝나기 30일 안쪽이면 갱신하고, 끝났으면 계정을 오류로 바꾼다', async () => {
  const e = await env()
  try {
    await configure(e)
    await login(e, 'good-code')
    const [account] = threadsAccounts(e)
    fake.reset()
    // 막 받은 토큰은 갱신하지 않는다.
    assert.equal(await socialAccessToken(e.ctx, threadsProvider, account.id), 'long-9001')
    assert.equal(fake.refreshCount, 0)

    // 20일 남고 발급한 지 40일 된 토큰은 갱신한다.
    const credentials = e.ctx.secrets.decryptJson<Record<string, string>>(account.credentials)!
    e.ctx.db.run(
      'UPDATE accounts SET credentials = ?, auth_expires_at = ? WHERE id = ?',
      e.ctx.secrets.encryptJson({ ...credentials, issued_at: String(Date.now() - 40 * DAY) }), Date.now() + 20 * DAY, account.id,
    )
    const fresh = await socialAccessToken(e.ctx, threadsProvider, account.id)
    assert.equal(fresh, 'refreshed-1-9001')
    const updated = getAccount(e.ctx, account.id)
    assert.ok((updated.auth_expires_at ?? 0) > Date.now() + 59 * DAY)
    assert.equal(e.ctx.secrets.decryptJson<Record<string, string>>(updated.credentials)?.token, 'refreshed-1-9001')
    // 다시 부르면 저장된 새 토큰을 그대로 쓴다.
    assert.equal(await socialAccessToken(e.ctx, threadsProvider, account.id), 'refreshed-1-9001')
    assert.equal(fake.refreshCount, 1)

    // Threads가 토큰을 받지 않으면 게시는 실패하고 계정은 '오류(다시 연결)'가 된다.
    fake.dead.add('refreshed-1-9001')
    const saved = await e.call<SaveResult>('POST', `/api/brands/${e.brand.id}/planned`, {
      text: '실패할 글', media: [], account_ids: [account.id], scheduled_at: null, status: 'draft',
    })
    const published = await e.call<PlannedPost>('POST', `/api/planned/${saved.data.post.id}/publish`)
    assert.equal(published.data.status, 'failed')
    assert.match(published.data.targets[0].error, /다시 연결/)
    assert.equal(getAccount(e.ctx, account.id).status, 'error')

    // 유지 기간이 지난 토큰은 부르지도 않고 멈춘다.
    e.ctx.db.run('UPDATE accounts SET auth_expires_at = ? WHERE id = ?', Date.now() - 1000, account.id)
    await assert.rejects(socialAccessToken(e.ctx, threadsProvider, account.id), (error) => error instanceof ConnectorError && error.auth)
  } finally {
    e.close()
  }
})

test('Meta의 연결 해제·데이터 삭제 알림은 서명을 확인하고 처리한다', async () => {
  const e = await env()
  try {
    await configure(e)
    await login(e, 'good-code')
    const [account] = threadsAccounts(e)
    const post = (path: string, signedRequest: string) =>
      e.app.fetch(new Request(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ signed_request: signedRequest }),
      }))

    // 서명이 틀리면 받지 않는다.
    const forged = await post('/api/threads/deauthorize', signed({ algorithm: 'HMAC-SHA256', user_id: '9001' }, 'wrong-secret-wrong-secret-000000'))
    assert.equal(forged.status, 400)
    assert.equal(getAccount(e.ctx, account.id).status, 'ok')

    const deauth = await post('/api/threads/deauthorize', signed({ algorithm: 'HMAC-SHA256', user_id: '9001', issued_at: 1 }))
    assert.equal(deauth.status, 200)
    const after = getAccount(e.ctx, account.id)
    assert.equal(after.status, 'error')
    assert.equal(e.ctx.secrets.decryptJson<Record<string, string>>(after.credentials)?.token, undefined)

    const deletion = await post('/api/threads/data-deletion', signed({ algorithm: 'HMAC-SHA256', user_id: '9001', issued_at: 1 }))
    assert.equal(deletion.status, 200)
    const body = (await deletion.json()) as { url: string; confirmation_code: string }
    assert.equal(body.url, `${ORIGIN}/privacy`)
    assert.match(body.confirmation_code, /^[a-f0-9]{16}$/)
    assert.equal(threadsAccounts(e).length, 0)
  } finally {
    e.close()
  }
})

test('남에게 받은 로그인 링크로 돌아오면(로그인 쿠키가 다르면) 붙이지 않는다', async () => {
  const e = await env()
  try {
    await configure(e)
    const started = await e.call<{ url: string }>('POST', '/api/threads/oauth/start', { brand_id: e.brand.id })
    const state = new URL(started.data.url).searchParams.get('state')!
    const back = await e.call('GET', `/api/threads/oauth/callback?code=good-code&state=${encodeURIComponent(state)}`, undefined, { anonymous: true })
    assert.equal(back.headers.get('location'), `${ORIGIN}/connections?threads_error=session`)
    assert.equal(threadsAccounts(e).length, 0)
  } finally {
    e.close()
  }
})

test('마지막 올리기 단계에서 답을 못 받으면 같은 글이 두 번 올라가지 않게 다시 시도하지 않는다', async () => {
  const e = await env()
  try {
    await configure(e)
    await login(e, 'good-code')
    const [account] = threadsAccounts(e)
    fake.reset()
    fake.failPublish = true
    const saved = await e.call<SaveResult>('POST', `/api/brands/${e.brand.id}/planned`, {
      text: '한 번만 올라가야 하는 글', media: [], account_ids: [account.id], scheduled_at: null, status: 'draft',
    })
    const published = await e.call<PlannedPost>('POST', `/api/planned/${saved.data.post.id}/publish`)
    assert.equal(published.data.status, 'failed')
    assert.match(published.data.targets[0].error, /다시 시도하지 않았습니다/)
    const target = e.ctx.db.get<{ status: string; next_attempt_at: number | null }>('SELECT status, next_attempt_at FROM post_targets WHERE post_id = ?', saved.data.post.id)!
    assert.equal(target.status, 'failed')
    assert.equal(target.next_attempt_at, null)
    // 로그인 문제가 아니므로 계정은 정상으로 둔다.
    assert.equal(getAccount(e.ctx, account.id).status, 'ok')
  } finally {
    e.close()
  }
})

test('Threads에는 바깥 주소 첨부를 붙일 수 없다고 미리 알려 준다', async () => {
  const e = await env()
  try {
    await configure(e)
    await login(e, 'good-code')
    const [account] = threadsAccounts(e)
    const issues = await e.call<{ level: string; message: string }[]>('POST', `/api/brands/${e.brand.id}/planned/validate`, {
      text: '사진', media: [{ url: 'https://example.com/photo', kind: 'image', alt: '' }], account_ids: [account.id], scheduled_at: null, status: 'draft',
    })
    assert.ok(issues.data.some((i) => /올림에 올린 파일만/.test(i.message)), JSON.stringify(issues.data))
  } finally {
    e.close()
  }
})
