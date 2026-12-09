// TikTok 실제 연결: 가짜 TikTok 서버로 로그인 주소, 코드 → 토큰, 갱신(회전하는 갱신 토큰), 지표, 직접 게시(크리에이터 정보 → 시작 → 업로드 → 상태)를 확인한다.
// 앱 라우트를 거치지 않고 provider와 connector를 직접 불러 네트워크 쪽 처리만 본다.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import {
  chunkPlan, choosePrivacy, mp4DurationSec, packTikTokToken, quoteBigIds, setTikTokTestEndpoints, tiktok, tiktokMediaProblem, tiktokProvider, TikTokApiError, unpackTikTokToken,
} from '../server/connectors/tiktok.ts'
import type { TikTokPublishResult } from '../server/connectors/tiktok.ts'
import { ConnectorError } from '../server/connectors/types.ts'
import type { LiveAccountRef, PublishMedia } from '../server/connectors/types.ts'
import type { AccountRow } from '../server/domain.ts'
import { socialAccessToken } from '../server/social-oauth.ts'
import type { AppConfig } from '../server/social-oauth.ts'
import { setup } from './helpers.ts'

const ORIGIN = 'https://ollim.test'
const REDIRECT = `${ORIGIN}/api/tiktok/oauth/callback`
const CLIENT_KEY = 'awabc123def456gh'
const CLIENT_SECRET = 'Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe'
const APP: AppConfig = { appId: CLIENT_KEY, appSecret: CLIENT_SECRET, source: 'settings' }
const DAY = 86_400_000
const ALL_SCOPES = 'user.info.basic,user.info.stats,video.list,video.publish'

interface Call {
  method: string
  path: string
  query: Record<string, string>
  form: Record<string, string>
  json: any
  headers: IncomingMessage['headers']
  raw: Buffer
}

// ───────────── 가짜 TikTok ─────────────

