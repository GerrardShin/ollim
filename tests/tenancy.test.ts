// 여러 사용자가 각자 쓰는 올림 검사.
// - 다른 사용자의 브랜드·계정·게시물·인박스·리포트·스마트 링크·경쟁사·파일·API 키에 화면 API와 MCP 어느 쪽으로도 닿지 못한다.
// - 관리자 전용 설정은 일반 사용자에게 막혀 있다.
// - AI는 사용자마다 자기 키가 있어야 쓴다(관리자의 키나 환경 변수 키를 빌려 쓰지 않는다).
// - 탈퇴하면 그 사람의 데이터와 파일이 모두 지워지고, 관리자는 이용을 멈추거나 지울 수 있다.
// - 예전 DB(한 사람이 쓰던 0.6 이전)를 열면 기존 데이터가 첫 사용자(관리자)의 것으로 옮겨진다.

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createApp } from '../server/app.ts'
import { hashPassword } from '../server/auth.ts'
import { openContext } from '../server/context.ts'
import { Db } from '../server/db.ts'
import type { Ctx } from '../server/domain.ts'
import type { AdminUser, AiStatus, AppState, Brand, McpInfo, SignupSettings } from '../server/types.ts'

const BASE = 'http://test.local'
const ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SMTP_HOST', 'ANTHROPIC_API_KEY', 'XAI_API_KEY', 'OLLIM_AI_PROVIDER']

let ctx: Ctx
let app: ReturnType<typeof createApp>
let dir: string

class Browser {
  readonly cookies = new Map<string, string>()

  async go(method: string, path: string, body?: unknown | FormData) {
    const headers: Record<string, string> = {}
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    if (method !== 'GET') headers['x-requested-with'] = 'ollim'
    const form = body instanceof FormData
    if (body !== undefined && !form) headers['content-type'] = 'application/json'
    const response = await app.fetch(new Request(`${BASE}${path}`, {
      method, headers, body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
    }))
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

async function login(email: string, password: string) {
  const browser = new Browser()
  assert.equal((await browser.json('POST', '/api/login', { email, password })).status, 200, `${email} 로그인`)
  return browser
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(64).fill(7)])

async function upload(browser: Browser): Promise<string> {
  const form = new FormData()
  form.append('file', new File([PNG], 'pic.png', { type: 'image/png' }))
  const response = await browser.go('POST', '/api/media', form)
  assert.equal(response.status, 200)
  return ((await response.json()) as { url: string }).url
}

/** 한 사용자가 브랜드와 그 아래 데이터(계정·직접 게시 대기 글·경쟁사·인박스·리포트·스마트 링크·파일)를 만든다. */
async function seed(browser: Browser, name: string) {
  const brand = (await browser.json<Brand>('POST', '/api/brands', { name, color: '#5b4be0', timezone: 'Asia/Seoul' })).data
  const account = (await browser.json('POST', `/api/brands/${brand.id}/accounts`, { network: 'instagram', mode: 'demo', handle: `${name}.shop` })).data
  const naver = (await browser.json('POST', `/api/brands/${brand.id}/accounts`, { network: 'naver_blog', mode: 'manual', handle: `${name}blog` })).data
  const media = await upload(browser)
  const draft = (await browser.json('POST', `/api/brands/${brand.id}/planned`, {
    text: `${name}의 비밀 초안`, media: [{ url: media, kind: 'image', alt: '' }], account_ids: [account.id], scheduled_at: null, status: 'draft',
  })).data.post
  const manualPost = (await browser.json('POST', `/api/brands/${brand.id}/planned`, {
    text: `${name}의 블로그 글\n\n본문`, media: [], account_ids: [naver.id], scheduled_at: null, status: 'draft',
  })).data.post
  const published = (await browser.json('POST', `/api/planned/${manualPost.id}/publish`)).data
  const target = published.targets[0]
  const competitor = (await browser.json('POST', `/api/brands/${brand.id}/competitors`, { network: 'instagram', handle: `${name}rival` })).data
  const item = ctx.db.run(
    "INSERT INTO inbox_items (account_id, kind, external_id, author_handle, text, received_at) VALUES (?, 'comment', ?, 'fan', ?, ?)",
    account.id, `ext-${name}`, `${name}에게 온 댓글`, Date.now(),
  ).lastId
  const report = (await browser.json('POST', `/api/brands/${brand.id}/reports`, {
    title: `${name} 리포트`, from: '2026-11-01', to: '2026-11-30', account_ids: [], ai_summary: false,
  })).data
  const page = (await browser.json('PUT', `/api/brands/${brand.id}/link-page`, {
    slug: `${name}-links`, title: name, bio: '', avatar_url: '', theme: 'light', items: [{ label: '홈', url: 'https://example.com', active: true }],
  })).data
  return { brand, account, naver, media, draft, target, competitor, item, report, page }
}

let admin: Browser
let member: Browser
let mine: Awaited<ReturnType<typeof seed>>
let theirs: Awaited<ReturnType<typeof seed>>

before(async () => {
  for (const name of ENV_KEYS) delete process.env[name]
  dir = mkdtempSync(join(tmpdir(), 'ollim-tenancy-'))
  process.env.DATA_DIR = dir
  process.env.OLLIM_KEY_STORE ??= 'file'
  ctx = await openContext({ demo: false, baseUrl: BASE })
  app = createApp(ctx, { secureCookie: false })
  admin = new Browser()
  assert.equal((await admin.json('POST', '/api/setup', { name: '운영자', email: 'admin@example.com', password: 'admin-password-1' })).status, 200)
  ctx.db.run(
    "INSERT INTO users (email, name, pw_hash, created_at, role) VALUES ('member@example.com', '회원', ?, ?, 'member')",
    await hashPassword('member-password-1'), Date.now(),
  )
  member = await login('member@example.com', 'member-password-1')
  theirs = await seed(admin, 'admin')
  mine = await seed(member, 'member')
})

after(() => {
  ctx.db.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // 윈도에서는 파일 잠금이 늦게 풀릴 수 있다. 임시 폴더라 남아도 괜찮다.
  }
})

