// YouTube 실제 연결: 가짜 Google 토큰 서버·YouTube API·업로드 서버를 띄워 로그인부터 게시까지 확인한다.
// 앱 라우트를 거치지 않고 provider와 connector를 직접 불러 네트워크 쪽 처리만 본다.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'
import { ConnectorError } from '../server/connectors/types.ts'
import type { LiveAccountRef } from '../server/connectors/types.ts'
import { setYouTubeTestEndpoints, youtube, youtubeMediaProblem, youtubeProvider, youtubeTextProblem } from '../server/connectors/youtube.ts'
import { socialAccessToken } from '../server/social-oauth.ts'
import type { AppConfig, SocialGrant, SocialProvider } from '../server/social-oauth.ts'
import type { Brand } from '../server/types.ts'
import { setup } from './helpers.ts'

const ORIGIN = 'https://ollim.test'
const REDIRECT = `${ORIGIN}/api/youtube/oauth/callback`
const APP: AppConfig = { appId: '123456789012-youtubetest.apps.googleusercontent.com', appSecret: 'GOCSPX-youtube-test-only', source: 'settings' }
const UPLOAD = 'https://www.googleapis.com/auth/youtube.upload'
const READONLY = 'https://www.googleapis.com/auth/youtube.readonly'
const MINUTE = 60_000
const DAY = 86_400_000
const CHANNEL = 'UCabcdefghijklmnopqrstuv'

interface Call {
  method: string
  path: string
  params: Record<string, string>
  headers: IncomingMessage['headers']
  body: Buffer
}

type Send = (status: number, body?: unknown, headers?: Record<string, string>) => void

const state = {
  /** 업로드 PUT을 어떻게 받을지: ok = 바로 끝, drop = 처음 한 번 연결 끊고 이어 받기, fail = 늘 503, slow = 300ms 뒤에야 답함 */
  upload: 'ok' as 'ok' | 'drop' | 'fail' | 'slow',
  /** 세션 열기 오류(있으면 이 상태와 이유로 거절) */
  initError: null as null | { status: number; reason: string },
  /** 세션마다 받은 바이트 */
  received: new Map<string, Buffer>(),
  sessions: 0,
  dropped: false,
  privacy: 'public',
  hiddenSubscribers: false,
  noChannel: false,
  noCustomUrl: false,
}

let google: { calls: Call[]; base: string; close: () => void }

const apiError = (status: number, reason: string, message = reason) => ({ error: { code: status, message, errors: [{ reason, domain: 'youtube', message }] } })

const VALID = new Set(['ya29.first', 'ya29.second', 'ya29.direct'])

