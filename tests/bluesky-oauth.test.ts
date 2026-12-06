// Bluesky 로그인(AT Protocol OAuth): 가짜 Bluesky(신원 해석·로그인 서버·PDS)를 띄워 처음부터 끝까지 확인한다.
// PAR·PKCE·DPoP(nonce, 서명, 토큰 묶임), 돌아오기 처리, 좁은 권한, 암호화 저장, 토큰 갱신과 프로세스 사이 잠금,
// 연결 해제 때 폐기, 앱 비밀번호 계정 바꾸기, 실패 경우, https(기밀 클라이언트) 정보까지 본다.
import assert from 'node:assert/strict'
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { BLUESKY_OAUTH_SCOPE, LOOPBACK_SESSION_DAYS, processLock, setBlueskyOAuthTestOptions } from '../server/bluesky-oauth.ts'
import { liveConnector, liveRef } from '../server/connectors/index.ts'
import { openContext } from '../server/context.ts'
import { Db } from '../server/db.ts'
import { getAccount, toAccountSummary } from '../server/domain.ts'
import type { AccountRow, Ctx } from '../server/domain.ts'
import type { AppState, Brand } from '../server/types.ts'
import { setup } from './helpers.ts'

const ORIGIN = 'http://localhost:4400'
const CALLBACK = 'http://127.0.0.1:4400/api/bluesky/oauth/callback'
const DID = 'did:plc:abcdefghijklmnopqrstuvwx'
const OTHER_DID = 'did:plc:zyxwvutsrqponmlkjihgfedc'
const HANDLE = 'ollim-tester.test'
const OTHER_HANDLE = 'other-tester.test'

const b64url = (data: Buffer | string) => Buffer.from(data).toString('base64url')
const sha256 = (text: string) => createHash('sha256').update(text).digest()
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// ───────────── 가짜 Bluesky ─────────────

interface Proof {
  payload: { htm: string; htu: string; jti: string; iat: number; nonce?: string; ath?: string }
  /** 증명에 쓴 공개 열쇠의 지문(RFC 7638). 토큰이 이 열쇠에 묶인다. */
  jkt: string
}

/** DPoP 증명(JWT)을 풀고 서명까지 확인한다. 틀리면 null */
function readProof(header: string | string[] | undefined): Proof | null {
  if (typeof header !== 'string') return null
  const [h, p, sig] = header.split('.')
  try {
    const head = JSON.parse(Buffer.from(h, 'base64url').toString())
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString())
    if (head.typ !== 'dpop+jwt' || head.alg !== 'ES256' || !head.jwk || head.jwk.d) return null
    const key = createPublicKey({ key: head.jwk, format: 'jwk' })
    if (!verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))) return null
    const { crv, kty, x, y } = head.jwk
    return { payload, jkt: b64url(sha256(JSON.stringify({ crv, kty, x, y }))) }
  } catch {
    return null
  }
}