test('역할: 첫 관리자는 admin, 가입한 사람은 member이고 각자 자기 브랜드만 본다', async () => {
  assert.equal((await admin.json<AppState>('GET', '/api/state')).data.user?.role, 'admin')
  assert.equal((await member.json<AppState>('GET', '/api/state')).data.user?.role, 'member')
  const memberBrands = (await member.json<Brand[]>('GET', '/api/brands')).data
  assert.deepEqual(memberBrands.map((b) => b.name), ['member'])
  assert.equal('owner_id' in memberBrands[0], false)
  assert.deepEqual((await admin.json<Brand[]>('GET', '/api/brands')).data.map((b) => b.name), ['admin'])
})

test('다른 사용자의 데이터에는 화면 API 어느 경로로도 닿지 못한다(모두 없음 404)', async () => {
  const t = theirs
  const planned = { text: '가로채기', media: [], account_ids: [t.account.id], scheduled_at: null, status: 'draft' }
  const attempts: [string, string, unknown?][] = [
    ['GET', `/api/brands/${t.brand.id}/overview`],
    ['PATCH', `/api/brands/${t.brand.id}`, { name: '바꿈' }],
    ['DELETE', `/api/brands/${t.brand.id}`],
    ['POST', `/api/brands/${t.brand.id}/accounts`, { network: 'x', mode: 'demo', handle: 'intruder' }],
    ['PATCH', `/api/accounts/${t.account.id}`, { status: 'paused' }],
    ['POST', `/api/accounts/${t.account.id}/sync`],
    ['GET', `/api/accounts/${t.account.id}/analytics`],
    ['DELETE', `/api/accounts/${t.account.id}`],
    ['GET', `/api/brands/${t.brand.id}/posts`],
    ['GET', `/api/brands/${t.brand.id}/planned`],
    ['POST', `/api/brands/${t.brand.id}/planned`, planned],
    ['POST', `/api/brands/${t.brand.id}/planned/validate`, planned],
    ['PATCH', `/api/planned/${t.draft.id}`, planned],
    ['POST', `/api/planned/${t.draft.id}/publish`],
    ['POST', `/api/planned/${t.draft.id}/duplicate`],
    ['DELETE', `/api/planned/${t.draft.id}`],
    ['POST', `/api/targets/${t.target.id}/manual-done`, {}],
    ['POST', `/api/targets/${t.target.id}/manual-undo`],
    ['GET', `/api/brands/${t.brand.id}/competitors`],
    ['POST', `/api/brands/${t.brand.id}/competitors`, { network: 'x', handle: 'spy' }],
    ['POST', `/api/competitors/${t.competitor.id}/sync`],
    ['DELETE', `/api/competitors/${t.competitor.id}`],
    ['GET', `/api/brands/${t.brand.id}/inbox`],
    ['POST', `/api/inbox/${t.item}/reply`, { text: '안녕' }],
    ['GET', `/api/brands/${t.brand.id}/link-page`],
    ['PUT', `/api/brands/${t.brand.id}/link-page`, { slug: 'stolen', title: 'x', bio: '', avatar_url: '', theme: 'light', items: [] }],
    ['GET', `/api/brands/${t.brand.id}/link-page/stats`],
    ['GET', `/api/brands/${t.brand.id}/reports`],
    ['POST', `/api/brands/${t.brand.id}/reports`, { title: 'x', from: '2026-11-01', to: '2026-11-30', account_ids: [], ai_summary: false }],
    ['GET', `/api/reports/${t.report.id}`],
    ['DELETE', `/api/reports/${t.report.id}`],
    ['POST', '/api/bluesky/oauth/start', { brand_id: t.brand.id }],
    ['POST', '/api/ai/compose', { brand_id: t.brand.id, brief: '글', account_ids: [t.account.id] }],
    ['POST', '/api/ai/improve', { brand_id: t.brand.id, text: '글', instruction: '짧게' }],
    ['POST', '/api/ai/insights', { brand_id: t.brand.id }],
    ['POST', '/api/ai/reply', { inbox_id: t.item }],
  ]
  for (const [method, path, body] of attempts) {
    const result = await member.json(method, path, body)
    assert.equal(result.status, 404, `${method} ${path} → ${result.status} ${JSON.stringify(result.data).slice(0, 120)}`)
  }
  // 같은 조회를 주인이 하면 된다(404가 경로 오류가 아니라 주인이 아니어서 나왔다는 확인).
  for (const [method, path] of attempts.filter(([method]) => method === 'GET')) {
    assert.equal((await admin.json(method, path)).status, 200, `주인의 ${method} ${path}`)
  }
  // 여러 개를 한꺼번에 바꾸는 요청은 남의 항목을 건너뛴다.
  assert.deepEqual((await member.json('POST', '/api/inbox/mark', { ids: [t.item], status: 'archived' })).data, { updated: 0 })

  // 내 브랜드 글에 남의 계정이나 남이 올린 파일을 붙일 수 없다.
  const withTheirAccount = await member.json('POST', `/api/brands/${mine.brand.id}/planned`, { ...planned, account_ids: [t.account.id] })
  assert.equal(withTheirAccount.status, 400)
  const withTheirFile = await member.json('POST', `/api/brands/${mine.brand.id}/planned`, {
    text: '사진', media: [{ url: t.media, kind: 'image', alt: '' }], account_ids: [mine.account.id], scheduled_at: null, status: 'draft',
  })
  assert.equal(withTheirFile.status, 400)
  assert.match(withTheirFile.data.error, /첨부 파일을 찾을 수 없습니다/)

  // 관리자의 데이터는 그대로다.
  const adminPosts = (await admin.json<any[]>('GET', `/api/brands/${t.brand.id}/planned`)).data
  assert.ok(adminPosts.some((p) => p.id === t.draft.id && p.text === 'admin의 비밀 초안'))
  assert.equal((await admin.json('GET', `/api/reports/${t.report.id}`)).status, 200)
  assert.equal(ctx.db.value('SELECT status FROM accounts WHERE id = ?', t.account.id), 'ok')
  assert.equal(ctx.db.value('SELECT status FROM inbox_items WHERE id = ?', t.item), 'new')
  assert.equal(ctx.db.value('SELECT status FROM post_targets WHERE id = ?', t.target.id), 'manual')
  // 스마트 링크 공개 페이지는 원래대로 누구나 볼 수 있다.
  assert.equal((await new Browser().go('GET', `/l/${theirs.page.slug}`)).status, 200)
})