function handle(call: Call, send: Send, res: ServerResponse) {
  const p = call.params
  // ── 토큰 서버 ──
  if (call.path === '/token') {
    if (p.client_id !== APP.appId || p.client_secret !== APP.appSecret) return send(401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' })
    if (p.grant_type === 'authorization_code') {
      if (p.redirect_uri !== REDIRECT) return send(400, { error: 'redirect_uri_mismatch' })
      const full = `${UPLOAD} ${READONLY}`
      if (p.code === 'yt-code') return send(200, { access_token: 'ya29.first', expires_in: 3599, refresh_token: '1//refresh-first', scope: full, token_type: 'Bearer' })
      if (p.code === 'yt-partial') return send(200, { access_token: 'ya29.first', expires_in: 3599, refresh_token: '1//refresh-first', scope: READONLY, token_type: 'Bearer' })
      if (p.code === 'yt-norefresh') return send(200, { access_token: 'ya29.first', expires_in: 3599, scope: full, token_type: 'Bearer' })
      if (p.code === 'yt-short') return send(200, { access_token: 'ya29.first', expires_in: 30, refresh_token: '1//refresh-first', scope: full, token_type: 'Bearer' })
      if (p.code === 'yt-timed') return send(200, { access_token: 'ya29.first', expires_in: 3599, refresh_token: '1//refresh-first', refresh_token_expires_in: 7 * 86_400, scope: full, token_type: 'Bearer' })
      return send(400, { error: 'invalid_grant', error_description: 'Malformed auth code.' })
    }
    if (p.grant_type === 'refresh_token') {
      if (p.refresh_token === '1//refresh-first') return send(200, { access_token: 'ya29.second', expires_in: 3599, scope: `${UPLOAD} ${READONLY}`, token_type: 'Bearer' })
      return send(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
    }
    return send(400, { error: 'unsupported_grant_type' })
  }

  const token = (call.headers.authorization ?? '').replace(/^Bearer /, '')
  if (!VALID.has(token)) return send(401, apiError(401, 'authError', 'Invalid Credentials'))

  // ── Data API ──
  if (call.path === '/youtube/v3/channels') {
    assert.equal(p.mine, 'true')
    assert.equal(p.part, 'snippet,statistics,contentDetails')
    if (state.noChannel) return send(200, { kind: 'youtube#channelListResponse', items: [] })
    return send(200, {
      items: [{
        id: CHANNEL,
        snippet: { title: '올림 카페', ...(!state.noCustomUrl && { customUrl: '@ollimcafe' }), thumbnails: { default: { url: 'https://yt3.test/d.jpg' }, medium: { url: 'https://yt3.test/m.jpg' } } },
        statistics: state.hiddenSubscribers ? { hiddenSubscriberCount: true, videoCount: '2' } : { subscriberCount: '1230', hiddenSubscriberCount: false, videoCount: '2' },
        contentDetails: { relatedPlaylists: { uploads: 'UUabcdefghijklmnopqrstuv' } },
      }],
    })
  }
  if (call.path === '/youtube/v3/playlistItems') {
    assert.equal(p.playlistId, 'UUabcdefghijklmnopqrstuv')
    return send(200, { items: [{ contentDetails: { videoId: 'vid1' } }, { contentDetails: { videoId: 'vid2' } }, { contentDetails: { videoId: 'vid3' } }] })
  }
  if (call.path === '/youtube/v3/videos') {
    assert.equal(p.id, 'vid1,vid2,vid3')
    return send(200, {
      items: [
        { id: 'vid1', snippet: { title: '새 메뉴', description: '새 메뉴\n딸기 라떼 나왔어요', publishedAt: '2026-12-01T10:00:00Z', thumbnails: { medium: { url: 'https://i.ytimg.test/vid1.jpg' } } }, statistics: { viewCount: '500', likeCount: '40', commentCount: '3' }, status: { uploadStatus: 'processed' } },
        { id: 'vid2', snippet: { title: '가게 소개', description: '', publishedAt: '2026-12-02T10:00:00Z' }, statistics: { viewCount: '80' }, status: { uploadStatus: 'processed' } },
        { id: 'vid3', snippet: { title: '거절된 영상' }, statistics: {}, status: { uploadStatus: 'rejected' } },
      ],
    })
  }

  // ── 업로드 ──
  if (call.path === '/upload/youtube/v3/videos' && call.method === 'POST') {
    if (state.initError) return send(state.initError.status, apiError(state.initError.status, state.initError.reason))
    state.sessions += 1
    const id = `s${state.sessions}`
    state.received.set(id, Buffer.alloc(0))
    return send(200, undefined, { location: `${google.base}/upload/session/${id}` })
  }
  const session = /^\/upload\/session\/(\w+)$/.exec(call.path)?.[1]
  if (session && call.method === 'PUT') {
    const got = state.received.get(session) ?? Buffer.alloc(0)
    const range = call.headers['content-range']
    const done = () => send(201, { id: `video-${session}`, snippet: { title: 'x' }, status: { uploadStatus: 'uploaded', privacyStatus: state.privacy } })
    if (state.upload === 'fail') return send(503, apiError(503, 'backendError'))
    if (state.upload === 'slow') {
      setTimeout(() => {
        if (!res.destroyed) send(503, apiError(503, 'backendError'))
      }, 300)
      return
    }
    // 받은 만큼 묻기
    if (range?.startsWith('bytes */')) {
      const size = Number(range.slice('bytes */'.length))
      if (got.length >= size) return done()
      return send(308, undefined, got.length ? { range: `bytes=0-${got.length - 1}` } : {})
    }
    if (state.upload === 'drop' && !state.dropped) {
      // 절반만 받고 연결을 끊는다(응답 없음).
      state.dropped = true
      state.received.set(session, call.body.subarray(0, call.body.length / 2))
      res.socket?.destroy()
      return
    }
    state.received.set(session, Buffer.concat([got, call.body]))
    return done()
  }
  return send(404, apiError(404, 'notFound', `no route ${call.method} ${call.path}`))
}

before(async () => {
  const calls: Call[] = []
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://fake')
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)
    const form = req.headers['content-type']?.includes('x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(body.toString('utf8'))) : {}
    const call: Call = { method: req.method ?? 'GET', path: url.pathname, params: { ...Object.fromEntries(url.searchParams), ...form }, headers: req.headers, body }
    calls.push(call)
    handle(call, (status, data, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(data === undefined ? '' : JSON.stringify(data))
    }, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  google = { calls, base, close: () => server.close() }
  setYouTubeTestEndpoints({ authorize: `${base}/o/oauth2/v2/auth`, token: `${base}/token`, api: base, upload: base, resumeBackoffMs: 1, resumeAttempts: 2 })
})

after(() => {
  setYouTubeTestEndpoints(null)
  google.close()
})

beforeEach(() => {
  Object.assign(state, { upload: 'ok', initError: null, sessions: 0, dropped: false, privacy: 'public', hiddenSubscribers: false, noChannel: false, noCustomUrl: false })
  state.received.clear()
  google.calls.length = 0
})

// ───────────── 도구 ─────────────

const ref = (token: string, followers = 0): LiveAccountRef => ({
  id: 1, handle: 'ollimcafe', externalId: CHANNEL, credentials: {}, followers, accessToken: async () => token,
})

const video = (size = 16, mime = 'video/mp4') => ({ kind: 'video' as const, mime, data: Buffer.alloc(size, 7), alt: '' })

async function grantOf(code = 'yt-code'): Promise<SocialGrant> {
  const grants = await youtubeProvider.exchange(APP, code, REDIRECT)
  assert.equal(grants.length, 1)
  return grants[0]
}

const bearer = (call: Call | undefined) => call?.headers.authorization

async function rejectsWith(promise: Promise<unknown>, check: (error: ConnectorError) => void) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ConnectorError, String(error))
    check(error)
    return true
  })
}