async function readRaw(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

async function startFakeBluesky() {
  const AS_NONCE = 'as-nonce-1'
  const RS_NONCE = 'rs-nonce-1'
  const codes = new Map<string, { challenge: string; redirectUri: string; scope: string; jkt: string }>()
  const access = new Map<string, { jkt: string; valid: boolean }>()
  const refresh = new Map<string, { jkt: string; scope: string; used: boolean }>()
  let lastPar: { form: URLSearchParams; jkt: string } | null = null
  let counter = 0
  let base = ''

  const fake = {
    base: '',
    par: [] as URLSearchParams[],
    asAttempts: 0,
    xrpc: [] as { nsid: string; body: Buffer; contentType: string }[],
    issued: [] as string[],
    revoked: [] as string[],
    refreshes: 0,
    invalidGrants: 0,
    refreshDelay: 0,
    /** 사용자가 Bluesky 화면에서 '허락'을 누른 것처럼 돌아올 주소의 쿼리를 만든다. */
    authorize(): URLSearchParams {
      assert.ok(lastPar, 'PAR 요청이 먼저 와야 한다')
      const code = `code-${++counter}`
      codes.set(code, {
        challenge: lastPar.form.get('code_challenge') ?? '',
        redirectUri: lastPar.form.get('redirect_uri') ?? '',
        scope: lastPar.form.get('scope') ?? '',
        jkt: lastPar.jkt,
      })
      return new URLSearchParams({ iss: base, state: lastPar.form.get('state') ?? '', code })
    },
    deny(): URLSearchParams {
      assert.ok(lastPar)
      return new URLSearchParams({ iss: base, state: lastPar.form.get('state') ?? '', error: 'access_denied', error_description: 'denied' })
    },
    expireAccessTokens() {
      for (const info of access.values()) info.valid = false
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }

  const issueTokens = (jkt: string, scope: string) => {
    const accessToken = `at-${++counter}-${randomBytes(4).toString('hex')}`
    const refreshToken = `rt-${counter}-${randomBytes(4).toString('hex')}`
    access.set(accessToken, { jkt, valid: true })
    refresh.set(refreshToken, { jkt, scope, used: false })
    fake.issued.push(accessToken, refreshToken)
    return { access_token: accessToken, token_type: 'DPoP', expires_in: 3600, refresh_token: refreshToken, scope, sub: DID }
  }

  const server = createServer(async (req, res) => {
    const json = (status: number, data: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(data))
    }
    const url = new URL(req.url ?? '/', base)
    const raw = await readRaw(req)

    // 신원: 핸들 → DID → DID 문서(PDS 주소)
    if (url.pathname === '/xrpc/com.atproto.identity.resolveHandle') {
      const did = { [HANDLE]: DID, [OTHER_HANDLE]: OTHER_DID }[url.searchParams.get('handle') ?? '']
      return did ? json(200, { did }) : json(400, { error: 'InvalidRequest', message: 'Unable to resolve handle' })
    }
    const docDid = decodeURIComponent(url.pathname).slice(1)
    if (docDid === DID || docDid === OTHER_DID) {
      return json(200, {
        '@context': ['https://www.w3.org/ns/did/v1'],
        id: docDid,
        alsoKnownAs: [`at://${docDid === DID ? HANDLE : OTHER_HANDLE}`],
        verificationMethod: [],
        service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: base }],
      })
    }
    if (url.pathname === '/.well-known/oauth-protected-resource') return json(200, { resource: base, authorization_servers: [base] })
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        pushed_authorization_request_endpoint: `${base}/oauth/par`,
        revocation_endpoint: `${base}/oauth/revoke`,
        require_pushed_authorization_requests: true,
        response_types_supported: ['code'],
        response_modes_supported: ['query', 'fragment', 'form_post'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        token_endpoint_auth_signing_alg_values_supported: ['ES256'],
        scopes_supported: ['atproto', 'transition:generic'],
        subject_types_supported: ['public'],
        authorization_response_iss_parameter_supported: true,
        request_parameter_supported: false,
        request_uri_parameter_supported: true,
        require_request_uri_registration: true,
        dpop_signing_alg_values_supported: ['ES256'],
        client_id_metadata_document_supported: true,
        protected_resources: [base],
      })
    }

    // 로그인 서버: PAR·토큰·폐기. 서명이 맞는 DPoP 증명과 서버가 준 nonce가 있어야 한다.
    if (['/oauth/par', '/oauth/token', '/oauth/revoke'].includes(url.pathname)) {
      fake.asAttempts++
      const proof = readProof(req.headers.dpop)
      if (!proof || proof.payload.htm !== 'POST' || proof.payload.htu !== `${base}${url.pathname}`) return json(400, { error: 'invalid_dpop_proof' })
      if (proof.payload.nonce !== AS_NONCE) return json(400, { error: 'use_dpop_nonce', error_description: 'nonce required' }, { 'DPoP-Nonce': AS_NONCE })
      const form = new URLSearchParams(raw.toString())
      if (url.pathname === '/oauth/par') {
        fake.par.push(form)
        lastPar = { form, jkt: proof.jkt }
        return json(201, { request_uri: `urn:ietf:params:oauth:request_uri:req-${++counter}`, expires_in: 300 })
      }
      if (url.pathname === '/oauth/revoke') {
        fake.revoked.push(form.get('token') ?? '')
        return json(200, {})
      }
      if (form.get('grant_type') === 'authorization_code') {
        const code = codes.get(form.get('code') ?? '')
        codes.delete(form.get('code') ?? '')
        const pkceOk = code && b64url(sha256(form.get('code_verifier') ?? '')) === code.challenge
        if (!code || !pkceOk || code.redirectUri !== form.get('redirect_uri') || code.jkt !== proof.jkt) return json(400, { error: 'invalid_grant' })
        return json(200, issueTokens(proof.jkt, code.scope))
      }
      if (form.get('grant_type') === 'refresh_token') {
        const token = refresh.get(form.get('refresh_token') ?? '')
        await delay(fake.refreshDelay)
        if (!token || token.used || token.jkt !== proof.jkt) {
          fake.invalidGrants++
          return json(400, { error: 'invalid_grant', error_description: 'refresh token replayed' })
        }
        token.used = true
        fake.refreshes++
        return json(200, issueTokens(proof.jkt, token.scope))
      }
      return json(400, { error: 'unsupported_grant_type' })
    }

    // PDS: 같은 열쇠의 DPoP 증명(토큰 해시 ath 포함)과 함께 온 토큰만 받는다.
    if (url.pathname.startsWith('/xrpc/')) {
      const proof = readProof(req.headers.dpop)
      const auth = req.headers.authorization ?? ''
      const token = auth.startsWith('DPoP ') ? auth.slice(5) : ''
      if (!proof || proof.payload.htm !== req.method || proof.payload.htu !== `${base}${url.pathname}`) return json(400, { error: 'InvalidDPoP' })
      if (proof.payload.nonce !== RS_NONCE) {
        return json(401, { error: 'use_dpop_nonce' }, { 'WWW-Authenticate': 'DPoP error="use_dpop_nonce"', 'DPoP-Nonce': RS_NONCE })
      }
      const info = access.get(token)
      if (!info || info.jkt !== proof.jkt || proof.payload.ath !== b64url(sha256(token))) {
        return json(401, { error: 'InvalidToken' }, { 'WWW-Authenticate': 'DPoP error="invalid_token"' })
      }
      if (!info.valid) {
        return json(401, { error: 'invalid_token', message: 'expired' }, { 'WWW-Authenticate': 'DPoP error="invalid_token", error_description="expired"' })
      }
      const nsid = url.pathname.slice('/xrpc/'.length)
      fake.xrpc.push({ nsid, body: raw, contentType: String(req.headers['content-type'] ?? '') })
      if (nsid === 'com.atproto.repo.uploadBlob') {
        return json(200, { blob: { $type: 'blob', ref: { $link: 'bafkreiexampleblob' }, mimeType: req.headers['content-type'], size: raw.length } })
      }
      if (nsid === 'com.atproto.repo.createRecord') {
        const input = JSON.parse(raw.toString())
        return json(200, { uri: `at://${input.repo}/${input.collection}/3kpost${++counter}`, cid: 'bafyreiexamplecid' })
      }
      if (nsid === 'app.bsky.notification.listNotifications') {
        const fan = { did: OTHER_DID, handle: 'fan.test', displayName: '팬' }
        const parent = { uri: `at://${DID}/app.bsky.feed.post/3kparent`, cid: 'bafyreiparent' }
        return json(200, {
          notifications: [{
            uri: `at://${OTHER_DID}/app.bsky.feed.post/3kreply`, cid: 'bafyreireply', author: fan, reason: 'reply',
            record: { text: '좋은 글이에요', reply: { root: parent, parent } }, indexedAt: new Date().toISOString(),
          }],
        })
      }
      return json(400, { error: 'MethodNotImplemented' })
    }
    return json(404, { error: 'NotFound' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.base = base
  return fake
}

// ───────────── 준비 ─────────────

// 공개 프로필·게시물(public.api.bsky.app)은 가짜 응답으로 바꾼다. 다른 주소는 그대로 보낸다.
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.origin !== 'https://public.api.bsky.app') return realFetch(input, init)
  const body = url.pathname.endsWith('app.bsky.actor.getProfile')
    ? { did: DID, handle: HANDLE, displayName: '올림 테스트', avatar: 'https://cdn.example.com/a.jpg', followersCount: 42, followsCount: 7, postsCount: 3 }
    : { feed: [] }
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