test('활동 기록과 API 키도 사용자마다 따로다', async () => {
  const activity = (await member.json<{ detail: string; action: string }[]>('GET', '/api/activity?limit=200')).data
  assert.ok(activity.length > 0)
  assert.ok(activity.every((row) => !row.detail.includes('admin')), '관리자의 활동이 보이면 안 된다')
  assert.ok(activity.some((row) => row.action === '브랜드 만들기'))

  const adminKey = (await admin.json<{ id: number }>('POST', '/api/keys', { name: '관리자 키', scope: 'write' })).data
  const memberKey = (await member.json<{ id: number }>('POST', '/api/keys', { name: '회원 키', scope: 'read' })).data
  assert.deepEqual((await member.json<{ id: number }[]>('GET', '/api/keys')).data.map((k) => k.id), [memberKey.id])
  assert.equal((await member.json('DELETE', `/api/keys/${adminKey.id}`)).status, 404)
  assert.equal((await admin.json<{ id: number }[]>('GET', '/api/keys')).data.some((k) => k.id === adminKey.id), true)
})

test('MCP: API 키 주인의 브랜드만 보이고, 남의 ID를 넣으면 없다고 답한다', async () => {
  const key = (await member.json<{ key: string }>('POST', '/api/keys', { name: 'MCP 쓰기', scope: 'write' })).data.key
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: async (input, init) => app.fetch(new Request(input, init)),
  })
  const client = new Client({ name: 'tenancy-test', version: '1.0.0' })
  await client.connect(transport)
  const text = (result: Awaited<ReturnType<Client['callTool']>>) => (result.content as { text: string }[]).map((c) => c.text).join('\n')

  const brands = JSON.parse(text(await client.callTool({ name: 'list_brands', arguments: {} }))) as { brand_id: number; name: string }[]
  assert.deepEqual(brands.map((b) => b.name), ['member'])

  const calls: [string, Record<string, unknown>][] = [
    ['get_analytics_overview', { brand_id: theirs.brand.id }],
    ['list_planned_posts', { brand_id: theirs.brand.id }],
    ['get_inbox', { brand_id: theirs.brand.id }],
    ['list_reports', { brand_id: theirs.brand.id }],
    ['get_account_analytics', { account_id: theirs.account.id }],
    ['create_post', { brand_id: mine.brand.id, account_ids: [theirs.account.id], text: '가로채기', mode: 'draft' }],
    ['delete_post', { post_id: theirs.draft.id }],
    ['reply_to_inbox', { item_id: theirs.item, text: '안녕' }],
  ]
  for (const [name, args] of calls) {
    const result = await client.callTool({ name, arguments: args })
    assert.equal(result.isError, true, `${name}는 실패해야 한다: ${text(result).slice(0, 100)}`)
    assert.match(text(result), /찾을 수 없습니다|입력값|계정이 아닙니다/, name)
  }
  assert.ok(ctx.db.get('SELECT 1 FROM posts WHERE id = ?', theirs.draft.id), '남의 글은 그대로 남아 있어야 한다')
  await client.close()
})