// ───────────── 로그인 ─────────────

test('인가 주소: Google 인가 화면에 오프라인 접근·동의 화면·최소 권한 두 개를 요청한다', () => {
  const url = new URL(youtubeProvider.authorizeUrl(APP, REDIRECT, 'state-123'))
  assert.equal(url.pathname, '/o/oauth2/v2/auth')
  assert.equal(url.searchParams.get('client_id'), APP.appId)
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT)
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('scope'), `${UPLOAD} ${READONLY}`)
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.equal(url.searchParams.get('prompt'), 'consent')
  assert.equal(url.searchParams.get('state'), 'state-123')
  assert.deepEqual(youtubeProvider.scope, [UPLOAD, READONLY])
  assert.equal(youtubeProvider.network, 'youtube')
  assert.equal(youtubeProvider.metaCallbacks, false)
  // 기본 주소는 진짜 Google이다.
  setYouTubeTestEndpoints(null)
  try {
    assert.ok(youtubeProvider.authorizeUrl(APP, REDIRECT, 's').startsWith('https://accounts.google.com/o/oauth2/v2/auth?'))
  } finally {
    setYouTubeTestEndpoints({ authorize: `${google.base}/o/oauth2/v2/auth`, token: `${google.base}/token`, api: google.base, upload: google.base, resumeBackoffMs: 1, resumeAttempts: 2 })
  }
})

test('앱 설정 칸: Google 클라이언트 ID·보안 비밀번호 형식을 알아본다', () => {
  assert.ok(youtubeProvider.idPattern.test(APP.appId))
  assert.ok(!youtubeProvider.idPattern.test('1234567890123'))
  assert.ok(youtubeProvider.secretPattern.test(APP.appSecret))
  assert.ok(!youtubeProvider.secretPattern.test('짧음'))
})

test('코드 교환: 토큰을 받고 내 채널을 조회해 연결할 계정 하나를 준다', async () => {
  const before = Date.now()
  const grant = await grantOf()
  const exchange = google.calls.find((c) => c.path === '/token')!
  assert.equal(exchange.method, 'POST')
  assert.deepEqual(
    [exchange.params.grant_type, exchange.params.code, exchange.params.redirect_uri, exchange.params.client_id],
    ['authorization_code', 'yt-code', REDIRECT, APP.appId],
  )
  assert.equal(bearer(google.calls.find((c) => c.path === '/youtube/v3/channels')), 'Bearer ya29.first')
  assert.equal(grant.externalId, CHANNEL)
  assert.equal(grant.handle, 'ollimcafe')
  assert.equal(grant.displayName, '올림 카페')
  assert.equal(grant.avatarUrl, 'https://yt3.test/m.jpg')
  // 계정의 끝나는 때는 접근 토큰(1시간)이 아니라 갱신 토큰 기준(6개월)이다.
  assert.ok(Math.abs((grant.expiresAt ?? 0) - (before + 180 * DAY)) < MINUTE)
  // 저장할 토큰에는 갱신 토큰이 함께 들어 있지만, 날 토큰 그대로는 아니다.
  assert.notEqual(grant.token, 'ya29.first')
  assert.ok(!grant.token.includes('refresh-first'))
  // 커넥터는 그 묶음에서 접근 토큰을 꺼내 쓴다.
  google.calls.length = 0
  await youtube.fetchAccount(ref(grant.token))
  assert.equal(bearer(google.calls[0]), 'Bearer ya29.first')
})