const state = {
  /** 쓸 수 있는 접근 토큰 */
  live: new Set(['act.1']),
  /** 지금 쓸 수 있는 갱신 토큰(하나뿐: 갱신하면 바뀐다) */
  refresh: 'rft.1',
  refreshCount: 0,
  privacy: ['FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
  maxDuration: 600,
  /** 시작(init) 때 돌려줄 오류 코드 */
  initError: '' as string,
  /** 마지막 조각에 돌려줄 HTTP 상태 */
  uploadStatus: 201,
  /** 상태 조회에서 끝낼 모습 */
  finish: { status: 'PUBLISH_COMPLETE', fail_reason: '' },
  publish: 0,
  checks: new Map<string, number>(),
  /** 상태 조회가 끝나지 않고 늘 '처리 중'이다 */
  neverFinish: false,
}

let server: { calls: Call[]; base: string; close: () => void }

const ok = { code: 'ok', message: '', log_id: 'log-ok' }
const invalidToken = { error: { code: 'access_token_invalid', message: 'The access token is invalid or not found in the request.', log_id: 'log-401' } }

before(async () => {
  const calls: Call[] = []
  const http = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://fake')
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks)
    const type = req.headers['content-type'] ?? ''
    const form = type.includes('x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(raw.toString('utf8'))) : {}
    let json: any = null
    if (type.includes('application/json')) json = JSON.parse(raw.toString('utf8') || 'null')
    const call: Call = { method: req.method ?? 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams), form, json, headers: req.headers, raw }
    calls.push(call)
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(body === undefined ? '' : JSON.stringify(body))
    }

    if (call.path === '/v2/oauth/token/' && call.method === 'POST') {
      if (form.client_key !== CLIENT_KEY || form.client_secret !== CLIENT_SECRET) return send(401, { error: 'invalid_client', error_description: 'Client key or secret is incorrect.', log_id: 'log-c' })
      if (form.grant_type === 'authorization_code') {
        if (form.redirect_uri !== REDIRECT) return send(400, { error: 'invalid_request', error_description: 'Redirect_uri is not matched with the uri when requesting code.', log_id: 'log-r' })
        if (form.code === 'tt-code') {
          return send(200, { access_token: 'act.1', expires_in: 86400, open_id: 'open-1', refresh_token: 'rft.1', refresh_expires_in: 31536000, scope: ALL_SCOPES, token_type: 'Bearer' })
        }
        if (form.code === 'tt-basic') {
          state.live.add('act.basic')
          return send(200, { access_token: 'act.basic', expires_in: 7200, open_id: 'open-2', refresh_token: 'rft.basic', refresh_expires_in: 15552000, scope: 'user.info.basic', token_type: 'Bearer' })
        }
        return send(400, { error: 'invalid_grant', error_description: 'Authorization code is expired.', log_id: 'log-g' })
      }
      if (form.grant_type === 'refresh_token') {
        if (form.refresh_token !== state.refresh) return send(400, { error: 'invalid_grant', error_description: 'Refresh token is invalid or expired.', log_id: 'log-g2' })
        state.refreshCount += 1
        const access = `act.r${state.refreshCount}`
        state.refresh = `rft.r${state.refreshCount}`
        state.live.add(access)
        return send(200, { access_token: access, expires_in: 86400, open_id: 'open-1', refresh_token: state.refresh, refresh_expires_in: 31536000, scope: ALL_SCOPES, token_type: 'Bearer' })
      }
      return send(400, { error: 'unsupported_grant_type', error_description: 'bad grant', log_id: 'log-u' })
    }

    // 업로드 주소(PUT)는 토큰 없이 주소만으로 받는다.
    if (call.path.startsWith('/upload/') && call.method === 'PUT') {
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers['content-range'] ?? ''))
      if (!match || Number(match[2]) - Number(match[1]) + 1 !== raw.length) return send(400, undefined)
      return send(Number(match[2]) + 1 === Number(match[3]) ? state.uploadStatus : 206, undefined)
    }

    const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
    if (!state.live.has(token)) return send(401, invalidToken)

    if (call.path === '/v2/user/info/' && call.method === 'GET') {
      const fields = (call.query.fields ?? '').split(',')
      // act.basic 계정은 union_id를 주지 않는다(open_id로 대신하는지 보려고).
      const all: Record<string, unknown> = {
        open_id: token === 'act.basic' ? 'open-2' : 'open-1', ...(token !== 'act.basic' && { union_id: 'union-1' }), avatar_url: 'https://p16.tiktokcdn.test/a.jpeg', display_name: '모락 카페',
        follower_count: 8410, following_count: 12, likes_count: 9000, video_count: 31,
      }
      if (token === 'act.basic' && fields.some((f) => f.endsWith('_count'))) {
        return send(400, { error: { code: 'scope_permission_missed', message: 'follower_count needs user.info.stats', log_id: 'log-s' } })
      }
      return send(200, { data: { user: Object.fromEntries(fields.filter((f) => f in all).map((f) => [f, all[f]])) }, error: ok })
    }
    if (call.path === '/v2/post/publish/creator_info/query/' && call.method === 'POST') {
      return send(200, {
        data: {
          creator_avatar_url: 'https://p16.tiktokcdn.test/a.jpeg', creator_username: 'morak.cafe', creator_nickname: '모락 카페',
          privacy_level_options: state.privacy, comment_disabled: false, duet_disabled: true, stitch_disabled: false, max_video_post_duration_sec: state.maxDuration,
        },
        error: ok,
      })
    }
    if (call.path === '/v2/video/list/' && call.method === 'POST') {
      return send(200, {
        data: {
          videos: [
            { id: '7300000000000000011', create_time: 1764583200, cover_image_url: 'https://p16.tiktokcdn.test/c1.jpeg', share_url: 'https://www.tiktok.com/@morak.cafe/video/7300000000000000011', video_description: '라떼 아트 #카페', duration: 15, like_count: 120, comment_count: 8, share_count: 5, view_count: 3400 },
            { id: '7300000000000000012', create_time: 1764669600, title: '원두 소개', like_count: 40, comment_count: 1, share_count: 0, view_count: 900 },
          ],
          cursor: 1764583200000,
          has_more: false,
        },
        error: ok,
      })
    }
    if (call.path === '/v2/post/publish/video/init/' && call.method === 'POST') {
      if (state.initError) return send(403, { error: { code: state.initError, message: 'blocked', log_id: 'log-i' } })
      state.publish += 1
      const id = `v_pub_file~v2-1.${state.publish}`
      return send(200, { data: { publish_id: id, upload_url: `${server.base}/upload/${state.publish}?upload_token=t${state.publish}` }, error: ok })
    }
    if (call.path === '/v2/post/publish/status/fetch/' && call.method === 'POST') {
      const id = String(call.json?.publish_id ?? '')
      const seen = (state.checks.get(id) ?? 0) + 1
      state.checks.set(id, seen)
      if (seen === 1 || state.neverFinish) return send(200, { data: { status: 'PROCESSING_UPLOAD', uploaded_bytes: 10 }, error: ok })
      const isPublic = state.privacy.includes('PUBLIC_TO_EVERYONE')
      // 공개 게시는 검토가 끝난 뒤(세 번째 조회)에야 영상 번호가 나온다.
      // TikTok은 영상 번호를 int64 숫자로 보낸다(JS 숫자로는 끝자리가 바뀌는 크기). 원문 그대로 보낸다.
      const ids = isPublic && seen >= 3 ? '[7300000000000000099]' : '[]'
      const body = JSON.stringify({ data: { status: state.finish.status, ...(state.finish.fail_reason && { fail_reason: state.finish.fail_reason }), publicaly_available_post_id: '@IDS@' }, error: ok })
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(body.replace('"@IDS@"', ids))
    }
    return send(404, { error: { code: 'not_found', message: `no route ${call.path}`, log_id: 'log-404' } })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  server = { calls, base: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, close: () => http.close() }
  setTikTokTestEndpoints({ authorize: `${server.base}/v2/auth/authorize/`, api: server.base, pollMs: 5, waitMs: 2000, postIdWaitMs: 500 })
})

after(() => {
  setTikTokTestEndpoints(null)
  server.close()
})

// ───────────── 도구 ─────────────

const callsTo = (path: string) => server.calls.filter((c) => c.path === path)

function refOf(token: string, extra: Partial<LiveAccountRef> = {}): LiveAccountRef {
  return { id: 1, handle: 'morak.cafe', externalId: 'open-1', credentials: { scope: ALL_SCOPES }, followers: 0, accessToken: async () => token, ...extra }
}

const liveToken = (access = 'act.1') => packTikTokToken(access, 'rft.unused', Date.now() + DAY)

/** 길이(초)가 적힌 mvhd 상자가 든 가짜 MP4 */
function fakeMp4(seconds: number, extra = 64): Buffer {
  const box = Buffer.alloc(108)
  box.writeUInt32BE(108, 0)
  box.write('mvhd', 4, 'latin1')
  box.writeUInt32BE(1000, 20) // timescale
  box.writeUInt32BE(Math.round(seconds * 1000), 24) // duration
  return Buffer.concat([Buffer.from('\0\0\0\x18ftypisom\0\0\0\0isommp41', 'latin1'), box, Buffer.alloc(extra, 7)])
}