let fake: Awaited<ReturnType<typeof startFakeBluesky>>
let t: Awaited<ReturnType<typeof setup>>
let brandId = 0
let accountId = 0
const others: Ctx[] = []

before(async () => {
  fake = await startFakeBluesky()
  setBlueskyOAuthTestOptions({ allowHttp: true, plcDirectoryUrl: fake.base, handleResolver: fake.base })
  t = await setup({ baseUrl: ORIGIN })
  brandId = (await t.call<Brand[]>('GET', '/api/brands')).data[0].id
})

after(async () => {
  for (const ctx of others) ctx.db.close()
  t?.close()
  await fake?.close()
  setBlueskyOAuthTestOptions(null)
  globalThis.fetch = realFetch
})

const callback = (query: URLSearchParams) => t.app.fetch(new Request(`${CALLBACK}?${query}`))
const accountRow = (id = accountId) => getAccount(t.ctx, id) as AccountRow

// ───────────── 테스트 ─────────────

test('이 PC에서 열면 Bluesky 로그인을 루프백 방식(로그인 유지 14일)으로 쓸 수 있다', async () => {
  const state = (await t.call<AppState>('GET', '/api/state')).data
  assert.deepEqual(state.bluesky_oauth, { available: true, mode: 'loopback', session_days: LOOPBACK_SESSION_DAYS, reason: '' })
})