test('관리자 전용 설정과 사용자 관리는 일반 사용자에게 막혀 있다', async () => {
  for (const [method, path, body] of [
    ['GET', '/api/google'], ['PUT', '/api/google', { client_id: 'x.apps.googleusercontent.com', client_secret: 'secret-123' }], ['DELETE', '/api/google'],
    ['GET', '/api/mail'], ['PUT', '/api/mail', { host: 'smtp.example.com', port: 465, security: 'ssl', user: '' }], ['DELETE', '/api/mail'], ['POST', '/api/mail/test'],
    ['GET', '/api/admin/signup'], ['PUT', '/api/admin/signup', { open: true, operator_name: 'x', operator_email: 'x@example.com', brand_limit: 3, storage_mb: 500 }],
    ['GET', '/api/admin/users'], ['POST', '/api/admin/users/1/disable'], ['DELETE', '/api/admin/users/1'],
  ] as [string, string, unknown?][]) {
    assert.equal((await member.json(method, path, body)).status, 403, `${method} ${path}`)
  }
  // MCP stdio 안내(이 PC의 경로)는 관리자에게만 준다.
  const memberInfo = (await member.json<McpInfo>('GET', '/api/mcp-info')).data
  assert.equal(memberInfo.stdio_command, null)
  assert.equal(memberInfo.project_dir, null)
  assert.equal(typeof (await admin.json<McpInfo>('GET', '/api/mcp-info')).data.stdio_command, 'string')
})

