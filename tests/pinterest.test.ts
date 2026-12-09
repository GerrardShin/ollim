// Pinterest 실제 연결: 가짜 Pinterest 서버(실서비스·sandbox 두 개)로 로그인, 토큰 갱신, 지표 받기, 핀 올리기를 확인한다.
// 앱 라우트를 거치지 않고 provider와 connector를 직접 불러 네트워크 쪽 처리만 본다.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, afterEach, before, test } from 'node:test'
import {
  packToken, pinTextOf, pinterest, PinterestApiError, pinterestMediaProblem, pinterestProvider, setPinterestTestEndpoints, unpackToken,
} from '../server/connectors/pinterest.ts'
import { ConnectorError } from '../server/connectors/types.ts'
import type { LiveAccountRef } from '../server/connectors/types.ts'
import { appConfig, saveSocialConfig, socialAccessToken } from '../server/social-oauth.ts'
import type { AppConfig } from '../server/social-oauth.ts'
import { setup } from './helpers.ts'

const APP_ID = '1234567'
const SECRET = 'abcdef0123456789abcdef0123456789abcdef01'
const REDIRECT = 'https://ollim.test/api/pinterest/oauth/callback'
const DAY = 86_400_000
const app: AppConfig = { appId: APP_ID, appSecret: SECRET, source: 'settings' }

interface Call {
  method: string
  path: string
  query: Record<string, string>
  form: Record<string, string>
  json: any
  headers: IncomingMessage['headers']
}

type Send = (status: number, body: unknown) => void

const state = {
  boards: [] as { id: string; name: string }[],
  nextBoard: 500,
  nextPin: 0,
  /** 핀 만들기에 돌려줄 오류(없으면 성공) */
  pinError: null as { status: number; body: unknown } | null,
  /** pin_metrics를 달라고 하면 400을 준다 */
  metricsFail: false,
}

function resetState() {
  state.boards = [{ id: '111', name: '여행' }]
  state.nextBoard = 500
  state.nextPin = 0
  state.pinError = null
  state.metricsFail = false
}

const basic = `Basic ${Buffer.from(`${APP_ID}:${SECRET}`).toString('base64')}`
const LIVE_TOKENS = new Set(['pina_A', 'pina_B'])

