// Instagram·Facebook 페이지·LinkedIn 실제 연결: 네트워크마다 가짜 서버를 띄워 로그인부터 게시까지 확인한다.
// (공통 흐름의 세부 — 시작한 사람 확인, state 한 번만, 재시도 막기 — 는 threads.test.ts가 본다.)
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { liveRef } from '../server/connectors/index.ts'
import { facebook, setFacebookTestEndpoints } from '../server/connectors/facebook.ts'
import { instagram, instagramProvider, setInstagramTestEndpoints } from '../server/connectors/instagram.ts'
import { linkedin, setLinkedInTestEndpoints, toLittleText } from '../server/connectors/linkedin.ts'
import { getAccount } from '../server/domain.ts'
import type { AccountRow } from '../server/domain.ts'
import { socialAccessToken } from '../server/social-oauth.ts'
import type { AppState, Brand, PlannedPost, SaveResult, SocialAppStatus, ValidationIssue } from '../server/types.ts'
import { setup } from './helpers.ts'

const ORIGIN = 'https://ollim.test'
const SECRET = 'abcdef0123456789abcdef0123456789'
const DAY = 86_400_000

interface Call {
  method: string
  path: string
  params: Record<string, string>
  headers: IncomingMessage['headers']
  body: string
}

type Handler = (call: Call, send: (status: number, body: unknown, headers?: Record<string, string>) => void) => void