test('AI는 사용자마다 자기 키가 있어야 쓴다(관리자 키나 환경 변수 키를 빌려 쓰지 않는다)', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-only-env-value-for-admin'
  try {
    assert.equal((await admin.json<AiStatus>('GET', '/api/ai/status')).data.available, true, '환경 변수 키는 관리자에게만')
    const memberAi = (await member.json<AiStatus>('GET', '/api/ai/status')).data
    assert.equal(memberAi.available, false)
    assert.equal(memberAi.source, null)
    assert.equal((await member.json<AppState>('GET', '/api/state')).data.ai.available, false)
    const compose = await member.json<{ error: string }>('POST', '/api/ai/compose', { brand_id: mine.brand.id, brief: '새 메뉴', account_ids: [mine.account.id] })
    assert.equal(compose.status, 400)
    assert.match(compose.data.error, /내 Claude API 키가 필요합니다/)
    const report = await member.json('POST', `/api/brands/${mine.brand.id}/reports`, { title: 'AI', from: '2026-11-01', to: '2026-11-30', account_ids: [], ai_summary: true })
    assert.equal(report.status, 400)
  } finally {
    delete process.env.ANTHROPIC_API_KEY
  }
  // 회원이 넣은 키는 회원에게만 쓰인다.
  assert.equal((await member.json<AiStatus>('PUT', '/api/ai/key', { provider: 'grok', apiKey: 'xai-member-key-0000000000000000' })).data.available, true)
  assert.equal((await admin.json<AiStatus>('GET', '/api/ai/status')).data.providers.find((p) => p.id === 'grok')?.available, false)
  assert.equal(ctx.db.setting('xai_api_key'), undefined)
})

test('일반 사용자는 정해진 수의 브랜드만 만들고, 마지막 하나는 지울 수 없다', async () => {
  assert.equal((await admin.json<SignupSettings>('PUT', '/api/admin/signup', { open: false, operator_name: '', operator_email: '', brand_limit: 2, storage_mb: 500 })).status, 200)
  assert.equal((await member.json('POST', '/api/brands', { name: '두번째' })).status, 200)
  const third = await member.json<{ error: string }>('POST', '/api/brands', { name: '세번째' })
  assert.equal(third.status, 409)
  assert.match(third.data.error, /2개까지/)
  // 관리자는 한도가 없다.
  assert.equal((await admin.json('POST', '/api/brands', { name: '관리자 둘' })).status, 200)
  assert.equal((await admin.json('POST', '/api/brands', { name: '관리자 셋' })).status, 200)
  // 지울 때는 내 브랜드 수만 센다.
  const second = (await member.json<Brand[]>('GET', '/api/brands')).data.find((b) => b.name === '두번째')!
  assert.equal((await member.json('DELETE', `/api/brands/${second.id}`)).status, 200)
  assert.equal((await member.json('DELETE', `/api/brands/${mine.brand.id}`)).status, 409)
})

test('관리자는 사용자 목록만 보고, 일반 사용자의 이용을 멈추거나 다시 켤 수 있다', async () => {
  const users = (await admin.json<AdminUser[]>('GET', '/api/admin/users')).data
  const memberRow = users.find((u) => u.email === 'member@example.com')!
  assert.equal(memberRow.role, 'member')
  assert.equal(memberRow.brands, 1)
  assert.ok(memberRow.storage_bytes > 0)
  assert.equal(JSON.stringify(users).includes('비밀 초안'), false, '목록에 브랜드 안 내용은 없다')
  const adminRow = users.find((u) => u.email === 'admin@example.com')!
  assert.equal((await admin.json('POST', `/api/admin/users/${adminRow.id}/disable`)).status, 400, '자기 자신은 멈출 수 없다')

  const key = (await member.json<{ key: string }>('POST', '/api/keys', { name: '멈춤 확인', scope: 'read' })).data.key
  assert.equal((await admin.json('POST', `/api/admin/users/${memberRow.id}/disable`)).status, 200)
  assert.equal((await member.json('GET', '/api/brands')).status, 401, '멈추면 바로 로그아웃된다')
  const relogin = await new Browser().json<{ error: string }>('POST', '/api/login', { email: 'member@example.com', password: 'member-password-1' })
  assert.equal(relogin.status, 403)
  const mcp = await app.fetch(new Request(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }))
  assert.equal(mcp.status, 401, '멈춘 사용자의 API 키도 막힌다')

  assert.equal((await admin.json('POST', `/api/admin/users/${memberRow.id}/enable`)).status, 200)
  member = await login('member@example.com', 'member-password-1')
  assert.equal((await member.json('GET', '/api/brands')).status, 200)
})