test('시작: PAR로 좁은 권한만 요청하고, 인가 요청은 암호화해 저장한다', async () => {
  const start = await t.call<{ url: string }>('POST', '/api/bluesky/oauth/start', { brand_id: brandId, handle: HANDLE })
  assert.equal(start.status, 200, JSON.stringify(start.data))
  const url = new URL(start.data.url)
  assert.equal(`${url.origin}${url.pathname}`, `${fake.base}/oauth/authorize`)
  assert.match(url.searchParams.get('request_uri') ?? '', /^urn:ietf:params:oauth:request_uri:/)

  const par = fake.par.at(-1)!
  assert.equal(par.get('scope'), BLUESKY_OAUTH_SCOPE)
  assert.equal(par.get('redirect_uri'), CALLBACK, '루프백 방식은 127.0.0.1로 돌아온다')
  assert.equal(par.get('code_challenge_method'), 'S256')
  assert.equal(par.get('login_hint'), HANDLE)
  const clientId = new URL(par.get('client_id') ?? '')
  assert.equal(clientId.origin, 'http://localhost')
  assert.equal(clientId.searchParams.get('scope'), BLUESKY_OAUTH_SCOPE)
  assert.ok(fake.asAttempts >= 2, '서버가 준 DPoP nonce를 받아 다시 보낸다')

  const states = t.ctx.db.all<{ value: string }>('SELECT value FROM bluesky_oauth_states')
  assert.equal(states.length, 1)
  assert.match(states[0].value, /^v1:/, 'PKCE 검증값과 DPoP 비밀 열쇠는 암호화해 둔다')
})