const video = (data = fakeMp4(20), mime = 'video/mp4'): PublishMedia => ({ kind: 'video', mime, data, alt: '', url: `${ORIGIN}/media/v.mp4` })

async function rejectsWith(promise: Promise<unknown>, check: (error: ConnectorError) => void) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ConnectorError, String(error))
    check(error)
    return true
  })
}

// ───────────── 로그인 ─────────────

test('로그인 주소: client_key·쉼표로 이은 권한·code·돌아올 주소·state를 넣고 PKCE는 넣지 않는다', () => {
  const url = new URL(tiktokProvider.authorizeUrl(APP, REDIRECT, 'state-123'))
  assert.equal(url.pathname, '/v2/auth/authorize/')
  assert.equal(url.searchParams.get('client_key'), CLIENT_KEY)
  assert.equal(url.searchParams.get('client_id'), null)
  assert.equal(url.searchParams.get('scope'), 'user.info.basic,user.info.stats,video.list,video.publish')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT)
  assert.equal(url.searchParams.get('state'), 'state-123')
  assert.equal(url.searchParams.get('code_challenge'), null)
  // 실제 주소는 www.tiktok.com이다.
  setTikTokTestEndpoints(null)
  try {
    assert.equal(new URL(tiktokProvider.authorizeUrl(APP, REDIRECT, 's')).origin + new URL(tiktokProvider.authorizeUrl(APP, REDIRECT, 's')).pathname, 'https://www.tiktok.com/v2/auth/authorize/')
  } finally {
    setTikTokTestEndpoints({ authorize: `${server.base}/v2/auth/authorize/`, api: server.base, pollMs: 5, waitMs: 2000, postIdWaitMs: 500 })
  }
})

test('앱 설정 칸: Client key·Client secret 모양을 확인한다', () => {
  assert.equal(tiktokProvider.network, 'tiktok')
  assert.ok(tiktokProvider.idPattern.test(CLIENT_KEY))
  assert.ok(tiktokProvider.idPattern.test('sbawxyz0123456789a'))
  assert.ok(!tiktokProvider.idPattern.test('aw key with space'))
  assert.ok(!tiktokProvider.idPattern.test('short'))
  assert.ok(tiktokProvider.secretPattern.test(CLIENT_SECRET))
  assert.ok(!tiktokProvider.secretPattern.test('비밀번호비밀번호비밀번호비밀번호'))
  assert.equal(tiktokProvider.metaCallbacks, false)
})

test('코드 → 토큰: 접근 토큰·갱신 토큰을 묶어 두고, 계정 끝나는 때는 갱신 토큰 기준이며 핸들은 creator_info의 사용자 이름이다', async () => {
  server.calls.length = 0
  const [grant, ...rest] = await tiktokProvider.exchange(APP, 'tt-code', REDIRECT)
  assert.equal(rest.length, 0)
  const tokenCall = callsTo('/v2/oauth/token/')[0]
  assert.match(String(tokenCall.headers['content-type']), /x-www-form-urlencoded/)
  assert.deepEqual(tokenCall.form, { client_key: CLIENT_KEY, client_secret: CLIENT_SECRET, code: 'tt-code', grant_type: 'authorization_code', redirect_uri: REDIRECT })
  // 고유값은 앱마다 다른 open_id가 아니라 개발자 단위로 같은 union_id다. open_id는 자격 증명에 따로 둔다.
  assert.equal(grant.externalId, 'union-1')
  assert.equal(grant.handle, 'morak.cafe')
  assert.equal(grant.displayName, '모락 카페')
  assert.equal(grant.avatarUrl, 'https://p16.tiktokcdn.test/a.jpeg')
  assert.deepEqual(grant.extra, { open_id: 'open-1', scope: ALL_SCOPES })
  assert.ok(Math.abs((grant.expiresAt ?? 0) - (Date.now() + 365 * DAY)) < 60_000)
  const bundle = unpackTikTokToken(grant.token)
  assert.equal(bundle.a, 'act.1')
  assert.equal(bundle.r, 'rft.1')
  assert.ok(Math.abs(bundle.ae - (Date.now() + DAY)) < 60_000)
  // 갱신을 건너뛸 때 돌려주려고 계정이 끝나는 때도 묶음에 적어 둔다.
  assert.equal(bundle.re, grant.expiresAt)
  // 사용자 정보는 허락한 권한의 칸만 달라고 한다.
  const fields = callsTo('/v2/user/info/')[0].query.fields.split(',')
  assert.ok(fields.includes('follower_count') && fields.includes('open_id') && fields.includes('union_id') && !fields.includes('username'))
})