test('코드 교환: 시간 제한으로 허락하면 계정 끝나는 때를 그 시각으로 둔다', async () => {
  const grant = await grantOf('yt-timed')
  assert.ok(Math.abs((grant.expiresAt ?? 0) - (Date.now() + 7 * DAY)) < MINUTE)
})

test('코드 교환: 권한 일부만 허락·갱신 토큰 없음은 거절하고, 채널이 없으면 빈 목록을 준다', async () => {
  await assert.rejects(youtubeProvider.exchange(APP, 'yt-partial', REDIRECT), /일부만 허락.*youtube\.upload/)
  await assert.rejects(youtubeProvider.exchange(APP, 'yt-norefresh', REDIRECT), /갱신 토큰/)
  await assert.rejects(youtubeProvider.exchange(APP, 'bad-code', REDIRECT), (error: Error) => error.message.includes('Malformed'))
  state.noChannel = true
  assert.deepEqual(await youtubeProvider.exchange(APP, 'yt-code', REDIRECT), [])
})

test('채널 핸들: customUrl이 없으면 채널 ID를 핸들로 쓴다', async () => {
  state.noCustomUrl = true
  const grant = await grantOf()
  assert.equal(grant.handle, CHANNEL)
  assert.equal((await youtube.fetchAccount(ref('ya29.direct'))).profile.handle, CHANNEL)
})

// ───────────── 갱신 ─────────────

test('갱신: 갱신 토큰으로 새 접근 토큰을 받고, 갱신 토큰은 그대로 둔다', async () => {
  const grant = await grantOf()
  google.calls.length = 0
  const refreshed = await youtubeProvider.refresh!(APP, grant.token)
  const call = google.calls.find((c) => c.path === '/token')!
  assert.deepEqual([call.params.grant_type, call.params.refresh_token, call.params.client_id], ['refresh_token', '1//refresh-first', APP.appId])
  assert.ok(Math.abs(refreshed.expiresAt - (Date.now() + 180 * DAY)) < MINUTE)
  google.calls.length = 0
  await youtube.fetchAccount(ref(refreshed.token))
  assert.equal(bearer(google.calls[0]), 'Bearer ya29.second')
  // 갱신한 묶음으로 한 번 더 갱신해도 처음 갱신 토큰을 쓴다.
  google.calls.length = 0
  await youtubeProvider.refresh!(APP, refreshed.token)
  assert.equal(google.calls[0].params.refresh_token, '1//refresh-first')
})

test('갱신: 앱 설정이 지워졌으면 갱신하지 않고, 무효(invalid_grant)면 끝난 것으로 본다', async () => {
  const grant = await grantOf()
  await assert.rejects(youtubeProvider.refresh!(null, grant.token), /앱 설정을 지워/)
  const bogus = grant.token.slice(0, 4) + Buffer.from(JSON.stringify({ a: 'ya29.x', r: '1//revoked', e: 0 })).toString('base64url')
  const error = await youtubeProvider.refresh!(APP, bogus).catch((e: unknown) => e)
  assert.equal(youtubeProvider.isTokenInvalid(error), true)
  assert.equal(youtubeProvider.explain(error).auth, true)
  assert.equal(youtubeProvider.isTokenInvalid(new Error('네트워크')), false)
  // 저장된 값이 묶음이 아니어도 무효로 본다(다시 연결).
  assert.equal(youtubeProvider.isTokenInvalid(await youtubeProvider.refresh!(APP, 'plain-token').catch((e: unknown) => e)), true)
})