test('돌아오기: 쿠키 없이 127.0.0.1로 와도 계정을 연결하고, 토큰은 암호화해 저장한다', async () => {
  const back = await callback(fake.authorize())
  assert.equal(back.status, 302)
  assert.equal(back.headers.get('location'), `${ORIGIN}/connections?bluesky=connected`)

  const row = t.ctx.db.get<AccountRow>("SELECT * FROM accounts WHERE external_id = ? AND mode = 'live'", DID)
  assert.ok(row)
  accountId = row.id
  assert.equal(row.handle, HANDLE)
  assert.equal(row.auth, 'oauth')
  assert.equal(row.status, 'ok', row.status_message)
  const days = ((row.auth_expires_at ?? 0) - Date.now()) / 86_400_000
  assert.ok(days > LOOPBACK_SESSION_DAYS - 0.1 && days <= LOOPBACK_SESSION_DAYS, '이 PC 방식은 14일 뒤 끝난다')
  assert.deepEqual(
    t.ctx.secrets.decryptJson(row.credentials),
    { auth: 'oauth', did: DID, client: fake.par[0].get('client_id') },
    '비밀번호는 저장하지 않고, 어느 클라이언트로 받은 로그인인지 적어 둔다',
  )

  const session = t.ctx.db.value<string>('SELECT value FROM bluesky_oauth_sessions WHERE did = ?', DID) ?? ''
  assert.match(session, /^v1:/)
  for (const token of fake.issued) assert.equal(session.includes(token), false, '토큰이 그대로 보이면 안 된다')
  assert.equal(t.ctx.db.value<number>('SELECT COUNT(*) FROM bluesky_oauth_states'), 0, '쓴 인가 요청은 지운다')

  // 첫 동기화에서 DPoP로 알림을 읽어 인박스에 넣었다.
  assert.ok(fake.xrpc.some((x) => x.nsid === 'app.bsky.notification.listNotifications'))
  assert.equal(t.ctx.db.value<number>('SELECT COUNT(*) FROM inbox_items WHERE account_id = ?', accountId), 1)

  const brands = (await t.call<Brand[]>('GET', '/api/brands')).data
  const summary = brands.flatMap((b) => b.accounts).find((a) => a.id === accountId)
  assert.equal(summary?.auth, 'oauth')
  assert.equal(summary?.auth_expires_at, row.auth_expires_at)
})