test('union_id: sandbox 앱에서 실서비스 앱으로 키를 바꿔 open_id가 달라져도 같은 계정으로 다시 연결된다', async () => {
  const e = await setup({ baseUrl: ORIGIN })
  try {
    const { finishSocialOAuth, saveSocialConfig, startSocialOAuth } = await import('../server/social-oauth.ts')
    saveSocialConfig(e.ctx, tiktokProvider, { app_id: CLIENT_KEY, app_secret: CLIENT_SECRET }, '테스트')
    const brandId = e.ctx.db.value<number>('SELECT id FROM brands ORDER BY id LIMIT 1')!
    const userId = e.ctx.db.value<number>('SELECT owner_id FROM brands WHERE id = ?', brandId)!
    // sandbox 앱으로 연결했던 계정: open_id는 그 앱의 값(open-sandbox)이지만 고유값은 union_id다.
    const id = e.ctx.db.run(
      `INSERT INTO accounts (brand_id, network, mode, handle, display_name, avatar_url, external_id, credentials, followers, auth, auth_expires_at, created_at)
       VALUES (?, 'tiktok', 'live', 'morak.cafe', '모락 카페', '', 'union-1', ?, 0, 'oauth', ?, ?)`,
      brandId, e.ctx.secrets.encryptJson({ auth: 'oauth', token: liveToken(), user_id: 'union-1', open_id: 'open-sandbox' }), Date.now() + 300 * DAY, Date.now(),
    ).lastId
    const url = new URL(startSocialOAuth(e.ctx, tiktokProvider, userId, { brand_id: brandId, account_id: id }))
    const result = await finishSocialOAuth(e.ctx, tiktokProvider, new URLSearchParams({ state: url.searchParams.get('state')!, code: 'tt-code' }), userId)
    assert.deepEqual(result, { ok: true, outcome: 'reconnected', accountIds: [id], brandId })
    const saved = e.ctx.secrets.decryptJson<Record<string, string>>(e.ctx.db.value<string>('SELECT credentials FROM accounts WHERE id = ?', id)!)!
    assert.equal(saved.open_id, 'open-1')
    assert.equal(e.ctx.db.value<string>('SELECT external_id FROM accounts WHERE id = ?', id), 'union-1')
  } finally {
    e.close()
  }
})

test('코드 → 토큰: 기본 권한만 허락했으면 지표 칸을 달라고 하지 않고, 이름으로 핸들을 만든다', async () => {
  server.calls.length = 0
  const [grant] = await tiktokProvider.exchange(APP, 'tt-basic', REDIRECT)
  // union_id를 주지 않으면 open_id로 대신한다.
  assert.equal(grant.externalId, 'open-2')
  assert.deepEqual(grant.extra, { open_id: 'open-2', scope: 'user.info.basic' })
  assert.equal(grant.handle, '모락카페')
  assert.equal(callsTo('/v2/post/publish/creator_info/query/').length, 0)
  assert.ok(!callsTo('/v2/user/info/')[0].query.fields.includes('follower_count'))
  assert.ok(Math.abs((grant.expiresAt ?? 0) - (Date.now() + 180 * DAY)) < 60_000)
})

test('코드 → 토큰: 틀린 코드·돌아올 주소는 TikTok 오류로 던진다', async () => {
  await assert.rejects(tiktokProvider.exchange(APP, 'wrong', REDIRECT), (e: unknown) => e instanceof TikTokApiError && e.code === 'invalid_grant')
  await assert.rejects(tiktokProvider.exchange(APP, 'tt-code', `${ORIGIN}/other`), (e: unknown) => e instanceof TikTokApiError && e.code === 'invalid_request' && /Redirect_uri/.test(e.message))
})

// ───────────── 갱신 ─────────────

test('갱신: 공통 흐름(socialAccessToken)으로 한 시간 지난 토큰을 갱신하고, 회전한 갱신 토큰을 저장한다. 무효면 다시 연결하라고 한다', async () => {
  const e = await setup({ baseUrl: ORIGIN })
  try {
    e.ctx.db.setSetting('tiktok_app_id', CLIENT_KEY)
    e.ctx.db.setSetting('tiktok_app_secret', e.ctx.secrets.encryptJson(CLIENT_SECRET))
    const brandId = e.ctx.db.value<number>('SELECT id FROM brands ORDER BY id LIMIT 1')!
    const now = Date.now()
    state.refresh = 'rft.1'
    const credentials = (token: string, issuedAt: number) =>
      e.ctx.secrets.encryptJson({ auth: 'oauth', token, user_id: 'open-1', issued_at: String(issuedAt), scope: ALL_SCOPES })
    const id = e.ctx.db.run(
      `INSERT INTO accounts (brand_id, network, mode, handle, display_name, avatar_url, external_id, credentials, followers, auth, auth_expires_at, created_at)
       VALUES (?, 'tiktok', 'live', 'morak.cafe', '모락 카페', '', 'open-1', ?, 0, 'oauth', ?, ?)`,
      brandId, credentials(packTikTokToken('act.1', 'rft.1', now + 22 * 3_600_000, now + 300 * DAY), now - 2 * 3_600_000), now + 300 * DAY, now,
    ).lastId
    const stored = () => {
      const row = e.ctx.db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id)!
      return { row, credentials: e.ctx.secrets.decryptJson<Record<string, string>>(row.credentials)! }
    }

    // 받은 지 두 시간이 지났어도 접근 토큰이 3시간 넘게(22시간) 남았으면 TikTok에 묻지 않는다(갱신 토큰을 덜 돌린다).
    // 공통 흐름은 같은 묶음·같은 끝나는 때를 그대로 저장하고 받은 때만 지금으로 바꾼다.
    const tokenCalls = callsTo('/v2/oauth/token/').length
    const kept = await socialAccessToken(e.ctx, tiktokProvider, id)
    assert.equal(unpackTikTokToken(kept).a, 'act.1')
    assert.equal(callsTo('/v2/oauth/token/').length, tokenCalls)
    const afterSkip = stored()
    assert.equal(afterSkip.credentials.token, kept)
    assert.equal(afterSkip.row.auth_expires_at, now + 300 * DAY)
    assert.ok(Date.now() - Number(afterSkip.credentials.issued_at) < 60_000)

    // 접근 토큰이 3시간 안쪽으로 남았고 받은 지 한 시간이 지났으면 갱신한다.
    e.ctx.db.run('UPDATE accounts SET credentials = ? WHERE id = ?', credentials(packTikTokToken('act.1', 'rft.1', Date.now() + 2 * 3_600_000, now + 300 * DAY), now - 2 * 3_600_000), id)
    const before = state.refreshCount
    const first = unpackTikTokToken(await socialAccessToken(e.ctx, tiktokProvider, id))
    assert.equal(state.refreshCount, before + 1)
    assert.equal(first.a, `act.r${state.refreshCount}`)
    assert.equal(first.r, state.refresh)
    const after1 = stored()
    assert.equal(unpackTikTokToken(after1.credentials.token).r, state.refresh)
    assert.equal(after1.credentials.scope, ALL_SCOPES)
    assert.ok(Math.abs((after1.row.auth_expires_at ?? 0) - (Date.now() + 365 * DAY)) < 60_000)
    const form = callsTo('/v2/oauth/token/').at(-1)!.form
    assert.deepEqual(form, { client_key: CLIENT_KEY, client_secret: CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: 'rft.1' })

    // 방금 받은 토큰은 다시 갱신하지 않는다.
    await socialAccessToken(e.ctx, tiktokProvider, id)
    assert.equal(state.refreshCount, before + 1)

    // 받은 토큰으로 지표를 읽는 것까지 이어진다.
    const ref = refOf('', { id, accessToken: () => socialAccessToken(e.ctx, tiktokProvider, id) })
    assert.equal((await tiktok.fetchAccount(ref)).profile.followers, 8410)

    // 옛 갱신 토큰(회전 전 것)은 무효: 계정이 끝났다고(auth) 알린다.
    e.ctx.db.run('UPDATE accounts SET credentials = ? WHERE id = ?', credentials(packTikTokToken('act.dead', 'rft.1', now - 1000), now - 3 * 3_600_000), id)
    await rejectsWith(socialAccessToken(e.ctx, tiktokProvider, id), (error) => {
      assert.equal(error.auth, true)
      assert.match(error.message, /다시 연결/)
    })
  } finally {
    e.close()
  }
})