test('탈퇴하면 브랜드·글·파일·키·설정이 모두 지워지고, 하나뿐인 관리자는 탈퇴할 수 없다', async () => {
  const memberId = ctx.db.value<number>("SELECT id FROM users WHERE email = 'member@example.com'")!
  const files = ctx.db.all<{ file: string }>('SELECT file FROM media WHERE user_id = ?', memberId).map((r) => join(ctx.mediaDir, r.file))
  assert.ok(files.length > 0 && files.every((file) => existsSync(file)))
  assert.equal((await member.json('DELETE', '/api/me', { confirm: 'wrong@example.com' })).status, 400)
  assert.equal((await member.json('DELETE', '/api/me', { confirm: 'MEMBER@example.com' })).status, 200)
  assert.equal(ctx.db.get('SELECT 1 FROM users WHERE id = ?', memberId), undefined)
  assert.equal(ctx.db.value('SELECT COUNT(*) FROM brands WHERE owner_id = ?', memberId), 0)
  assert.equal(ctx.db.value('SELECT COUNT(*) FROM posts WHERE brand_id = ?', mine.brand.id), 0)
  assert.equal(ctx.db.value('SELECT COUNT(*) FROM api_keys WHERE user_id = ?', memberId), 0)
  assert.equal(ctx.db.value('SELECT COUNT(*) FROM user_settings WHERE user_id = ?', memberId), 0)
  assert.equal(ctx.db.value('SELECT COUNT(*) FROM activity WHERE user_id = ?', memberId), 0)
  assert.ok(files.every((file) => !existsSync(file)), '올린 파일도 지운다')
  assert.equal((await member.json('GET', '/api/brands')).status, 401)
  // 관리자의 데이터는 그대로이고, 하나뿐인 관리자는 탈퇴할 수 없다.
  assert.ok(existsSync(join(ctx.mediaDir, theirs.media.replace('/media/', ''))))
  const refused = await admin.json<{ error: string }>('DELETE', '/api/me', { confirm: 'admin@example.com' })
  assert.equal(refused.status, 409)
})

test('예전 DB(한 사람이 쓰던 때)를 열면 데이터와 AI 설정이 첫 사용자(관리자)에게 옮겨진다', () => {
  const file = join(dir, 'legacy.db')
  const old = new DatabaseSync(file)
  old.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, pw_hash TEXT NOT NULL, created_at INTEGER NOT NULL, google_sub TEXT, google_email TEXT);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
    CREATE TABLE brands (id INTEGER PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, timezone TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', voice TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
    CREATE TABLE api_keys (id INTEGER PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, scope TEXT NOT NULL CHECK (scope IN ('read','write')), created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER);
    CREATE TABLE activity (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', brand_id INTEGER);
    CREATE TABLE media (id INTEGER PRIMARY KEY, file TEXT NOT NULL UNIQUE, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL);
    INSERT INTO users VALUES (7, 'owner@example.com', '주인', 'x', 1, NULL, NULL);
    INSERT INTO brands VALUES (3, '옛 브랜드', '#5b4be0', 'Asia/Seoul', '', '', 1);
    INSERT INTO api_keys VALUES (1, '옛 키', 'ollim_abc', 'hash', 'write', 1, NULL, NULL);
    INSERT INTO activity VALUES (1, 1, '주인', '설정', '', NULL);
    INSERT INTO media VALUES (1, '${'a'.repeat(32)}.png', 'p.png', 'image/png', 10, 1);
    INSERT INTO settings VALUES ('ai_provider', 'grok'), ('xai_api_key', 'v1:암호문'), ('ai_model_grok', 'grok-4.3');
  `)
  old.close()

  for (let round = 0; round < 2; round++) {
    // 두 번 열어도(웹 서버와 MCP가 함께 열어도) 한 번만 옮긴다.
    const db = new Db(file)
    assert.equal(db.value('SELECT role FROM users WHERE id = 7'), 'admin')
    assert.equal(db.value('SELECT owner_id FROM brands WHERE id = 3'), 7)
    assert.equal(db.value('SELECT user_id FROM api_keys WHERE id = 1'), 7)
    assert.equal(db.value('SELECT user_id FROM activity WHERE id = 1'), 7)
    assert.equal(db.value('SELECT user_id FROM media WHERE id = 1'), 7)
    assert.equal(db.userSetting(7, 'ai_provider'), 'grok')
    assert.equal(db.userSetting(7, 'xai_api_key'), 'v1:암호문')
    assert.equal(db.userSetting(7, 'ai_model_grok'), 'grok-4.3')
    assert.equal(db.setting('xai_api_key'), undefined)
    assert.ok(db.setting('migrated_tenancy'))
    db.close()
  }
})