test('공통 흐름(socialAccessToken): 발급 30분이 지나면 쓸 때 갱신하고, 갱신 토큰이 무효면 다시 연결로 바꾼다', async () => {
  const e = await setup({ baseUrl: ORIGIN })
  try {
    const provider = youtubeProvider as unknown as SocialProvider
    e.ctx.db.setSetting('youtube_app_id', APP.appId)
    e.ctx.db.setSetting('youtube_app_secret', e.ctx.secrets.encryptJson(APP.appSecret))
    const brand = (await e.call<Brand[]>('GET', '/api/brands')).data[0]
    const grant = await grantOf()
    const insert = (issuedAgo: number, token = grant.token, handle = `yt-${issuedAgo}`) => e.ctx.db.run(
      `INSERT INTO accounts (brand_id, network, mode, handle, display_name, external_id, credentials, auth, auth_expires_at, created_at)
       VALUES (?, 'youtube', 'live', ?, '올림 카페', ?, ?, 'oauth', ?, ?)`,
      brand.id, handle, `${CHANNEL}-${issuedAgo}`, e.ctx.secrets.encryptJson({ auth: 'oauth', token, user_id: CHANNEL, issued_at: String(Date.now() - issuedAgo) }),
      grant.expiresAt, Date.now(),
    ).lastId

    // 발급 10분: 갱신하지 않고 그대로 쓴다.
    const fresh = insert(10 * MINUTE)
    google.calls.length = 0
    assert.equal(await socialAccessToken(e.ctx, provider, fresh), grant.token)
    assert.equal(google.calls.length, 0)

    // 발급 40분(접근 토큰 1시간짜리): 쓸 때 갱신하고 저장한다.
    const old = insert(40 * MINUTE)
    const token = await socialAccessToken(e.ctx, provider, old)
    assert.notEqual(token, grant.token)
    const saved = e.ctx.secrets.decryptJson<Record<string, string>>(e.ctx.db.value<string>('SELECT credentials FROM accounts WHERE id = ?', old)!)!
    assert.equal(saved.token, token)
    assert.ok(Date.now() - Number(saved.issued_at) < MINUTE)
    google.calls.length = 0
    await youtube.fetchAccount(ref(token))
    assert.equal(bearer(google.calls[0]), 'Bearer ya29.second')

    // 한 시간이 지나도(접근 토큰은 끝났어도) 계정은 끝나지 않고 갱신된다.
    const idle = insert(3 * 60 * MINUTE)
    assert.notEqual(await socialAccessToken(e.ctx, provider, idle), grant.token)

    // 갱신 토큰이 무효면 '다시 연결' 오류가 된다.
    const revoked = 'yt1.' + Buffer.from(JSON.stringify({ a: 'ya29.x', r: '1//revoked', e: Date.now() - MINUTE })).toString('base64url')
    const dead = insert(2 * 60 * MINUTE, revoked, 'yt-dead')
    await rejectsWith(socialAccessToken(e.ctx, provider, dead), (error) => {
      assert.equal(error.auth, true)
      assert.match(error.message, /YouTube 로그인이 끝났습니다/)
    })
  } finally {
    e.close()
  }
})

test('끝난 접근 토큰 묶음이 오면(갱신이 잠깐 실패) YouTube에 보내지 않고 다시 시도할 오류로 멈춘다', async () => {
  const grant = await grantOf('yt-short')
  google.calls.length = 0
  await rejectsWith(youtube.fetchAccount(ref(grant.token)), (error) => {
    assert.equal(error.auth, false)
    assert.equal(error.retry, true)
    assert.match(error.message, /접근 토큰을 새로 받지 못했습니다/)
  })
  assert.equal(google.calls.length, 0)
})

// ───────────── 지표 ─────────────

test('fetchAccount: 채널 정보와 최근 업로드 영상의 조회·좋아요·댓글을 받는다', async () => {
  const { profile, posts, inbox } = await youtube.fetchAccount(ref('ya29.direct', 99))
  assert.deepEqual(profile, {
    externalId: CHANNEL, handle: 'ollimcafe', displayName: '올림 카페', avatarUrl: 'https://yt3.test/m.jpg', followers: 1230, following: 0, postsCount: 2,
  })
  assert.deepEqual(inbox, [])
  // 거절된 영상(vid3)은 뺀다.
  assert.deepEqual(posts.map((p) => [p.externalId, p.kind, p.videoViews, p.impressions, p.likes, p.comments]), [['vid1', 'video', 500, 500, 40, 3], ['vid2', 'video', 80, 80, 0, 0]])
  assert.equal(posts[0].url, 'https://www.youtube.com/watch?v=vid1')
  assert.equal(posts[0].text, '새 메뉴\n딸기 라떼 나왔어요')
  assert.equal(posts[1].text, '가게 소개')
  assert.equal(posts[0].thumbnail, 'https://i.ytimg.test/vid1.jpg')
  assert.equal(posts[0].publishedAt, Date.parse('2026-12-01T10:00:00Z'))
  assert.deepEqual(google.calls.map((c) => c.path), ['/youtube/v3/channels', '/youtube/v3/playlistItems', '/youtube/v3/videos'])

  // 구독자 수를 숨긴 채널은 저장된 값을 그대로 둔다.
  state.hiddenSubscribers = true
  assert.equal((await youtube.fetchAccount(ref('ya29.direct', 99))).profile.followers, 99)
})

test('토큰 무효(401): 지표·게시 모두 다시 연결 오류가 된다', async () => {
  await rejectsWith(youtube.fetchAccount(ref('ya29.dead')), (error) => {
    assert.equal(error.auth, true)
    assert.match(error.message, /다시 연결/)
  })
  await rejectsWith(youtube.publish(ref('ya29.dead'), { text: '제목', media: [video()], link: '' }), (error) => assert.equal(error.auth, true))
  // 토큰이 아예 없는 계정
  await rejectsWith(youtube.fetchAccount({ id: 1, handle: 'x', externalId: CHANNEL, credentials: {} }), (error) => assert.equal(error.auth, true))
})