test('갱신: 갱신 토큰이 없으면 무효, 앱 설정이 없으면 잠시 실패로 본다', async () => {
  await assert.rejects(tiktokProvider.refresh!(APP, packTikTokToken('a', '', 0)), (e: unknown) => tiktokProvider.isTokenInvalid(e))
  await assert.rejects(tiktokProvider.refresh!(null, packTikTokToken('a', 'r', 0)), (e: unknown) => !tiktokProvider.isTokenInvalid(e))
  // 갱신이 실패해 끝난 접근 토큰을 그대로 받으면 부르지 않고 다음에 다시 한다(계정을 오류로 만들지 않는다).
  await rejectsWith(tiktok.fetchAccount(refOf(packTikTokToken('act.1', 'r', Date.now() - 1000))), (error) => {
    assert.equal(error.auth, false)
    assert.match(error.message, /접근 토큰/)
  })
})

test('접근 토큰 여유: 25분 안쪽으로 남은 토큰은 게시 도중 끝날 수 있어 쓰지 않고, 그보다 많이 남았으면 쓴다', async () => {
  server.calls.length = 0
  await rejectsWith(tiktok.publish(refOf(packTikTokToken('act.1', 'r', Date.now() + 10 * 60_000)), { text: 'x', media: [video()], link: '' }), (error) => {
    assert.equal(error.auth, false)
    assert.equal(error.retry, true)
    assert.match(error.message, /접근 토큰을 새로 받지 못했습니다/)
  })
  assert.equal(server.calls.length, 0)
  assert.equal((await tiktok.fetchAccount(refOf(packTikTokToken('act.1', 'r', Date.now() + 30 * 60_000)))).profile.followers, 8410)
})

test('갱신 건너뛰기: provider.refresh는 접근 토큰이 3시간 넘게 남았으면 TikTok에 묻지 않고 같은 묶음을 돌려준다', async () => {
  server.calls.length = 0
  const re = Date.now() + 200 * DAY
  const plenty = packTikTokToken('act.1', 'rft.keep', Date.now() + 5 * 3_600_000, re)
  // 앱 설정이 없어도(갱신할 수 없어도) 아직 넉넉하면 그대로 쓴다.
  assert.deepEqual(await tiktokProvider.refresh!(null, plenty), { token: plenty, expiresAt: re })
  assert.deepEqual(await tiktokProvider.refresh!(APP, plenty), { token: plenty, expiresAt: re })
  assert.equal(server.calls.length, 0)
  // 끝나는 때(re)를 모르는 예전 묶음은 넉넉해도 한 번 갱신해 새 묶음으로 바꾼다.
  state.refresh = 'rft.legacy'
  const legacy = await tiktokProvider.refresh!(APP, packTikTokToken('act.1', 'rft.legacy', Date.now() + 5 * 3_600_000))
  assert.equal(callsTo('/v2/oauth/token/').length, 1)
  assert.ok(unpackTikTokToken(legacy.token).re)
})

// ───────────── 지표 ─────────────