function handle(call: Call, send: Send) {
  if (call.path === '/v5/oauth/token' && call.method === 'POST') {
    if (call.headers.authorization !== basic) return send(401, { code: 2, message: 'Authentication failed.' })
    if (call.headers['content-type'] !== 'application/x-www-form-urlencoded') return send(415, { code: 1, message: 'form only' })
    const f = call.form
    if (f.grant_type === 'authorization_code') {
      if (f.code !== 'pin-code' || f.redirect_uri !== REDIRECT) return send(400, { code: 1, message: 'Invalid authorization code' })
      return send(200, {
        access_token: 'pina_A', refresh_token: 'pinr_A', response_type: 'authorization_code', token_type: 'bearer',
        expires_in: 2_592_000, refresh_token_expires_in: 5_184_000, scope: 'boards:read,boards:write,pins:read,pins:write,user_accounts:read',
      })
    }
    if (f.grant_type === 'refresh_token') {
      if (f.refresh_token !== 'pinr_A') return send(400, { error: 'invalid_grant', error_description: 'Refresh token is expired or revoked' })
      return send(200, {
        access_token: 'pina_B', refresh_token: 'pinr_B', response_type: 'refresh_token', token_type: 'bearer',
        expires_in: 2_592_000, refresh_token_expires_in: 5_184_000, refresh_token_expires_at: Math.floor((Date.now() + 60 * DAY) / 1000),
      })
    }
    return send(400, { code: 1, message: 'unknown grant' })
  }
  const bearer = (call.headers.authorization ?? '').replace(/^Bearer /, '')
  if (!LIVE_TOKENS.has(bearer)) return send(401, { code: 2, message: 'Authentication failed.' })
  if (call.path === '/v5/user_account') {
    return send(200, { id: '9001', username: 'ollim_pins', business_name: '올림 핀', account_type: 'BUSINESS', profile_image: 'https://i.pinimg.com/me.jpg', follower_count: 321, following_count: 5, pin_count: 40 })
  }
  if (call.path === '/v5/pins' && call.method === 'GET') {
    if (call.query.pin_metrics === 'true' && state.metricsFail) return send(400, { code: 1, message: 'pin_metrics not available' })
    const metrics = call.query.pin_metrics === 'true'
    return send(200, {
      items: [
        {
          id: '7001', created_at: '2026-12-01T10:00:00', title: '겨울 카페', description: '따뜻한 라떼', link: 'https://ollim.test/a',
          media: { media_type: 'image', images: { '150x150': { url: 'https://i.pinimg.com/150.jpg' }, '600x': { url: 'https://i.pinimg.com/600.jpg' } } },
          ...(metrics && { pin_metrics: { '90d': { impression: 1, save: 1 }, lifetime_metrics: { impression: 900, save: 12, pin_click: 30, outbound_click: 7, reaction: 4, comment: 2 } } }),
        },
        { id: '7002', created_at: '2026-12-02T10:00:00', title: '', description: '', media: { media_type: 'video', cover_image_url: 'https://i.pinimg.com/cover.jpg' } },
      ],
      bookmark: null,
    })
  }
  if (call.path === '/v5/boards' && call.method === 'GET') {
    // 첫 쪽엔 다른 보드, 둘째 쪽은 비어 있고 다음 표시만, 셋째 쪽에 나머지(sandbox의 빈 쪽 흉내)
    if (!call.query.bookmark) return send(200, { items: state.boards.slice(0, 1), bookmark: 'b2' })
    if (call.query.bookmark === 'b2') return send(200, { items: [], bookmark: 'b3' })
    return send(200, { items: state.boards.slice(1), bookmark: null })
  }
  if (call.path === '/v5/boards' && call.method === 'POST') {
    const board = { id: String(state.nextBoard++), name: String(call.json?.name) }
    state.boards.push(board)
    return send(201, { ...board, privacy: call.json?.privacy })
  }
  if (call.path === '/v5/pins' && call.method === 'POST') {
    if (state.pinError) return send(state.pinError.status, state.pinError.body)
    if (!state.boards.some((b) => b.id === call.json?.board_id)) return send(404, { code: 40, message: 'Board not found.' })
    state.nextPin += 1
    return send(201, { id: `88${state.nextPin}`, board_id: call.json.board_id })
  }
  send(404, { code: 404, message: `no route ${call.method} ${call.path}` })
}