// ───────────── 게시 ─────────────

test('게시: 재개 가능 업로드로 세션을 열고(POST) 파일을 보낸다(PUT). 제목은 첫 줄, 설명은 전체 문구와 링크', async () => {
  const text = '  \n딸기 라떼 [신메뉴] 출시!\n오늘부터 판매합니다 #카페'
  const result = await youtube.publish(ref('ya29.direct'), { text, media: [video(16)], link: 'https://ollim.test/menu' })
  assert.deepEqual(result, { externalId: 'video-s1', url: 'https://www.youtube.com/watch?v=video-s1' })
  assert.deepEqual(google.calls.map((c) => `${c.method} ${c.path}`), ['POST /upload/youtube/v3/videos', 'PUT /upload/session/s1'])
  const [init, put] = google.calls
  assert.equal(init.params.uploadType, 'resumable')
  assert.equal(init.params.part, 'snippet,status')
  assert.equal(init.headers['x-upload-content-length'], '16')
  assert.equal(init.headers['x-upload-content-type'], 'video/mp4')
  assert.match(String(init.headers['content-type']), /^application\/json/)
  assert.equal(bearer(init), 'Bearer ya29.direct')
  const body = JSON.parse(init.body.toString('utf8'))
  assert.equal(body.snippet.title, '딸기 라떼 [신메뉴] 출시!')
  assert.equal(body.snippet.description, '딸기 라떼 [신메뉴] 출시!\n오늘부터 판매합니다 #카페\n\nhttps://ollim.test/menu')
  assert.deepEqual(body.status, { privacyStatus: 'public', selfDeclaredMadeForKids: false })
  assert.equal(bearer(put), 'Bearer ya29.direct')
  assert.equal(put.headers['content-type'], 'video/mp4')
  assert.equal(put.body.length, 16)
  assert.equal(put.headers['content-range'], undefined)
})

test('제목·설명 검사: 자르거나 글자를 바꾸지 않고, 규칙에 어긋나면 요청 전에 막는다', async () => {
  // 100자(이모지도 한 글자)까지는 그대로 올린다.
  const title = '가'.repeat(98) + '😀😀'
  assert.equal(youtubeTextProblem(`${title}\n본문`), null)
  await youtube.publish(ref('ya29.direct'), { text: `${title}\n본문`, media: [video()], link: '' })
  assert.equal(JSON.parse(google.calls[0].body.toString('utf8')).snippet.title, title)

  assert.match(youtubeTextProblem('가'.repeat(101)) ?? '', /100자까지.*101자/)
  assert.match(youtubeTextProblem('제목 <b>강조</b>') ?? '', /< >/)
  assert.match(youtubeTextProblem('제목', 'https://x.test/?a=<1>') ?? '', /< >/)
  assert.match(youtubeTextProblem(`제목\n${'나'.repeat(4990)}`, 'https://ollim.test/long') ?? '', /5,000바이트까지/)
  assert.match(youtubeTextProblem(' \n\n') ?? '', /제목이 없습니다/)

  google.calls.length = 0
  await rejectsWith(youtube.publish(ref('ya29.direct'), { text: '가'.repeat(101), media: [video()], link: '' }), (error) => assert.equal(error.retry, false))
  await rejectsWith(youtube.publish(ref('ya29.direct'), { text: '<제목>', media: [video()], link: '' }), (error) => assert.match(error.message, /< >/))
  assert.equal(google.calls.length, 0)
})

test('설명 한도는 글자가 아니라 UTF-8 5,000바이트다: 한글 1,700자 설명은 막고 바이트 수를 알려 준다', async () => {
  // 한글 1,700자 = 5,100바이트(글자 수로는 5,000자 안쪽이지만 YouTube가 받지 않는다)
  const long = `제목\n${'가'.repeat(1700)}`
  const problem = youtubeTextProblem(long) ?? ''
  assert.match(problem, /5,000바이트까지/)
  assert.match(problem, /5,107바이트/)
  assert.match(problem, /한글은 한 글자가 3바이트/)
  // 1,600자(4,800바이트 남짓)는 괜찮고, 영문은 5,000자까지 된다.
  assert.equal(youtubeTextProblem(`제목\n${'가'.repeat(1600)}`), null)
  assert.equal(youtubeTextProblem(`T\n${'a'.repeat(4998)}`), null)
  assert.match(youtubeTextProblem(`T\n${'a'.repeat(4999)}`) ?? '', /5,001바이트/)
  // 제목 100자는 글자 기준 그대로다(한글 100자 = 300바이트여도 된다).
  assert.equal(youtubeTextProblem(`${'가'.repeat(100)}\n본문`), null)
  google.calls.length = 0
  await rejectsWith(youtube.publish(ref('ya29.direct'), { text: long, media: [video()], link: '' }), (error) => assert.equal(error.retry, false))
  assert.equal(google.calls.length, 0)
})