test('지표: 사용자 정보와 최근 공개 영상(조회·좋아요·댓글·공유)을 가져온다', async () => {
  server.calls.length = 0
  const { profile, posts, inbox } = await tiktok.fetchAccount(refOf(liveToken()))
  assert.deepEqual(profile, { externalId: 'union-1', handle: 'morak.cafe', displayName: '모락 카페', avatarUrl: 'https://p16.tiktokcdn.test/a.jpeg', followers: 8410, following: 12, postsCount: 31 })
  assert.equal(inbox.length, 0)
  const list = callsTo('/v2/video/list/')[0]
  assert.match(list.query.fields, /view_count/)
  assert.deepEqual(list.json, { max_count: 20 })
  assert.equal(list.headers.authorization, 'Bearer act.1')
  assert.deepEqual(posts.map((p) => [p.externalId, p.kind, p.likes, p.comments, p.shares, p.impressions, p.videoViews, p.reach]), [
    ['7300000000000000011', 'video', 120, 8, 5, 3400, 3400, null],
    ['7300000000000000012', 'video', 40, 1, 0, 900, 900, null],
  ])
  assert.equal(posts[0].publishedAt, 1764583200 * 1000)
  assert.equal(posts[0].text, '라떼 아트 #카페')
  assert.equal(posts[1].text, '원두 소개')
  assert.equal(posts[1].url, 'https://www.tiktok.com/@morak.cafe/video/7300000000000000012')
})

test('지표: video.list 권한이 없으면 영상 목록을 부르지 않는다', async () => {
  server.calls.length = 0
  const { posts } = await tiktok.fetchAccount(refOf(liveToken(), { credentials: { scope: 'user.info.basic,user.info.stats' } }))
  assert.equal(posts.length, 0)
  assert.equal(callsTo('/v2/video/list/').length, 0)
})

test('토큰 무효: TikTok이 access_token_invalid라고 하면 다시 연결(auth)로 알린다', async () => {
  await rejectsWith(tiktok.fetchAccount(refOf(liveToken('act.revoked'))), (error) => {
    assert.equal(error.auth, true)
    assert.match(error.message, /다시 연결/)
  })
  await rejectsWith(tiktok.publish(refOf(liveToken('act.revoked')), { text: 'x', media: [video()], link: '' }), (error) => assert.equal(error.auth, true))
  assert.equal(tiktokProvider.isTokenInvalid(new TikTokApiError(400, 'invalid_grant', 'x')), true)
  assert.equal(tiktokProvider.isTokenInvalid(new TikTokApiError(500, 'server_error', 'x')), false)
  assert.equal(tiktokProvider.explain(new TikTokApiError(401, 'scope_not_authorized', 'x')).auth, true)
  assert.equal(tiktokProvider.explain(new TikTokApiError(429, 'rate_limit_exceeded', 'x')).retry, true)
  // 로그인 정보가 아예 없으면 다시 연결
  await rejectsWith(tiktok.fetchAccount({ ...refOf(''), accessToken: undefined }), (error) => assert.equal(error.auth, true))
})

// ───────────── 게시 ─────────────

function resetPublish() {
  state.initError = ''
  state.uploadStatus = 201
  state.finish = { status: 'PUBLISH_COMPLETE', fail_reason: '' }
  state.maxDuration = 600
  state.privacy = ['FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY']
  server.calls.length = 0
}

test('게시(감사 전·비공개 계정): creator_info → init(FILE_UPLOAD) → 업로드 → 상태 조회, 전체 공개가 없으면 SELF_ONLY로 올리고 안내한다', async () => {
  resetPublish()
  const data = fakeMp4(20)
  const result = (await tiktok.publish(refOf(liveToken()), { text: '새 원두 들어왔어요 #카페', media: [video(data)], link: 'https://ollim.test/menu' })) as TikTokPublishResult
  assert.deepEqual(server.calls.map((c) => `${c.method} ${c.path}`), [
    'POST /v2/post/publish/creator_info/query/',
    'POST /v2/post/publish/video/init/',
    `PUT /upload/${state.publish}`,
    'POST /v2/post/publish/status/fetch/',
    'POST /v2/post/publish/status/fetch/',
  ])
  const init = callsTo('/v2/post/publish/video/init/')[0]
  assert.equal(init.headers.authorization, 'Bearer act.1')
  assert.match(String(init.headers['content-type']), /application\/json/)
  assert.deepEqual(init.json, {
    post_info: { title: '새 원두 들어왔어요 #카페\n\nhttps://ollim.test/menu', privacy_level: 'SELF_ONLY', disable_comment: false, disable_duet: true, disable_stitch: false },
    source_info: { source: 'FILE_UPLOAD', video_size: data.length, chunk_size: data.length, total_chunk_count: 1 },
  })
  const upload = server.calls[2]
  assert.equal(upload.query.upload_token, `t${state.publish}`)
  assert.equal(upload.headers['content-type'], 'video/mp4')
  assert.equal(upload.headers['content-range'], `bytes 0-${data.length - 1}/${data.length}`)
  assert.equal(upload.headers.authorization, undefined)
  assert.ok(upload.raw.equals(data))
  assert.deepEqual(callsTo('/v2/post/publish/status/fetch/')[0].json, { publish_id: `v_pub_file~v2-1.${state.publish}` })
  assert.equal(result.privacy, 'SELF_ONLY')
  assert.equal(result.externalId, `tiktok-publish-v_pub_file~v2-1.${state.publish}`)
  assert.equal(result.url, 'https://www.tiktok.com/@morak.cafe')
  assert.match(result.notice, /나만 보기/)
})