async function fakeServer(handler: Handler) {
  const calls: Call[] = []
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://fake')
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    const form = req.headers['content-type']?.includes('x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(body)) : {}
    const call: Call = { method: req.method ?? 'GET', path: url.pathname, params: { ...Object.fromEntries(url.searchParams), ...form }, headers: req.headers, body }
    calls.push(call)
    handler(call, (status, data, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(data === undefined ? '' : JSON.stringify(data))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { calls, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }
}

const tokenError = { error: { message: 'Error validating access token', type: 'OAuthException', code: 190 } }

// ───────────── 가짜 Instagram ─────────────

let ig: Awaited<ReturnType<typeof fakeServer>>
const igState = { container: 0, checks: new Map<string, number>() }

// ───────────── 가짜 Facebook ─────────────

let fb: Awaited<ReturnType<typeof fakeServer>>
let fbPhoto = 0

// ───────────── 가짜 LinkedIn ─────────────

let li: Awaited<ReturnType<typeof fakeServer>>
const liState = { dead: false, post: 0 }

before(async () => {
  ig = await fakeServer((call, send) => {
    const p = call.params
    if (call.path === '/oauth/access_token' && call.method === 'POST') {
      if (p.client_secret !== SECRET || p.code !== 'ig-code' || p.redirect_uri !== `${ORIGIN}/api/instagram/oauth/callback`) {
        return send(400, { error_type: 'OAuthException', code: 400, error_message: 'Matching code was not found' })
      }
      return send(200, { data: [{ access_token: 'ig-short', user_id: '17841400000000001', permissions: 'instagram_business_basic' }] })
    }
    if (call.path === '/access_token') {
      return p.access_token === 'ig-short' && p.grant_type === 'ig_exchange_token' ? send(200, { access_token: 'ig-long', token_type: 'bearer', expires_in: 5_184_000 }) : send(400, tokenError)
    }
    if (call.path === '/refresh_access_token') {
      return p.grant_type === 'ig_refresh_token' ? send(200, { access_token: 'ig-refreshed', token_type: 'bearer', expires_in: 5_184_000 }) : send(400, tokenError)
    }
    // 통합 로그인(graph.facebook.com 흉내): 코드 교환은 GET /v27.0/oauth/access_token
    if (call.path === '/v27.0/oauth/access_token') {
      return p.code === 'igu-code' && p.client_secret === SECRET && p.redirect_uri === `${ORIGIN}/api/instagram/oauth/callback`
        ? send(200, { access_token: 'igu-token', token_type: 'bearer' })
        : send(400, tokenError)
    }
    if (p.access_token === 'igu-token') {
      if (call.path === '/v27.0/me') return send(200, { id: 'system-user-1', client_business_id: 'biz-9' })
      if (call.path === '/v27.0/me/assigned_instagram_accounts') return send(200, { data: [{ id: '17841400000000002', username: 'ollim_unified' }] })
      if (call.path === '/v27.0/17841400000000002') return send(200, { id: '17841400000000002', username: 'ollim_unified', name: '통합 로그인 계정', followers_count: 77 })
    }
    if (!['ig-long', 'ig-refreshed', 'igu-token'].includes(p.access_token)) return send(400, tokenError)
    const [, version, id, edge] = call.path.split('/')
    assert.equal(version, 'v27.0')
    if (id === 'me') {
      return send(200, { id: 'app-scoped-1', user_id: '17841400000000001', username: 'ollim_cafe', name: '올림 카페', followers_count: 1234, follows_count: 10, media_count: 2 })
    }
    if (edge === 'media' && call.method === 'GET') {
      return send(200, {
        data: [
          { id: 'ig-p1', caption: '릴스', media_type: 'VIDEO', media_product_type: 'REELS', permalink: 'https://www.instagram.com/reel/p1/', timestamp: '2026-12-01T10:00:00+0000', like_count: 9, comments_count: 3 },
          { id: 'ig-p2', caption: '앨범', media_type: 'CAROUSEL_ALBUM', media_product_type: 'FEED', permalink: 'https://www.instagram.com/p/p2/', timestamp: '2026-12-02T10:00:00+0000', like_count: 4, comments_count: 1 },
        ],
      })
    }
    if (edge === 'insights') return send(200, { data: [{ name: 'views', values: [{ value: 500 }] }, { name: 'reach', values: [{ value: 300 }] }, { name: 'saved', values: [{ value: 7 }] }, { name: 'shares', values: [{ value: 2 }] }] })
    if (edge === 'media' && call.method === 'POST') {
      igState.container += 1
      return send(200, { id: `igc-${igState.container}` })
    }
    if (edge === 'media_publish') return send(200, { id: `igm-${p.creation_id}` })
    if (id.startsWith('igc-')) {
      const seen = (igState.checks.get(id) ?? 0) + 1
      igState.checks.set(id, seen)
      return send(200, { status_code: seen === 1 ? 'IN_PROGRESS' : 'FINISHED' })
    }
    if (id.startsWith('igm-')) return send(200, { permalink: `https://www.instagram.com/p/${id}/` })
    return send(404, { error: { message: `no route ${call.path}`, code: 100 } })
  })
  setInstagramTestEndpoints({ authorize: `${ig.base}/oauth/authorize`, oauth: ig.base, graph: ig.base, facebookAuthorize: `${ig.base}/dialog/oauth`, facebookGraph: ig.base, pollMs: 5, videoPollMs: 5, waitMs: 2000, videoWaitMs: 2000 })

  fb = await fakeServer((call, send) => {
    const p = call.params
    const path = call.path.replace(/^\/v27\.0/, '')
    if (path === '/oauth/access_token') {
      if (p.grant_type === 'fb_exchange_token') return p.fb_exchange_token === 'fb-short' ? send(200, { access_token: 'fb-long', token_type: 'bearer', expires_in: 5_183_944 }) : send(400, tokenError)
      return p.code === 'fb-code' && p.client_secret === SECRET && p.redirect_uri === `${ORIGIN}/api/facebook/oauth/callback` ? send(200, { access_token: 'fb-short' }) : send(400, tokenError)
    }
    if (path === '/me') return p.access_token === 'fb-long' ? send(200, { id: 'person-77' }) : send(400, tokenError)
    if (path === '/me/accounts') {
      if (p.access_token !== 'fb-long') return send(400, tokenError)
      return send(200, {
        data: [
          { id: '1001', name: '올림 베이커리', username: 'ollimbakery', access_token: 'page-1001', tasks: ['ANALYZE', 'CREATE_CONTENT', 'MANAGE'], picture: { data: { url: 'https://cdn.fb.test/1.jpg' } }, followers_count: 50 },
          { id: '1002', name: '두 번째 페이지', access_token: 'page-1002', tasks: ['CREATE_CONTENT'], fan_count: 8 },
          { id: '1003', name: '보기만 하는 페이지', access_token: 'page-1003', tasks: ['ANALYZE'] },
        ],
      })
    }
    const page = p.access_token?.replace('page-', '')
    if (!page) return send(400, tokenError)
    if (path === `/${page}` && call.method === 'GET') return send(200, { id: page, name: page === '1001' ? '올림 베이커리' : '두 번째 페이지', username: page === '1001' ? 'ollimbakery' : undefined, followers_count: 51 })
    if (path === `/${page}/published_posts`) {
      return send(200, { data: [{ id: `${page}_1`, message: '첫 글', created_time: '2026-12-01T10:00:00+0000', permalink_url: `https://www.facebook.com/${page}/posts/1`, reactions: { summary: { total_count: 12 } }, comments: { summary: { total_count: 4 } }, shares: { count: 2 } }] })
    }
    if (path === `/${page}/feed` && call.method === 'POST') return send(200, { id: `${page}_99` })
    if (path === `/${page}/photos` && call.method === 'POST') {
      fbPhoto += 1
      return send(200, p.published === 'false' ? { id: `photo-${fbPhoto}` } : { id: `photo-${fbPhoto}`, post_id: `${page}_photo${fbPhoto}` })
    }
    if (/^\/\d+_\w+$/.test(path)) return send(200, { permalink_url: `https://www.facebook.com${path}` })
    return send(404, { error: { message: `no route ${call.path}`, code: 100 } })
  })
  setFacebookTestEndpoints({ authorize: `${fb.base}/dialog/oauth`, graph: fb.base })

  li = await fakeServer((call, send) => {
    const auth = call.headers.authorization
    if (call.path === '/oauth/v2/accessToken') {
      const p = call.params
      return p.code === 'li-code' && p.client_secret === 'li-secret-value' && p.redirect_uri === `${ORIGIN}/api/linkedin/oauth/callback`
        ? send(200, { access_token: 'li-token', expires_in: 5_184_000, scope: 'openid,profile,w_member_social' })
        : send(400, { error: 'invalid_request', error_description: 'bad code' })
    }
    if (liState.dead || auth !== 'Bearer li-token') return send(401, { status: 401, serviceErrorCode: 65601, message: 'The token used in the request has been revoked by the user' })
    if (call.path === '/v2/userinfo') return send(200, { sub: 'Ab12Cd34', name: '홍 길동', picture: 'https://media.licdn.test/p.jpg' })
    if (call.path.startsWith('/upload/')) return send(201, undefined)
    if (call.path.startsWith('/rest/') && call.headers['linkedin-version'] !== '202611') return send(426, { message: 'missing LinkedIn-Version' })
    if (call.path === '/rest/images') return send(200, { value: { uploadUrl: `${li.base}/upload/img-1`, image: 'urn:li:image:C1', uploadUrlExpiresAt: Date.now() + 60_000 } })
    if (call.path === '/rest/posts' && call.method === 'POST') {
      liState.post += 1
      return send(201, undefined, { 'x-restli-id': `urn:li:share:${7000 + liState.post}` })
    }
    return send(404, { message: `no route ${call.path}` })
  })
  // 사진 올리는 곳(PUT)은 같은 서버의 /upload/…로 받는다.
  setLinkedInTestEndpoints({ authorize: `${li.base}/oauth/v2/authorization`, oauth: li.base, api: li.base })
})

after(() => {
  setInstagramTestEndpoints(null)
  setFacebookTestEndpoints(null)
  setLinkedInTestEndpoints(null)
  ig.close()
  fb.close()
  li.close()
})

// ───────────── 도구 ─────────────

async function env() {
  const e = await setup({ baseUrl: ORIGIN })
  const brand = (await e.call<Brand[]>('GET', '/api/brands')).data[0]
  return { ...e, brand }
}

type Env = Awaited<ReturnType<typeof env>>

async function connect(e: Env, network: string, appId: string, appSecret: string, code: string) {
  const saved = await e.call<SocialAppStatus>('PUT', `/api/${network}`, { app_id: appId, app_secret: appSecret })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  const started = await e.call<{ url: string }>('POST', `/api/${network}/oauth/start`, { brand_id: e.brand.id })
  assert.equal(started.status, 200, JSON.stringify(started.data))
  const url = new URL(started.data.url)
  const back = await e.call('GET', `/api/${network}/oauth/callback?code=${code}&state=${encodeURIComponent(url.searchParams.get('state')!)}`)
  await settled(e, network)
  return { authorize: url, location: back.headers.get('location') ?? '' }
}

const accountsOf = (e: Env, network: string) => e.ctx.db.all<AccountRow>("SELECT * FROM accounts WHERE network = ? AND mode = 'live' ORDER BY id", network)

async function publishVia(e: Env, accountId: number, body: Record<string, unknown>) {
  const saved = await e.call<SaveResult>('POST', `/api/brands/${e.brand.id}/planned`, { media: [], account_ids: [accountId], scheduled_at: null, status: 'draft', ...body })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  return (await e.call<PlannedPost>('POST', `/api/planned/${saved.data.post.id}/publish`)).data
}

const file = (name: string, mime: string, kind: 'image' | 'video' = 'image') => ({ kind, mime, data: Buffer.alloc(16), alt: `${name} 설명`, url: `${ORIGIN}/media/${name}` })


/** 돌아오기 뒤 첫 동기화는 응답한 뒤에 돈다. 실제 계정이 모두 한 번 동기화될 때까지 기다린다. */
async function settled(e: { ctx: { db: { all<T>(sql: string, ...args: unknown[]): T[] } } }, network: string) {
  for (let i = 0; i < 200; i += 1) {
    const rows = e.ctx.db.all<{ last_synced_at: number | null; status: string }>("SELECT last_synced_at, status FROM accounts WHERE network = ? AND mode = 'live'", network)
    if (rows.length > 0 && rows.every((r) => r.last_synced_at !== null || r.status === 'error')) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

// ───────────── 테스트 ─────────────

test('네 네트워크의 소셜 로그인 상태가 화면 상태에 들어 있다', async () => {
  const e = await env()
  try {
    const state = (await e.call<AppState>('GET', '/api/state')).data
    assert.deepEqual(Object.keys(state.social_login).sort(), ['facebook', 'instagram', 'linkedin', 'pinterest', 'threads', 'tiktok', 'youtube'])
    assert.equal(state.social_login.instagram.enabled, false)
    const li = (await e.call<SocialAppStatus>('GET', '/api/linkedin')).data
    assert.equal(li.deauthorize_url, null)
    assert.deepEqual(li.scope, ['openid', 'profile', 'w_member_social'])
    const igStatus = (await e.call<SocialAppStatus>('GET', '/api/instagram')).data
    assert.equal(igStatus.deauthorize_url, `${ORIGIN}/api/instagram/deauthorize`)
  } finally {
    e.close()
  }
})

test('Instagram: 전문 계정을 연결하고 지표를 받고, 사진·캐러셀·릴스를 올린다', async () => {
  const e = await env()
  try {
    const { authorize, location } = await connect(e, 'instagram', '1234567890123', SECRET, 'ig-code')
    assert.equal(authorize.searchParams.get('scope'), 'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights')
    assert.equal(location, `${ORIGIN}/connections?instagram=connected`)
    const [account] = accountsOf(e, 'instagram')
    assert.equal(account.handle, 'ollim_cafe')
    assert.equal(account.external_id, '17841400000000001')
    assert.equal(account.followers, 1234)
    assert.equal(e.ctx.secrets.decryptJson<Record<string, string>>(account.credentials)?.person_id, 'app-scoped-1')
    const posts = e.ctx.db.all<{ external_id: string; kind: string; impressions: number | null; saves: number; likes: number }>(
      'SELECT * FROM network_posts WHERE account_id = ? ORDER BY external_id', account.id,
    )
    assert.deepEqual(posts.map((p) => [p.external_id, p.kind, p.impressions, p.saves, p.likes]), [['ig-p1', 'reel', 500, 7, 9], ['ig-p2', 'carousel', null, 0, 4]])

    // 글만으로는 올릴 수 없다(검사에서 막는다).
    const issues = await e.call<ValidationIssue[]>('POST', `/api/brands/${e.brand.id}/planned/validate`, { text: '글만', media: [], account_ids: [account.id], scheduled_at: null, status: 'draft' })
    assert.ok(issues.data.some((i) => /사진이나 동영상이 꼭/.test(i.message)), JSON.stringify(issues.data))

    const ref = liveRef(e.ctx, getAccount(e.ctx, account.id))
    ig.calls.length = 0
    const one = await instagram.publish(ref, { text: '사진 한 장 #카페', media: [file('a.jpg', 'image/jpeg')], link: '' })
    assert.equal(one.url, `https://www.instagram.com/p/igm-igc-${igState.container}/`)
    const single = ig.calls.find((c) => c.method === 'POST' && c.path === '/v27.0/17841400000000001/media')!
    assert.equal(single.params.image_url, `${ORIGIN}/media/a.jpg`)
    assert.equal(single.params.caption, '사진 한 장 #카페')
    assert.equal(single.params.alt_text, 'a.jpg 설명')

    ig.calls.length = 0
    await instagram.publish(ref, { text: '여러 장', media: [file('a.jpg', 'image/jpeg'), file('b.mp4', 'video/mp4', 'video')], link: '' })
    const creates = ig.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/media'))
    assert.deepEqual(creates.map((c) => [c.params.media_type ?? 'IMAGE', c.params.is_carousel_item ?? '']), [['IMAGE', 'true'], ['VIDEO', 'true'], ['CAROUSEL', '']])

    ig.calls.length = 0
    await instagram.publish(ref, { text: '릴스', media: [file('c.mov', 'video/quicktime', 'video')], link: '' })
    assert.equal(ig.calls.find((c) => c.method === 'POST' && c.path.endsWith('/media'))!.params.media_type, 'REELS')

    await assert.rejects(instagram.publish(ref, { text: 'x', media: [file('d.png', 'image/png')], link: '' }), /JPG/)

    // 20일 남고 40일 된 토큰은 갱신한다.
    const credentials = e.ctx.secrets.decryptJson<Record<string, string>>(account.credentials)!
    e.ctx.db.run('UPDATE accounts SET credentials = ?, auth_expires_at = ? WHERE id = ?',
      e.ctx.secrets.encryptJson({ ...credentials, issued_at: String(Date.now() - 40 * DAY) }), Date.now() + 20 * DAY, account.id)
    assert.equal(await socialAccessToken(e.ctx, instagramProvider, account.id), 'ig-refreshed')
  } finally {
    e.close()
  }
})

test('Instagram 통합 로그인: 구성 ID를 넣으면 Facebook 로그인 구성으로 연결하고 graph.facebook.com으로 올린다', async () => {
  const e = await env()
  try {
    const bad = await e.call('PUT', '/api/instagram', { app_id: '1234567890123', app_secret: SECRET, config_id: 'abc' })
    assert.equal(bad.status, 400)
    const saved = await e.call<SocialAppStatus>('PUT', '/api/instagram', { app_id: '1234567890123', app_secret: SECRET, config_id: '998877665544' })
    assert.equal(saved.status, 200, JSON.stringify(saved.data))
    assert.equal(saved.data.config_id, '998877665544')
    assert.deepEqual(saved.data.scope, ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'])
    const started = await e.call<{ url: string }>('POST', '/api/instagram/oauth/start', { brand_id: e.brand.id })
    const url = new URL(started.data.url)
    assert.equal(url.pathname, '/dialog/oauth')
    assert.equal(url.searchParams.get('config_id'), '998877665544')
    assert.equal(url.searchParams.get('client_id'), '1234567890123')
    assert.equal(url.searchParams.get('scope'), null)
    const back = await e.call('GET', `/api/instagram/oauth/callback?code=igu-code&state=${encodeURIComponent(url.searchParams.get('state')!)}`)
    assert.equal(back.headers.get('location'), `${ORIGIN}/connections?instagram=connected`)
    await settled(e, 'instagram')
    const [account] = accountsOf(e, 'instagram')
    assert.equal(account.handle, 'ollim_unified')
    assert.equal(account.external_id, '17841400000000002')
    assert.equal(account.auth_expires_at, null)
    assert.equal(account.followers, 77, `${account.status} ${account.status_message} ${account.last_synced_at}`)
    const credentials = e.ctx.secrets.decryptJson<Record<string, string>>(account.credentials)!
    assert.equal(credentials.api, 'facebook')
    assert.equal(credentials.business_id, 'biz-9')
    // 만료 없는 토큰은 갱신하지 않는다.
    assert.equal(await socialAccessToken(e.ctx, instagramProvider, account.id), 'igu-token')

    ig.calls.length = 0
    const ref = liveRef(e.ctx, getAccount(e.ctx, account.id))
    await instagram.publish(ref, { text: '통합 로그인 사진', media: [file('u.jpg', 'image/jpeg')], link: '' })
    const create = ig.calls.find((c) => c.method === 'POST' && c.path === '/v27.0/17841400000000002/media')!
    assert.equal(create.params.access_token, 'igu-token')
    assert.ok(ig.calls.some((c) => c.path === '/v27.0/17841400000000002/media_publish'))
  } finally {
    e.close()
  }
})

test('Facebook: 글을 쓸 수 있는 페이지마다 계정이 생기고, 글·링크·여러 장 사진을 올린다', async () => {
  const e = await env()
  try {
    const { authorize, location } = await connect(e, 'facebook', '2345678901234', SECRET, 'fb-code')
    assert.equal(authorize.searchParams.get('scope'), 'pages_show_list,pages_read_engagement,pages_manage_posts')
    assert.equal(location, `${ORIGIN}/connections?facebook=connected`)
    const pages = accountsOf(e, 'facebook')
    // 보기만 하는 페이지(1003)는 뺀다. 사용자 이름이 없는 페이지는 ID가 핸들이다.
    assert.deepEqual(pages.map((p) => [p.external_id, p.handle, p.auth_expires_at]), [['1001', 'ollimbakery', null], ['1002', '1002', null]])
    assert.equal(pages[0].followers, 51)
    assert.equal(e.ctx.db.value('SELECT likes FROM network_posts WHERE account_id = ?', pages[0].id), 12)

    fb.calls.length = 0
    const text = await publishVia(e, pages[0].id, { text: '새 빵 나왔어요', link: 'https://ollim.test/menu' })
    assert.equal(text.status, 'published', JSON.stringify(text.targets))
    assert.equal(text.targets[0].url, 'https://www.facebook.com/1001_99')
    const feed = fb.calls.find((c) => c.method === 'POST' && c.path === '/v27.0/1001/feed')!
    assert.equal(feed.params.message, '새 빵 나왔어요')
    assert.equal(feed.params.link, 'https://ollim.test/menu')
    assert.equal(feed.params.access_token, 'page-1001')

    const ref = liveRef(e.ctx, getAccount(e.ctx, pages[0].id))
    fb.calls.length = 0
    await facebook.publish(ref, { text: '사진 두 장', media: [file('a.jpg', 'image/jpeg'), file('b.png', 'image/png')], link: '' })
    const uploads = fb.calls.filter((c) => c.path === '/v27.0/1001/photos')
    assert.deepEqual(uploads.map((c) => c.params.published), ['false', 'false'])
    const album = fb.calls.find((c) => c.path === '/v27.0/1001/feed')!
    assert.ok(album.params['attached_media[0]'].includes('media_fbid'))
    assert.ok(album.params['attached_media[1]'])
    await assert.rejects(facebook.publish(ref, { text: 'x', media: [file('v.mp4', 'video/mp4', 'video')], link: '' }), /동영상/)

    // Meta 연결 해제 알림은 페이지가 아니라 사람 ID로 온다. 그 사람이 연결한 페이지 모두의 토큰을 지운다.
    const body = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: 'person-77', issued_at: 1 })).toString('base64url')
    const signed = `${createHmac('sha256', SECRET).update(body).digest('base64url')}.${body}`
    const response = await e.app.fetch(new Request(`${ORIGIN}/api/facebook/deauthorize`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ signed_request: signed }),
    }))
    assert.equal(response.status, 200)
    assert.deepEqual(accountsOf(e, 'facebook').map((p) => p.status), ['error', 'error'])
    // 연결 해제 뒤에 오는 데이터 삭제 요청도 같은 사람의 페이지를 찾아 지운다.
    const deletion = await e.app.fetch(new Request(`${ORIGIN}/api/facebook/data-deletion`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ signed_request: signed }),
    }))
    assert.equal(deletion.status, 200)
    assert.equal(accountsOf(e, 'facebook').length, 0)
  } finally {
    e.close()
  }
})