test('게시: 이어 올리기 전에는 접근 토큰을 다시 받아 쓴다(긴 업로드 중 만료 방지)', async () => {
  state.upload = 'drop'
  const tokens = ['ya29.direct', 'ya29.second']
  let asked = 0
  const account: LiveAccountRef = { ...ref('ya29.direct'), accessToken: async () => tokens[Math.min(asked++, tokens.length - 1)] }
  const result = await youtube.publish(account, { text: '이어 올리기', media: [video(16)], link: '' })
  assert.equal(result.externalId, 'video-s1')
  assert.equal(asked, 2)
  const puts = google.calls.filter((c) => c.method === 'PUT')
  assert.deepEqual(puts.map((c) => bearer(c)), ['Bearer ya29.direct', 'Bearer ya29.second', 'Bearer ya29.second'])

  // 다시 받기가 실패하면 쓰던 토큰으로 이어 간다.
  Object.assign(state, { dropped: false, sessions: 0 })
  google.calls.length = 0
  let calls = 0
  const flaky: LiveAccountRef = {
    ...ref('ya29.direct'),
    accessToken: async () => {
      calls += 1
      if (calls > 1) throw new ConnectorError('Google 토큰 서버에 닿지 못했습니다.')
      return 'ya29.direct'
    },
  }
  assert.equal((await youtube.publish(flaky, { text: '이어 올리기', media: [video(16)], link: '' })).externalId, 'video-s1')
  assert.ok(google.calls.filter((c) => c.method === 'PUT').every((c) => bearer(c) === 'Bearer ya29.direct'))
})

test('게시: 전체 마감 시각(publishBudgetMs)을 넘기면 이어 올리기를 멈추고 다시 시도하지 않는다(retry=false)', async () => {
  state.upload = 'slow'
  setYouTubeTestEndpoints({ token: `${google.base}/token`, api: google.base, upload: google.base, resumeBackoffMs: 1, resumeAttempts: 20, publishBudgetMs: 150 })
  const started = Date.now()
  try {
    await rejectsWith(youtube.publish(ref('ya29.direct'), { text: '느린 업로드', media: [video()], link: '' }), (error) => {
      assert.equal(error.retry, false)
      assert.equal(error.auth, false)
      assert.match(error.message, /정한 시간/)
      assert.match(error.message, /두 번 올라가지 않도록/)
    })
  } finally {
    setYouTubeTestEndpoints({ authorize: `${google.base}/o/oauth2/v2/auth`, token: `${google.base}/token`, api: google.base, upload: google.base, resumeBackoffMs: 1, resumeAttempts: 2 })
  }
  // 이어 올리기를 20번까지 허락했어도 마감 시각에 멈춘다(300ms 걸리는 PUT 하나도 끝까지 기다리지 않는다).
  assert.ok(Date.now() - started < 1000, `${Date.now() - started}ms`)
  assert.equal(state.sessions, 1)
})

test('게시: 업로드 중 연결이 끊기면 같은 세션에 받은 만큼을 묻고 나머지만 이어 보낸다', async () => {
  state.upload = 'drop'
  const result = await youtube.publish(ref('ya29.direct'), { text: '이어 올리기', media: [video(16)], link: '' })
  assert.equal(result.externalId, 'video-s1')
  assert.equal(state.sessions, 1)
  const puts = google.calls.filter((c) => c.method === 'PUT')
  assert.deepEqual(puts.map((c) => [c.headers['content-range'] ?? '', c.body.length]), [['', 16], ['bytes */16', 0], ['bytes 8-15/16', 8]])
  assert.equal(state.received.get('s1')?.length, 16)
})

test('게시: 끝까지 답을 못 받으면 다시 시도하지 않는 오류(retry=false)로 멈추고 세션은 하나만 연다', async () => {
  state.upload = 'fail'
  await rejectsWith(youtube.publish(ref('ya29.direct'), { text: '실패', media: [video()], link: '' }), (error) => {
    assert.equal(error.retry, false)
    assert.equal(error.auth, false)
    assert.match(error.message, /두 번 올라가지 않도록/)
  })
  assert.equal(state.sessions, 1)
  assert.equal(google.calls.filter((c) => c.method === 'POST').length, 1)
})