test('게시(감사 뒤·공개 계정): 공개 범위를 고르지 않으면 전체 공개를 대신 고르지 않고 나만 보기로 올리고 안내한다', async () => {
  resetPublish()
  state.privacy = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY']
  const result = (await tiktok.publish(refOf(liveToken()), { text: '공개 영상', media: [video()], link: '' })) as TikTokPublishResult
  assert.equal(callsTo('/v2/post/publish/video/init/')[0].json.post_info.privacy_level, 'SELF_ONLY')
  assert.equal(result.privacy, 'SELF_ONLY')
  assert.match(result.notice, /공개 범위를 고르지 않아 나만 보기/)
})

test('게시: 나만 보기가 허용되지 않은 계정에서 공개 범위를 고르지 않았으면 올리지 않고 고르라고 한다', async () => {
  resetPublish()
  state.privacy = ['PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR']
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => {
    assert.equal(error.retry, false)
    assert.match(error.message, /직접 골라야/)
  })
  assert.equal(callsTo('/v2/post/publish/video/init/').length, 0)
})

test('게시: 전체 마감 시각(publishBudgetMs)을 넘기면 상태 확인을 멈추고 다시 시도하지 않는다(retry=false)', async () => {
  resetPublish()
  state.neverFinish = true
  setTikTokTestEndpoints({ authorize: `${server.base}/v2/auth/authorize/`, api: server.base, pollMs: 5, waitMs: 60_000, postIdWaitMs: 500, publishBudgetMs: 150 })
  const started = Date.now()
  try {
    await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => {
      assert.equal(error.retry, false)
      assert.equal(error.auth, false)
      assert.match(error.message, /다시 시도하지 않았습니다/)
    })
  } finally {
    state.neverFinish = false
    setTikTokTestEndpoints({ authorize: `${server.base}/v2/auth/authorize/`, api: server.base, pollMs: 5, waitMs: 2000, postIdWaitMs: 500 })
  }
  // 처리 기다림 한도(waitMs, 1분)보다 전체 마감이 먼저다.
  assert.ok(Date.now() - started < 1500, `${Date.now() - started}ms`)
  assert.equal(callsTo('/v2/post/publish/video/init/').length, 1)
  // 마감에 걸려 끊은 요청이 가짜 서버에 늦게 닿아 다음 테스트의 기록에 섞이지 않게 잠깐 기다린다.
  await new Promise((resolve) => setTimeout(resolve, 100))
})

test('게시(감사 뒤·공개 계정): 사용자가 전체 공개를 고르면 그대로 올리고, 검토 뒤 나온 영상 번호로 주소를 만든다', async () => {
  resetPublish()
  state.privacy = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY']
  const input = { text: '공개 영상', media: [video(fakeMp4(30), 'video/quicktime')], link: '', tiktok: { privacy_level: 'PUBLIC_TO_EVERYONE' } }
  const result = (await tiktok.publish(refOf(liveToken()), input)) as TikTokPublishResult
  assert.equal(callsTo('/v2/post/publish/video/init/')[0].json.post_info.privacy_level, 'PUBLIC_TO_EVERYONE')
  assert.equal(callsTo('/v2/post/publish/status/fetch/').length, 3)
  assert.equal(result.externalId, '7300000000000000099')
  assert.equal(result.url, 'https://www.tiktok.com/@morak.cafe/video/7300000000000000099')
  assert.equal(result.notice, '')
})

test('게시: 고른 공개 범위·상호작용·상업 콘텐츠 표시(input.tiktok)를 그대로 보내고, 허용되지 않은 범위는 막는다', async () => {
  resetPublish()
  const input = { text: '', media: [video()], link: '', tiktok: { privacy_level: 'FOLLOWER_OF_CREATOR', allow_comment: false, brand_organic_toggle: true, is_aigc: true } }
  const result = (await tiktok.publish(refOf(liveToken()), input)) as TikTokPublishResult
  const info = callsTo('/v2/post/publish/video/init/')[0].json.post_info
  assert.equal(info.title, undefined)
  assert.equal(info.privacy_level, 'FOLLOWER_OF_CREATOR')
  assert.equal(info.disable_comment, true)
  assert.equal(info.brand_organic_toggle, true)
  assert.equal(info.is_aigc, true)
  assert.match(result.notice, /팔로워만/)

  resetPublish()
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '', tiktok: { privacy_level: 'PUBLIC_TO_EVERYONE' } } as never), (error) => {
    assert.equal(error.retry, false)
    assert.match(error.message, /공개 범위/)
  })
  // 유료 파트너십은 비공개로 올릴 수 없다.
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '', tiktok: { brand_content_toggle: true } } as never), (error) => assert.match(error.message, /비공개로 올릴 수 없습니다/))
  assert.equal(callsTo('/v2/post/publish/video/init/').length, 0)
})

test('게시: 계정이 올릴 수 있는 길이를 넘는 영상은 시작하기 전에 막는다', async () => {
  resetPublish()
  state.maxDuration = 180
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: '긴 영상', media: [video(fakeMp4(700))], link: '' }), (error) => {
    assert.equal(error.retry, false)
    assert.match(error.message, /3분 0초까지/)
  })
  assert.equal(callsTo('/v2/post/publish/video/init/').length, 0)
})

test('게시: 감사 전 앱이 공개 계정에 올리려 하면 이유를 알려 주고 다시 시도하지 않는다', async () => {
  resetPublish()
  state.initError = 'unaudited_client_can_only_post_to_private_accounts'
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => {
    assert.equal(error.retry, false)
    assert.equal(error.auth, false)
    assert.match(error.message, /감사/)
  })
  resetPublish()
  state.initError = 'reached_active_user_cap'
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => assert.match(error.message, /하루 5명/))
})