async function fakeServer() {
  const calls: Call[] = []
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://fake')
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    const type = req.headers['content-type'] ?? ''
    const call: Call = {
      method: req.method ?? 'GET',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      form: type.includes('x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(body)) : {},
      json: type.includes('json') && body ? JSON.parse(body) : null,
      headers: req.headers,
    }
    calls.push(call)
    handle(call, (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(data === undefined ? '' : JSON.stringify(data))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { calls, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }
}

let live: Awaited<ReturnType<typeof fakeServer>>
let sandbox: Awaited<ReturnType<typeof fakeServer>>

before(async () => {
  live = await fakeServer()
  sandbox = await fakeServer()
})

afterEach(() => {
  delete process.env.PINTEREST_SANDBOX
})

after(() => {
  setPinterestTestEndpoints(null)
  live.close()
  sandbox.close()
})

function fresh() {
  resetState()
  live.calls.length = 0
  sandbox.calls.length = 0
  setPinterestTestEndpoints({ authorize: 'https://www.pinterest.com/oauth/', api: live.base, sandbox: sandbox.base })
}

/** 묶음 토큰을 그대로 돌려주는 계정(갱신은 따로 본다) */
function account(token: string, extra: Partial<LiveAccountRef> = {}): LiveAccountRef {
  return { id: 1, handle: 'ollim_pins', externalId: '9001', credentials: {}, followers: 10, accessToken: async () => token, ...extra }
}

const liveToken = (overrides: Record<string, unknown> = {}) =>
  packToken({ a: 'pina_A', r: 'pinr_A', ae: Date.now() + 30 * DAY, re: Date.now() + 60 * DAY, ...overrides })

const image = (mime = 'image/png', size = 16) => ({ kind: 'image' as const, mime, data: Buffer.alloc(size, 1), alt: '카페 사진', url: 'https://ollim.test/media/a.png' })

// ───────────── 로그인 ─────────────

test('인가 주소: client_id·redirect_uri·response_type=code·쉼표로 이은 권한·state를 넣는다', () => {
  fresh()
  const url = new URL(pinterestProvider.authorizeUrl(app, REDIRECT, 'st-1'))
  assert.equal(url.origin + url.pathname, 'https://www.pinterest.com/oauth/')
  assert.equal(url.searchParams.get('client_id'), APP_ID)
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT)
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('scope'), 'boards:read,boards:write,pins:read,pins:write,user_accounts:read')
  assert.equal(url.searchParams.get('state'), 'st-1')
  // sandbox: 접두사는 Pinterest에 보내지 않는다.
  const boxed = new URL(pinterestProvider.authorizeUrl({ ...app, appId: `sandbox:${APP_ID}` }, REDIRECT, 's'))
  assert.equal(boxed.searchParams.get('client_id'), APP_ID)
})

test('앱 설정 칸: 숫자 App ID(sandbox: 접두사 허용)와 시크릿 모양을 확인한다', () => {
  assert.ok(pinterestProvider.idPattern.test('1234567'))
  assert.ok(pinterestProvider.idPattern.test('sandbox:1234567'))
  assert.ok(!pinterestProvider.idPattern.test('abc'))
  assert.ok(pinterestProvider.secretPattern.test(SECRET))
  assert.ok(!pinterestProvider.secretPattern.test('짧음'))
})

test('코드 교환: Basic 인증·form으로 토큰을 받고 사용자 정보로 연결할 계정을 만든다', async () => {
  fresh()
  const grants = await pinterestProvider.exchange(app, 'pin-code', REDIRECT)
  assert.equal(grants.length, 1)
  const [grant] = grants
  assert.equal(grant.externalId, '9001')
  assert.equal(grant.handle, 'ollim_pins')
  assert.equal(grant.displayName, '올림 핀')
  assert.equal(grant.avatarUrl, 'https://i.pinimg.com/me.jpg')
  assert.deepEqual(grant.extra, { environment: 'production' })
  const token = live.calls.find((c) => c.path === '/v5/oauth/token')!
  assert.equal(token.headers.authorization, basic)
  assert.equal(token.form.grant_type, 'authorization_code')
  assert.equal(token.form.code, 'pin-code')
  assert.equal(token.form.redirect_uri, REDIRECT)
  assert.equal(token.form.continuous_refresh, 'true')
  assert.equal(live.calls.find((c) => c.path === '/v5/user_account')!.headers.authorization, 'Bearer pina_A')
  // 토큰 묶음에 접근·갱신 토큰과 끝나는 때가 들어 있다. 계정의 끝(=갱신 토큰 60일)이 expiresAt이다.
  const packed = unpackToken(grant.token)
  assert.equal(packed.a, 'pina_A')
  assert.equal(packed.r, 'pinr_A')
  assert.equal(packed.s, undefined)
  assert.ok(Math.abs(packed.ae! - (Date.now() + 30 * DAY)) < 60_000)
  assert.ok(Math.abs((grant.expiresAt ?? 0) - (Date.now() + 60 * DAY)) < 60_000)
  assert.equal(sandbox.calls.length, 0)
})

test('코드 교환: 틀린 코드면 실패한다', async () => {
  fresh()
  await assert.rejects(pinterestProvider.exchange(app, 'wrong', REDIRECT), /Invalid authorization code/)
})

test('sandbox: 앱 ID에 sandbox: 를 붙이거나 PINTEREST_SANDBOX=1이면 sandbox 주소로 연결하고 계정에 적어 둔다', async () => {
  fresh()
  const [grant] = await pinterestProvider.exchange({ ...app, appId: `sandbox:${APP_ID}` }, 'pin-code', REDIRECT)
  assert.equal(live.calls.length, 0)
  assert.deepEqual(sandbox.calls.map((c) => `${c.method} ${c.path}`), ['POST /v5/oauth/token', 'GET /v5/user_account'])
  assert.equal(sandbox.calls[0].headers.authorization, basic)
  assert.equal(unpackToken(grant.token).s, 1)
  assert.deepEqual(grant.extra, { environment: 'sandbox' })

  // 연결한 뒤에는 계정에 적힌 환경으로 부른다(지표·게시 모두 sandbox).
  sandbox.calls.length = 0
  await pinterest.publish(account(grant.token), { text: '시험 핀', media: [image()], link: '' })
  assert.ok(sandbox.calls.some((c) => c.method === 'POST' && c.path === '/v5/pins'))
  assert.equal(live.calls.length, 0)

  fresh()
  process.env.PINTEREST_SANDBOX = '1'
  const [byEnv] = await pinterestProvider.exchange(app, 'pin-code', REDIRECT)
  assert.equal(unpackToken(byEnv.token).s, 1)
  assert.equal(live.calls.length, 0)
})

// ───────────── 갱신 ─────────────

test('갱신: 공통 흐름(socialAccessToken)이 갱신 토큰으로 새 토큰을 받아 묶음째 저장한다', async () => {
  fresh()
  const e = await setup({ baseUrl: 'https://ollim.test' })
  try {
    saveSocialConfig(e.ctx, pinterestProvider, { app_id: APP_ID, app_secret: SECRET }, '테스트')
    assert.equal(appConfig(e.ctx, pinterestProvider)?.appId, APP_ID)
    const brandId = e.ctx.db.value<number>('SELECT id FROM brands ORDER BY id LIMIT 1')!
    const issued = Date.now() - 20 * DAY
    // 20일 전에 받은 토큰: 접근 토큰은 10일 남았고, 계정의 끝은 40일 남았다(45일 안쪽이라 갱신한다).
    const old = packToken({ a: 'pina_A', r: 'pinr_A', ae: issued + 30 * DAY, re: issued + 60 * DAY })
    const insert = (handle: string, token: string) => e.ctx.db.run(
      `INSERT INTO accounts (brand_id, network, mode, handle, external_id, credentials, auth, auth_expires_at, created_at)
       VALUES (?, 'pinterest', 'live', ?, '9001', ?, 'oauth', ?, ?)`,
      brandId, handle, e.ctx.secrets.encryptJson({ auth: 'oauth', token, user_id: '9001', issued_at: String(issued) }), issued + 60 * DAY, issued,
    ).lastId
    const id = insert('ollim_pins_refresh', old)

    const token = await socialAccessToken(e.ctx, pinterestProvider, id)
    const packed = unpackToken(token)
    assert.equal(packed.a, 'pina_B')
    assert.equal(packed.r, 'pinr_B')
    const call = live.calls.find((c) => c.form.grant_type === 'refresh_token')!
    assert.equal(call.form.refresh_token, 'pinr_A')
    assert.equal(call.headers.authorization, basic)
    const row = e.ctx.db.get<{ credentials: string; auth_expires_at: number }>('SELECT credentials, auth_expires_at FROM accounts WHERE id = ?', id)!
    assert.equal(unpackToken(e.ctx.secrets.decryptJson<Record<string, string>>(row.credentials)!.token).a, 'pina_B')
    assert.ok(Math.abs(row.auth_expires_at - (Date.now() + 60 * DAY)) < 60_000)

    // 갱신한 토큰으로 바로 쓸 수 있다.
    const ref = account('', { id, accessToken: () => socialAccessToken(e.ctx, pinterestProvider, id) })
    assert.equal((await pinterest.fetchAccount(ref)).profile.handle, 'ollim_pins')

    // 갱신 토큰이 무효면(invalid_grant) '끝난 로그인'으로 다시 연결해 달라고 한다.
    const deadId = insert('ollim_pins_dead', packToken({ a: 'pina_A', r: 'pinr_dead', ae: issued + 30 * DAY, re: issued + 60 * DAY }))
    await assert.rejects(socialAccessToken(e.ctx, pinterestProvider, deadId), (error: unknown) => error instanceof ConnectorError && error.auth)
  } finally {
    e.close()
  }
})

test('갱신: 갱신 토큰이 없는 계정은 끝난 것으로 보지 않는다(같은 묶음을 돌려주거나 잠깐 실패), 앱 설정이 없으면 일반 실패로 본다', async () => {
  fresh()
  // 접근 토큰이 끝나는 때를 알면 같은 묶음과 그 시각을 그대로 돌려준다(하루 뒤에 계정이 끝나 버리지 않게).
  const ae = Date.now() + 29 * DAY
  const kept = packToken({ a: 'pina_A', ae })
  assert.deepEqual(await pinterestProvider.refresh!(app, kept), { token: kept, expiresAt: ae })
  // 끝나는 때도 모르면 무효가 아닌 일반 실패로 알린다(공통 흐름은 지금 토큰이 살아 있으면 그대로 쓴다).
  const noRefresh = pinterestProvider.refresh!(app, packToken({ a: 'pina_A' }))
  await assert.rejects(noRefresh, (error: unknown) => error instanceof ConnectorError && !error.auth && !pinterestProvider.isTokenInvalid(error))
  assert.equal(live.calls.length, 0)
  await assert.rejects(pinterestProvider.refresh!(null, liveToken()), (error: unknown) => error instanceof ConnectorError && !pinterestProvider.isTokenInvalid(error))
  // 갱신하면 접근 토큰과 갱신 토큰을 함께 새것으로 바꾼다(continuous refresh).
  const refreshed = await pinterestProvider.refresh!(app, liveToken())
  assert.equal(unpackToken(refreshed.token).a, 'pina_B')
  assert.equal(unpackToken(refreshed.token).r, 'pinr_B')
  assert.ok(Math.abs(refreshed.expiresAt - (Date.now() + 60 * DAY)) < 60_000)
})

test('토큰 무효 판단: 토큰 주소의 invalid_grant만 무효, 토큰 주소의 401(앱 시크릿 문제)과 일시 오류는 아니다', async () => {
  fresh()
  const dead = await pinterestProvider.refresh!(app, liveToken({ r: 'pinr_dead' })).catch((error) => error)
  assert.ok(pinterestProvider.isTokenInvalid(dead))
  assert.equal(pinterestProvider.explain(dead).auth, true)
  assert.ok(!pinterestProvider.isTokenInvalid(new ConnectorError('네트워크 오류')))
  // 앱 시크릿이 틀려 토큰 주소가 401을 주면 계정을 끝난 것으로 보지 않고, 관리자에게 앱 설정을 확인하라고 한다.
  const wrongSecret = await pinterestProvider.refresh!({ ...app, appSecret: 'wrong-secret-0123456789' }, liveToken()).catch((error) => error)
  assert.ok(wrongSecret instanceof PinterestApiError && wrongSecret.status === 401 && wrongSecret.tokenEndpoint)
  assert.equal(pinterestProvider.isTokenInvalid(wrongSecret), false)
  const explainedSecret = pinterestProvider.explain(wrongSecret)
  assert.equal(explainedSecret.auth, false)
  assert.match(explainedSecret.message, /앱 설정/)
  // 토큰 주소가 400과 함께 갱신 토큰이 끝났다고 분명히 말하면 무효다.
  assert.ok(pinterestProvider.isTokenInvalid(new PinterestApiError(400, '1', 'Refresh token has expired.', true)))
  assert.ok(!pinterestProvider.isTokenInvalid(new PinterestApiError(400, '1', 'Invalid parameters.', true)))
  // API 주소의 401(토큰 주소가 아님)은 갱신 실패가 아니라 무효로 보지 않는다.
  assert.ok(!pinterestProvider.isTokenInvalid(new PinterestApiError(401, '2', 'Authentication failed.')))
  const explained = pinterestProvider.explain(await pinterest.fetchAccount(account(packToken({ a: 'pina_dead' }))).catch((error) => error))
  assert.equal(explained.auth, true)
})

// ───────────── 지표 ─────────────

test('fetchAccount: 프로필·팔로워와 최근 핀 지표(pin_metrics 평생 값)를 받는다', async () => {
  fresh()
  const { profile, posts, inbox } = await pinterest.fetchAccount(account(liveToken()))
  assert.deepEqual(profile, { externalId: '9001', handle: 'ollim_pins', displayName: '올림 핀', avatarUrl: 'https://i.pinimg.com/me.jpg', followers: 321, following: 5, postsCount: 40 })
  assert.equal(inbox.length, 0)
  const list = live.calls.find((c) => c.method === 'GET' && c.path === '/v5/pins')!
  assert.equal(list.query.pin_metrics, 'true')
  assert.equal(list.query.pin_filter, 'exclude_repins')
  assert.equal(posts.length, 2)
  const [photo, video] = posts
  assert.equal(photo.url, 'https://www.pinterest.com/pin/7001/')
  assert.equal(photo.text, '겨울 카페\n따뜻한 라떼')
  assert.equal(photo.kind, 'image')
  assert.equal(photo.thumbnail, 'https://i.pinimg.com/600.jpg')
  assert.equal(photo.impressions, 900)
  assert.equal(photo.saves, 12)
  assert.equal(photo.likes, 4)
  assert.equal(photo.comments, 2)
  assert.equal(photo.clicks, 7)
  assert.equal(video.kind, 'video')
  assert.equal(video.thumbnail, 'https://i.pinimg.com/cover.jpg')
  assert.equal(video.impressions, null)
})

test('fetchAccount: 지표를 못 주는 환경이면 지표 없이 목록만 다시 받는다', async () => {
  fresh()
  state.metricsFail = true
  const { posts } = await pinterest.fetchAccount(account(liveToken()))
  assert.equal(posts.length, 2)
  assert.equal(posts[0].impressions, null)
  assert.deepEqual(live.calls.filter((c) => c.path === '/v5/pins').map((c) => c.query.pin_metrics ?? '-'), ['true', '-'])
})

test('접근 토큰이 끝났지만 갱신 토큰이 살아 있으면 계정을 오류로 만들지 않고 다음에 다시 시도한다', async () => {
  fresh()
  const error = await pinterest.fetchAccount(account(liveToken({ ae: Date.now() - 1000 }))).catch((e) => e)
  assert.ok(error instanceof ConnectorError)
  assert.equal(error.auth, false)
  assert.equal(error.retry, true)
  assert.equal(live.calls.length, 0)
})

// ───────────── 게시 ─────────────

test('publish: 올림 보드가 없으면 만들고, 첫 줄은 제목·나머지는 설명·링크는 핀 링크로 올린다', async () => {
  fresh()
  const result = await pinterest.publish(account(liveToken()), { text: '겨울 신메뉴\n\n따뜻한 라떼 #카페', media: [image()], link: 'https://ollim.test/menu' })
  assert.deepEqual(result, { externalId: '881', url: 'https://www.pinterest.com/pin/881/' })
  assert.deepEqual(live.calls.map((c) => `${c.method} ${c.path}${c.query.bookmark ? `?${c.query.bookmark}` : ''}`), [
    'GET /v5/boards', 'GET /v5/boards?b2', 'GET /v5/boards?b3', 'POST /v5/boards', 'POST /v5/pins',
  ])
  assert.deepEqual(live.calls[3].json, { name: '올림', description: '올림에서 올린 핀', privacy: 'PUBLIC' })
  const pin = live.calls[4].json
  assert.equal(pin.board_id, '500')
  assert.equal(pin.title, '겨울 신메뉴')
  assert.equal(pin.description, '따뜻한 라떼 #카페')
  assert.equal(pin.link, 'https://ollim.test/menu')
  assert.equal(pin.alt_text, '카페 사진')
  assert.deepEqual(pin.media_source, { source_type: 'image_base64', content_type: 'image/png', data: Buffer.alloc(16, 1).toString('base64') })

  // 두 번째는 찾아 둔 보드를 바로 쓴다.
  live.calls.length = 0
  await pinterest.publish(account(liveToken()), { text: '두 번째', media: [image('image/jpeg')], link: '' })
  assert.deepEqual(live.calls.map((c) => `${c.method} ${c.path}`), ['POST /v5/pins'])
  assert.equal(live.calls[0].json.link, undefined)
  assert.equal(live.calls[0].json.description, undefined)
})

test('publish: 이미 있는 올림 보드를 쓰고, 기억한 보드가 지워졌으면 한 번 다시 찾는다', async () => {
  fresh()
  state.boards.push({ id: '333', name: ' 올림 ' })
  await pinterest.publish(account(liveToken(), { externalId: 'other-1' }), { text: '핀', media: [image()], link: '' })
  assert.ok(!live.calls.some((c) => c.method === 'POST' && c.path === '/v5/boards'))
  assert.equal(live.calls.at(-1)!.json.board_id, '333')

  state.boards = state.boards.filter((b) => b.id !== '333')
  live.calls.length = 0
  await pinterest.publish(account(liveToken(), { externalId: 'other-1' }), { text: '핀', media: [image()], link: '' })
  assert.deepEqual(live.calls.map((c) => `${c.method} ${c.path}`), [
    'POST /v5/pins', 'GET /v5/boards', 'GET /v5/boards', 'GET /v5/boards', 'POST /v5/boards', 'POST /v5/pins',
  ])
})

test('publish: 자격 증명에 board_id가 있으면 그 보드에 올린다', async () => {
  fresh()
  await pinterest.publish(account(liveToken(), { credentials: { board_id: '111' } }), { text: '여행', media: [image()], link: '' })
  assert.deepEqual(live.calls.map((c) => `${c.method} ${c.path}`), ['POST /v5/pins'])
  assert.equal(live.calls[0].json.board_id, '111')
})

test('publish: 제목이 100자를 넘으면 줄이고 설명에 문구 전체를 둔다', () => {
  const long = '가'.repeat(120)
  const { title, description } = pinTextOf(`${long}\n둘째 줄`)
  assert.equal([...title].length, 100)
  assert.ok(title.endsWith('…'))
  assert.equal(description, `${long}\n둘째 줄`)
  assert.deepEqual(pinTextOf('한 줄'), { title: '한 줄', description: '' })
  assert.equal([...pinTextOf(`제목\n${'나'.repeat(900)}`).description].length, 800)
})

test('publish: 사진이 없거나 여러 장, 동영상, 틀린 링크는 보내기 전에 막는다(다시 시도 안 함)', async () => {
  fresh()
  const ref = account(liveToken())
  const cases: [Parameters<typeof pinterest.publish>[1], RegExp][] = [
    [{ text: '사진 없음', media: [], link: '' }, /1장 있어야/],
    [{ text: '두 장', media: [image(), image()], link: '' }, /1장만/],
    [{ text: '영상', media: [{ ...image('video/mp4'), kind: 'video' }], link: '' }, /동영상/],
    [{ text: 'gif', media: [image('image/gif')], link: '' }, /JPG·PNG/],
    [{ text: '링크', media: [image()], link: 'ftp://x' }, /링크/],
  ]
  for (const [input, pattern] of cases) {
    await assert.rejects(pinterest.publish(ref, input), (error: unknown) => error instanceof ConnectorError && pattern.test(error.message) && error.retry === false)
  }
  assert.equal(live.calls.length, 0)
})

test('publish 실패: 체험 접근(403 code 29)·5xx는 다시 시도하지 않고, 한도(429)는 다시, 401은 다시 연결', async () => {
  fresh()
  const ref = account(liveToken(), { credentials: { board_id: '111' } })
  const input = { text: '핀', media: [image()], link: '' }
  const outcome = async (status: number, body: unknown) => {
    state.pinError = { status, body }
    return pinterest.publish(ref, input).then(() => null, (error) => error as ConnectorError)
  }
  const trial = (await outcome(403, { code: 29, message: 'Apps with Trial access may not create Pins in production.' }))!
  assert.equal(trial.retry, false)
  assert.equal(trial.auth, false)
  assert.match(trial.message, /체험\(Trial\)/)
  assert.match(trial.message, /sandbox:/)
  const server = (await outcome(503, { code: 0, message: 'unavailable' }))!
  assert.equal(server.retry, false)
  assert.match(server.message, /두 번 올라가지 않도록/)
  const limited = (await outcome(429, { code: 8, message: 'rate limited' }))!
  assert.equal(limited.retry, true)
  assert.match(limited.message, /한도/)
  const bad = (await outcome(400, { code: 1, message: 'Invalid image' }))!
  assert.equal(bad.retry, false)
  const auth = (await outcome(401, { code: 2, message: 'Authentication failed.' }))!
  assert.equal(auth.auth, true)
  const denied = (await outcome(403, { code: 403, message: 'PINNER_DATA_ACCESS_DENIED' }))!
  assert.equal(denied.auth, false)
  assert.match(denied.message, /비즈니스 계정/)
})

test('publish 실패: 일반 403은 계정을 오류로 바꾸지 않고(auth=false) 이유만 보이며, 권한 범위(scope) 부족만 다시 연결이다', async () => {
  fresh()
  const ref = account(liveToken(), { credentials: { board_id: '111' } })
  const input = { text: '핀', media: [image()], link: '' }
  state.pinError = { status: 403, body: { code: 3, message: 'Not permitted to access this board.' } }
  const plain = await pinterest.publish(ref, input).then(() => null, (error) => error as ConnectorError)
  assert.ok(plain instanceof ConnectorError)
  assert.equal(plain.auth, false)
  assert.equal(plain.retry, false)
  assert.match(plain.message, /Not permitted/)
  assert.doesNotMatch(plain.message, /다시 연결/)
  state.pinError = { status: 403, body: { code: 3, message: 'Missing required scope: pins:write' } }
  const scope = await pinterest.publish(ref, input).then(() => null, (error) => error as ConnectorError)
  assert.equal(scope?.auth, true)
  assert.match(scope?.message ?? '', /다시 연결/)
})

test('pinterestMediaProblem: 사진만, JPG·PNG, 20MB까지', () => {
  assert.equal(pinterestMediaProblem({ kind: 'image', mime: 'image/jpeg', size: 1000 }), null)
  assert.equal(pinterestMediaProblem({ kind: 'image', mime: 'image/png' }), null)
  assert.match(pinterestMediaProblem({ kind: 'image', mime: 'image/webp' })!, /JPG·PNG/)
  assert.match(pinterestMediaProblem({ kind: 'video', mime: 'video/mp4' })!, /동영상/)
  assert.match(pinterestMediaProblem({ kind: 'image', mime: 'image/png', size: 20 * 1024 * 1024 + 1 })!, /20MB/)
})

test('connect·reply는 지원하지 않는다고 알린다', async () => {
  await assert.rejects(pinterest.connect('x', {}), /Pinterest 로그인으로/)
  await assert.rejects(pinterest.reply(account(liveToken()), '{}', '답'), /지원하지 않습니다/)
})