test('게시: 세션을 열 때 요청 문제(4xx)는 멈추고, 할당량·잠깐 오류는 다시 시도하게 둔다', async () => {
  state.initError = { status: 400, reason: 'invalidTitle' }
  await rejectsWith(youtube.publish(ref('ya29.direct'), { text: '제목', media: [video()], link: '' }), (error) => {
    assert.equal(error.retry, false)
    assert.match(error.message, /제목/)
  })
  assert.equal(google.calls.filter((c) => c.method === 'PUT').length, 0)

  state.initError = { status: 403, reason: 'quotaExceeded' }
  await rejectsWith(youtube.publish(ref('ya29.direct'), { text: '제목', media: [video()], link: '' }), (error) => {
    assert.equal(error.retry, true)
    assert.match(error.message, /할당량/)
  })

  state.initError = { status: 503, reason: 'backendError' }
  await rejectsWith(youtube.publish(ref('ya29.direct'), { text: '제목', media: [video()], link: '' }), (error) => assert.equal(error.retry, true))

  state.initError = { status: 403, reason: 'insufficientPermissions' }
  await rejectsWith(youtube.publish(ref('ya29.direct'), { text: '제목', media: [video()], link: '' }), (error) => assert.equal(error.auth, true))
})

test('게시: 응답이 비공개로 와도 올라간 것은 성공으로 친다', async () => {
  state.privacy = 'private'
  const warn = console.warn
  const warnings: string[] = []
  console.warn = (message: string) => warnings.push(message)
  try {
    const result = await youtube.publish(ref('ya29.direct'), { text: '비공개', media: [video()], link: '' })
    assert.equal(result.externalId, 'video-s1')
    assert.match(warnings.join(''), /private/)
  } finally {
    console.warn = warn
  }
})

test('게시: 동영상 1개만 받는다. 사진·여러 개·제목 없음은 요청 전에 막는다', async () => {
  const photo = { kind: 'image' as const, mime: 'image/jpeg', data: Buffer.alloc(4), alt: '' }
  await assert.rejects(youtube.publish(ref('ya29.direct'), { text: '사진', media: [photo], link: '' }), /동영상만/)
  await assert.rejects(youtube.publish(ref('ya29.direct'), { text: '둘', media: [video(), video()], link: '' }), /한 개만/)
  await assert.rejects(youtube.publish(ref('ya29.direct'), { text: '없음', media: [], link: '' }), /한 개만/)
  await assert.rejects(youtube.publish(ref('ya29.direct'), { text: '  \n ', media: [video()], link: '' }), /제목/)
  assert.equal(google.calls.length, 0)
})

test('youtubeMediaProblem: 동영상 형식만 받고 사진·빈 파일은 막는다', () => {
  assert.equal(youtubeMediaProblem({ kind: 'video', mime: 'video/mp4' }), null)
  assert.equal(youtubeMediaProblem({ kind: 'video', mime: 'video/quicktime', size: 50 * 1024 * 1024 }), null)
  assert.equal(youtubeMediaProblem({ kind: 'video', mime: 'video/webm' }), null)
  assert.match(youtubeMediaProblem({ kind: 'image', mime: 'image/jpeg' }) ?? '', /동영상만/)
  assert.match(youtubeMediaProblem({ kind: 'video', mime: 'image/gif' }) ?? '', /동영상 파일/)
  assert.match(youtubeMediaProblem({ kind: 'video', mime: 'video/mp4', size: 0 }) ?? '', /빈/)
})

test('답장은 지원하지 않는다', async () => {
  await assert.rejects(youtube.reply(ref('ya29.direct'), '{}', '고마워요'), /지원하지 않습니다/)
  await assert.rejects(youtube.connect('x', {}), /Google 로그인/)
})

test('연결 해제: 갱신 토큰을 주소가 아니라 form 본문(token=…)에 담아 Google에 취소를 요청한다', async () => {
  const seen: string[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    seen.push(`${req.method} ${req.url} ${req.headers['content-type']} ${Buffer.concat(chunks).toString('utf8')}`)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  setYouTubeTestEndpoints({ revoke: `${base}/revoke` })
  try {
    const bundle = 'yt1.' + Buffer.from(JSON.stringify({ a: 'access-1', r: 'refresh-1', e: Date.now() + 60_000 })).toString('base64url')
    await youtubeProvider.revoke!(bundle)
    assert.deepEqual(seen, ['POST /revoke application/x-www-form-urlencoded token=refresh-1'])
  } finally {
    setYouTubeTestEndpoints(null)
    server.close()
  }
})