test('게시: 마지막 조각에서 답을 못 받으면 다시 시도하지 않고, 처리 실패는 이유에 따라 재시도를 정한다', async () => {
  resetPublish()
  state.uploadStatus = 502
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => {
    assert.equal(error.retry, false)
    assert.match(error.message, /두 번 올라가지 않도록/)
  })

  resetPublish()
  state.uploadStatus = 403
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => assert.equal(error.retry, true))

  resetPublish()
  state.finish = { status: 'FAILED', fail_reason: 'spam_risk_text' }
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => {
    assert.equal(error.retry, false)
    assert.match(error.message, /스팸/)
  })

  resetPublish()
  state.finish = { status: 'FAILED', fail_reason: 'internal' }
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => assert.equal(error.retry, true))

  resetPublish()
  state.finish = { status: 'FAILED', fail_reason: 'auth_removed' }
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video()], link: '' }), (error) => assert.equal(error.auth, true))
})

test('게시: 사진·여러 개·긴 문구·형식이 맞지 않는 영상은 막는다', async () => {
  resetPublish()
  const image: PublishMedia = { kind: 'image', mime: 'image/jpeg', data: Buffer.alloc(10), alt: '', url: `${ORIGIN}/media/a.jpg` }
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [image], link: '' }), (error) => assert.match(error.message, /동영상만/))
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [], link: '' }), (error) => assert.match(error.message, /하나만/))
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video(), video()], link: '' }), (error) => assert.match(error.message, /하나만/))
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: '가'.repeat(2201), media: [video()], link: '' }), (error) => assert.match(error.message, /2200자/))
  await rejectsWith(tiktok.publish(refOf(liveToken()), { text: 'x', media: [video(fakeMp4(5), 'video/x-msvideo')], link: '' }), (error) => assert.match(error.message, /MP4/))
  assert.equal(server.calls.length, 0)
})

// ───────────── 첨부 검사·도구 ─────────────

test('tiktokMediaProblem: 동영상 형식·크기를 확인한다', () => {
  assert.equal(tiktokMediaProblem({ kind: 'video', mime: 'video/mp4' }), null)
  assert.equal(tiktokMediaProblem({ kind: 'video', mime: 'video/quicktime', size: 30 * 1024 * 1024 }), null)
  assert.equal(tiktokMediaProblem({ kind: 'video', mime: 'video/webm', size: 1 }), null)
  assert.match(tiktokMediaProblem({ kind: 'image', mime: 'image/jpeg' }) ?? '', /동영상만/)
  assert.match(tiktokMediaProblem({ kind: 'video', mime: 'video/x-matroska' }) ?? '', /MP4·MOV·WebM/)
  assert.match(tiktokMediaProblem({ kind: 'video', mime: 'video/mp4', size: 5 * 1024 ** 3 }) ?? '', /4GB/)
  assert.match(tiktokMediaProblem({ kind: 'video', mime: 'video/mp4', size: 0 }) ?? '', /비어/)
})

test('도구: 영상 길이 읽기, 조각 나누기, 공개 범위 고르기, 토큰 묶음', () => {
  assert.equal(mp4DurationSec(fakeMp4(12.5)), 12.5)
  assert.equal(mp4DurationSec(Buffer.from('no movie header here')), null)
  // 64MB까지는 한 번에, 넘으면 32MB씩(나머지는 마지막 조각에)
  assert.deepEqual(chunkPlan(10), { chunkSize: 10, count: 1 })
  assert.deepEqual(chunkPlan(64 * 1024 * 1024), { chunkSize: 64 * 1024 * 1024, count: 1 })
  assert.deepEqual(chunkPlan(100 * 1024 * 1024), { chunkSize: 32 * 1024 * 1024, count: 3 })
  // 고르지 않았으면 전체 공개가 있어도 나만 보기다(공개 범위는 사용자가 고른다).
  assert.equal(choosePrivacy(['PUBLIC_TO_EVERYONE', 'SELF_ONLY']), 'SELF_ONLY')
  assert.equal(choosePrivacy(['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], 'PUBLIC_TO_EVERYONE'), 'PUBLIC_TO_EVERYONE')
  assert.equal(choosePrivacy(['FOLLOWER_OF_CREATOR', 'SELF_ONLY']), 'SELF_ONLY')
  assert.equal(choosePrivacy([]), 'SELF_ONLY')
  assert.throws(() => choosePrivacy(['PUBLIC_TO_EVERYONE']), /직접 골라야/)
  assert.deepEqual(unpackTikTokToken(packTikTokToken('a', 'r', 5)), { a: 'a', r: 'r', ae: 5 })
  assert.deepEqual(unpackTikTokToken(packTikTokToken('a', 'r', 5, 9)), { a: 'a', r: 'r', ae: 5, re: 9 })
  assert.deepEqual(unpackTikTokToken('act.plain'), { a: 'act.plain', r: '', ae: 0 })
  // 큰 영상 번호(int64)는 끝자리가 바뀌지 않게 문자열로 읽는다(두 철자 모두).
  assert.deepEqual(JSON.parse(quoteBigIds('{"publicaly_available_post_id":[7300000000000000099, 7300000000000000101]}')), { publicaly_available_post_id: ['7300000000000000099', '7300000000000000101'] })
  assert.deepEqual(JSON.parse(quoteBigIds('{"publicly_available_post_id":["1"],"x":[5]}')), { publicly_available_post_id: ['1'], x: [5] })
})