test('LinkedIn: 개인 프로필을 연결하고, 본문을 little text로 바꿔 글·사진을 올린다', async () => {
  const e = await env()
  try {
    const { authorize, location } = await connect(e, 'linkedin', '86abcdef123456', 'li-secret-value', 'li-code')
    assert.equal(authorize.searchParams.get('scope'), 'openid profile w_member_social')
    assert.equal(location, `${ORIGIN}/connections?linkedin=connected`)
    const [account] = accountsOf(e, 'linkedin')
    assert.equal(account.handle, '홍길동')
    assert.equal(account.display_name, '홍 길동')
    assert.equal(account.external_id, 'Ab12Cd34')
    assert.ok(Math.abs((account.auth_expires_at ?? 0) - (Date.now() + 60 * DAY)) < 60_000)
    const summary = (await e.call<Brand[]>('GET', '/api/brands')).data.find((b) => b.id === e.brand.id)!.accounts.find((a) => a.id === account.id)!
    assert.equal(summary.profile_url, 'https://www.linkedin.com/in/me/')

    li.calls.length = 0
    const published = await publishVia(e, account.id, { text: '오늘의 소식 #올림 (베타) 50%_할인 a@b', link: 'https://ollim.test/x' })
    assert.equal(published.status, 'published', JSON.stringify(published.targets))
    assert.equal(published.targets[0].url, `https://www.linkedin.com/feed/update/urn:li:share:${7000 + liState.post}/`)
    const post = JSON.parse(li.calls.find((c) => c.path === '/rest/posts')!.body)
    assert.equal(post.author, 'urn:li:person:Ab12Cd34')
    assert.equal(post.visibility, 'PUBLIC')
    assert.equal(post.lifecycleState, 'PUBLISHED')
    assert.equal(post.commentary, '오늘의 소식 {hashtag|\\#|올림} \\(베타\\) 50%\\_할인 a\\@b\n\nhttps://ollim.test/x')

    const ref = liveRef(e.ctx, getAccount(e.ctx, account.id))
    li.calls.length = 0
    await linkedin.publish(ref, { text: '사진', media: [file('a.png', 'image/png')], link: '' })
    assert.deepEqual(li.calls.map((c) => `${c.method} ${c.path}`), ['POST /rest/images', 'PUT /upload/img-1', 'POST /rest/posts'])
    assert.equal(JSON.parse(li.calls[0].body).initializeUploadRequest.owner, 'urn:li:person:Ab12Cd34')
    assert.deepEqual(JSON.parse(li.calls[2].body).content, { media: { id: 'urn:li:image:C1', altText: 'a.png 설명' } })
    await assert.rejects(linkedin.publish(ref, { text: 'x', media: [file('v.mp4', 'video/mp4', 'video')], link: '' }), /동영상/)

    // 토큰이 끝나면(401) 계정이 '오류(다시 연결)'가 된다.
    liState.dead = true
    const failed = await publishVia(e, account.id, { text: '끝난 토큰' })
    assert.equal(failed.status, 'failed')
    assert.equal(getAccount(e.ctx, account.id).status, 'error')
    liState.dead = false
  } finally {
    e.close()
  }
})

test('little text: 예약 글자를 감싸고 해시태그는 틀로 바꾼다', () => {
  assert.equal(toLittleText('#시작 중간#아님 끝 #끝'), '{hashtag|\\#|시작} 중간\\#아님 끝 {hashtag|\\#|끝}')
  assert.equal(toLittleText('[링크](x) <b> {a|b} ~*_\\'), '\\[링크\\]\\(x\\) \\<b\\> \\{a\\|b\\} \\~\\*\\_\\\\')
  assert.equal(toLittleText('C# 좋아요 &#39;'), 'C\\# 좋아요 &\\#39;')
  // 주소 안의 #조각과 숫자만 있는 #은 해시태그로 바꾸지 않는다.
  assert.equal(toLittleText('가격 https://x.com/#pricing #123 #신제품'), '가격 https://x.com/\\#pricing \\#123 {hashtag|\\#|신제품}')
})