test('게시: 사진 올리기와 글 만들기가 DPoP로 묶인 토큰으로 나간다', async () => {
  const connector = liveConnector('bluesky')!
  const posted = await connector.publish(liveRef(t.ctx, accountRow()), {
    text: '안녕하세요 #올림',
    media: [{ kind: 'image', mime: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex'), alt: '그림' }],
    link: '',
  })
  assert.match(posted.externalId, new RegExp(`^at://${DID}/app\\.bsky\\.feed\\.post/`))
  const upload = fake.xrpc.findLast((x) => x.nsid === 'com.atproto.repo.uploadBlob')
  assert.equal(upload?.contentType, 'image/png')
  const create = fake.xrpc.findLast((x) => x.nsid === 'com.atproto.repo.createRecord')
  const input = JSON.parse(create?.body.toString() ?? '{}')
  assert.equal(input.repo, DID)
  assert.equal(input.collection, 'app.bsky.feed.post')
  assert.equal(input.record.embed.images.length, 1)
})

test('토큰이 끝나면 갱신하고, 두 프로세스가 동시에 갱신해도 갱신 토큰을 두 번 쓰지 않는다', async () => {
  // 같은 데이터 폴더를 여는 두 번째 '프로세스'(MCP stdio 역할)
  const second = await openContext({ demo: true, baseUrl: ORIGIN })
  others.push(second)
  fake.expireAccessTokens()
  fake.refreshDelay = 300
  const before = fake.refreshes
  const connector = liveConnector('bluesky')!
  const [a, b] = await Promise.all([
    connector.publish(liveRef(t.ctx, accountRow()), { text: '첫째', media: [], link: '' }),
    connector.publish(liveRef(second, getAccount(second, accountId)), { text: '둘째', media: [], link: '' }),
  ])
  fake.refreshDelay = 0
  assert.ok(a.externalId && b.externalId)
  assert.ok(fake.refreshes > before, '토큰을 갱신했다')
  assert.equal(fake.invalidGrants, 0, '같은 갱신 토큰을 두 번 쓰면 로그인이 끊긴다')
  assert.ok(t.ctx.db.value('SELECT 1 FROM bluesky_oauth_sessions WHERE did = ?', DID), '로그인은 그대로 남아 있다')
  assert.equal(accountRow().status, 'ok')
})

test('잠금: 두 프로세스의 같은 이름 잠금은 한 번에 하나만 들어간다', async () => {
  const second = others[0]
  let inside = 0
  let most = 0
  const work = async () => {
    inside++
    most = Math.max(most, inside)
    await delay(40)
    inside--
  }
  await Promise.all([processLock(t.ctx)('same', work), processLock(second)('same', work), processLock(t.ctx)('same', work)])
  assert.equal(most, 1)
  assert.equal(t.ctx.db.value<number>('SELECT COUNT(*) FROM locks'), 0, '끝나면 잠금을 푼다')
})

test('올림 주소(PUBLIC_URL)가 바뀌면 로그인을 지우지 않고 다시 연결하라고 알린다', async () => {
  // 같은 데이터 폴더를 https 주소로 연 경우(예: .env를 바꿨거나 MCP와 웹 서버의 설정이 다를 때)
  const moved = await openContext({ demo: true, baseUrl: 'https://ollim.example.com' })
  others.push(moved)
  const before = fake.xrpc.length
  await assert.rejects(
    liveConnector('bluesky')!.publish(liveRef(moved, getAccount(moved, accountId)), { text: '주소가 바뀐 뒤', media: [], link: '' }),
    (error: Error & { auth?: boolean }) => /PUBLIC_URL/.test(error.message) && error.auth === true,
  )
  assert.equal(fake.xrpc.length, before, 'Bluesky에 요청을 보내지 않는다')
  assert.ok(t.ctx.db.value('SELECT 1 FROM bluesky_oauth_sessions WHERE did = ?', DID), '저장한 로그인은 그대로 남는다')
})

test('실패: 사용자가 거절하거나, 오래됐거나, 다른 계정으로 로그인하면 이유 코드와 함께 돌아간다', async () => {
  await t.call('POST', '/api/bluesky/oauth/start', { brand_id: brandId, handle: HANDLE })
  let back = await callback(fake.deny())
  assert.equal(back.headers.get('location'), `${ORIGIN}/connections?bluesky_error=denied`)

  back = await callback(new URLSearchParams({ iss: fake.base, state: 'no-such-state', code: 'x' }))
  assert.equal(back.headers.get('location'), `${ORIGIN}/connections?bluesky_error=expired`)

  // 앱 비밀번호로 연결한 다른 계정을 바꾸려다 Bluesky 화면에서 다른 계정(DID)으로 로그인한 경우
  const otherId = t.ctx.db.run(
    `INSERT INTO accounts (brand_id, network, mode, handle, external_id, credentials, created_at) VALUES (?, 'bluesky', 'live', ?, ?, ?, ?)`,
    brandId, OTHER_HANDLE, OTHER_DID, t.ctx.secrets.encryptJson({ appPassword: 'dummy-for-test', service: 'https://bsky.social' }), Date.now(),
  ).lastId
  const start = await t.call('POST', '/api/bluesky/oauth/start', { brand_id: brandId, account_id: otherId })
  assert.equal(start.status, 200, JSON.stringify(start.data))
  assert.equal(fake.par.at(-1)?.get('login_hint'), OTHER_HANDLE, '다시 연결할 계정으로 로그인하라고 알려 준다')
  back = await callback(fake.authorize())
  assert.equal(back.headers.get('location'), `${ORIGIN}/connections?bluesky_error=mismatch`)
  assert.equal(getAccount(t.ctx, otherId).auth, '', '다른 계정은 그대로 둔다')
  assert.ok(t.ctx.db.value('SELECT 1 FROM bluesky_oauth_sessions WHERE did = ?', DID), '이미 Bluesky 로그인으로 연결된 계정의 로그인은 남는다')
  await t.call('DELETE', `/api/accounts/${otherId}`)
})

test('연결 해제: Bluesky에 폐기를 요청하고 저장한 토큰을 지운다', async () => {
  const revokedBefore = fake.revoked.length
  const removed = await t.call('DELETE', `/api/accounts/${accountId}`)
  assert.equal(removed.status, 200, JSON.stringify(removed.data))
  assert.ok(fake.revoked.length > revokedBefore, '폐기 요청을 보냈다')
  assert.equal(t.ctx.db.value<number>('SELECT COUNT(*) FROM bluesky_oauth_sessions'), 0)
})

test('앱 비밀번호로 연결한 계정은 Bluesky 로그인으로 바꾸고 앱 비밀번호를 지운다', async () => {
  const id = t.ctx.db.run(
    `INSERT INTO accounts (brand_id, network, mode, handle, external_id, credentials, created_at)
     VALUES (?, 'bluesky', 'live', ?, ?, ?, ?)`,
    brandId, HANDLE, DID, t.ctx.secrets.encryptJson({ appPassword: 'dummy-for-test', service: 'https://bsky.social' }), Date.now(),
  ).lastId
  const brands = (await t.call<Brand[]>('GET', '/api/brands')).data
  assert.equal(brands.flatMap((b) => b.accounts).find((a) => a.id === id)?.auth, 'password')

  const start = await t.call('POST', '/api/bluesky/oauth/start', { brand_id: brandId, account_id: id })
  assert.equal(start.status, 200, JSON.stringify(start.data))
  const back = await callback(fake.authorize())
  assert.equal(back.headers.get('location'), `${ORIGIN}/connections?bluesky=upgraded`)
  const row = getAccount(t.ctx, id)
  assert.equal(row.auth, 'oauth')
  assert.deepEqual(t.ctx.secrets.decryptJson(row.credentials), { auth: 'oauth', did: DID, client: fake.par.at(-1)?.get('client_id') })
})

test('주소가 이 PC도 https도 아니면 Bluesky 로그인을 막고 까닭을 알려 준다', async () => {
  const lan = await setup()
  try {
    const state = (await lan.call<AppState>('GET', '/api/state')).data
    assert.equal(state.bluesky_oauth.available, false)
    const start = await lan.call<{ error: string }>('POST', '/api/bluesky/oauth/start', { brand_id: brandId })
    assert.equal(start.status, 400)
    assert.match(start.data.error, /앱 비밀번호/)
    assert.equal((await lan.call('GET', '/api/bluesky/oauth/client-metadata.json')).status, 404)
  } finally {
    lan.close()
  }
})

test('https 공개 주소면 기밀 클라이언트 정보와 공개 열쇠만 내보인다', async () => {
  const web = await setup({ baseUrl: 'https://ollim.example.com' })
  try {
    const state = (await web.call<AppState>('GET', '/api/state')).data
    assert.deepEqual(state.bluesky_oauth, { available: true, mode: 'web', session_days: null, reason: '' })
    const metadata = (await web.call<Record<string, unknown>>('GET', '/api/bluesky/oauth/client-metadata.json')).data
    assert.equal(metadata.client_id, 'https://ollim.example.com/api/bluesky/oauth/client-metadata.json')
    assert.deepEqual(metadata.redirect_uris, ['https://ollim.example.com/api/bluesky/oauth/callback'])
    assert.equal(metadata.token_endpoint_auth_method, 'private_key_jwt')
    assert.equal(metadata.dpop_bound_access_tokens, true)
    assert.equal(metadata.scope, BLUESKY_OAUTH_SCOPE)
    const jwks = (await web.call<{ keys: Record<string, string>[] }>('GET', '/api/bluesky/oauth/jwks.json')).data
    assert.equal(jwks.keys.length, 1)
    assert.equal(jwks.keys[0].crv, 'P-256')
    assert.equal('d' in jwks.keys[0], false, '비밀 열쇠 부분은 내보이지 않는다')
    assert.match(web.ctx.db.setting('bluesky_oauth_key') ?? '', /^v1:/, '서명 열쇠는 암호화해 둔다')
  } finally {
    web.close()
  }
})

test('예전 DB(로그인 방식 열·OAuth 표가 없던 때)를 열면 열과 표를 더하고, 앱 비밀번호 계정은 그대로 쓴다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ollim-upgrade-'))
  try {
    // 지금 스키마에서 이번에 더한 열·표를 빼고 CHECK도 예전으로 되돌려 0.3.0 무렵의 DB를 만든다.
    const fresh = new Db(join(dir, 'new.db'))
    const objects = fresh.raw.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'index', rowid").all() as { name: string; sql: string }[]
    fresh.close()
    const old = new DatabaseSync(join(dir, 'old.db'))
    for (const { name, sql } of objects) {
      if (['bluesky_oauth_states', 'bluesky_oauth_sessions', 'locks'].includes(name)) continue
      old.exec(sql
        .replace(/\n\s*-- 실제 계정의 로그인 방식[^\n]*\n\s*auth TEXT NOT NULL DEFAULT '',\n\s*auth_expires_at INTEGER,/, '')
        .replace("CHECK (mode IN ('demo','live','manual'))", "CHECK (mode IN ('demo','live'))")
        .replace("'publishing','manual','published','partial','failed'", "'publishing','published','partial','failed'")
        .replace("('pending','publishing','manual','published','failed')", "('pending','publishing','published','failed')"))
    }
    old.exec(`
      INSERT INTO brands (id, name, color, timezone, created_at) VALUES (1, '시험', '#5b4be0', 'Asia/Seoul', 0);
      INSERT INTO accounts (id, brand_id, network, mode, handle, external_id, credentials, created_at) VALUES (1, 1, 'bluesky', 'live', 'old.bsky.social', 'did:plc:old', 'v1:xxxx', 0);
    `)
    const before = (old.prepare("SELECT name FROM pragma_table_info('accounts')").all() as { name: string }[]).map((c) => c.name)
    assert.equal(before.includes('auth'), false)
    old.close()

    const db = new Db(join(dir, 'old.db'))
    try {
      const row = db.get<AccountRow>('SELECT * FROM accounts WHERE id = 1')!
      assert.equal(row.auth, '')
      assert.equal(row.auth_expires_at, null)
      assert.equal(row.credentials, 'v1:xxxx', '저장해 둔 자격 증명은 그대로 남는다')
      assert.equal(toAccountSummary(row).auth, 'password')
      assert.match(db.value<string>("SELECT sql FROM sqlite_master WHERE name = 'accounts'") ?? '', /'manual'/, '다른 이전(직접 게시)도 함께 된다')
      for (const table of ['bluesky_oauth_states', 'bluesky_oauth_sessions', 'locks']) {
        assert.ok(db.value("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table), table)
      }
      db.run("UPDATE accounts SET auth = 'oauth', auth_expires_at = 1 WHERE id = 1")
    } finally {
      db.close()
    }
    // 두 번째로 열어도 문제없다(열을 다시 더하지 않는다).
    new Db(join(dir, 'old.db')).close()
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 윈도에서는 파일 잠금이 늦게 풀릴 수 있다.
    }
  }
})
