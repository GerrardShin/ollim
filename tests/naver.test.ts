// 네이버 블로그 직접 게시(manual) 시험.
// 올림은 네이버에 접속하지 않는다: 게시하면 '직접 게시 대기'가 되고, 사용자가 직접 발행한 뒤 완료로 표시한다.

import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Db } from '../server/db.ts'
import {
  COMPETITOR_NETWORK_IDS, NETWORKS, hashtagsInOrder, isNaverBlogPostUrl, naverWriteUrl, normalizeNaverBlogId, profileUrl, splitTitleBody,
} from '../server/networks.ts'
import { postStatusOf, processDue, upcomingPosts } from '../server/planner.ts'
import { syncDue } from '../server/sync.ts'
import type { AccountSummary, Brand, CompetitorComparison, PlannedPost, SaveResult, ValidationIssue } from '../server/types.ts'
import { BASE, setup } from './helpers.ts'

let env: Awaited<ReturnType<typeof setup>>
let cafe: Brand
let blog: AccountSummary

before(async () => {
  env = await setup()
  cafe = (await env.call<Brand[]>('GET', '/api/brands')).data[0]
})

after(() => env.close())

const accountOf = (network: string) => cafe.accounts.find((a) => a.network === network)!

/** fetch를 바꿔 끼워 외부 접속을 세고 막는다(올림이 네이버나 다른 곳에 접속하지 않는지 본다). */
async function countingFetch<T>(run: () => Promise<T>): Promise<{ result: T; calls: string[] }> {
  const original = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input instanceof Request ? input.url : input))
    throw new Error('시험 중에는 외부에 접속하지 않습니다.')
  }) as typeof fetch
  try {
    return { result: await run(), calls }
  } finally {
    globalThis.fetch = original
  }
}

async function newPost(text: string, accountIds: number[], extra: Record<string, unknown> = {}) {
  const saved = await env.call<SaveResult>('POST', `/api/brands/${cafe.id}/planned`, {
    text, media: [], account_ids: accountIds, scheduled_at: null, status: 'draft', ...extra,
  })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  return saved.data.post
}

// ───────────── 네트워크 규칙 ─────────────

test('네트워크 규칙: 네이버 블로그는 직접 게시, 첨부 필수 아님, 지표 제공 안 함', () => {
  const info = NETWORKS.naver_blog
  assert.equal(info.label, '네이버 블로그')
  assert.equal(info.color, '#03C75A')
  assert.equal(info.live, 'manual')
  assert.equal(info.mediaRequired, 'none')
  assert.deepEqual(info.kinds, ['text', 'image', 'link'])
  assert.deepEqual(info.metrics, { impressions: false, reach: false, saves: false, videoViews: false })
  assert.match(info.liveNote, /API/)
  assert.ok(info.maxChars >= 10_000)
  assert.equal(profileUrl('naver_blog', 'my_blog'), 'https://blog.naver.com/my_blog')
  assert.equal(naverWriteUrl('my_blog'), 'https://blog.naver.com/my_blog?Redirect=Write&')
  assert.ok(!COMPETITOR_NETWORK_IDS.includes('naver_blog'))
  assert.ok(COMPETITOR_NETWORK_IDS.includes('bluesky'))
})

test('블로그 아이디: 영문·숫자·_·-만, 블로그 주소를 붙여넣어도 아이디만 남긴다', () => {
  assert.equal(normalizeNaverBlogId('my_blog-01'), 'my_blog-01')
  assert.equal(normalizeNaverBlogId('  @myblog '), 'myblog')
  assert.equal(normalizeNaverBlogId('https://blog.naver.com/myblog'), 'myblog')
  assert.equal(normalizeNaverBlogId('https://m.blog.naver.com/myblog/223000000000'), 'myblog')
  assert.equal(normalizeNaverBlogId('blog.naver.com/myblog?Redirect=Write&'), 'myblog')
  // 흔히 복사하는 글 주소(PostView)는 blogId 값이 아이디다.
  assert.equal(normalizeNaverBlogId('https://m.blog.naver.com/PostView.naver?blogId=myblog&logNo=223000000000'), 'myblog')
  assert.equal(normalizeNaverBlogId('https://blog.naver.com/PostView.naver?isHttpsRedirect=true&blogId=my_blog-01&logNo=1'), 'my_blog-01')
  assert.equal(normalizeNaverBlogId('https://blog.naver.com/PostView.naver?blogId=bad.id'), null)
  for (const bad of ['', '내블로그', 'my blog', 'my.blog', 'a/b', 'https://example.com/myblog', 'x'.repeat(51)]) {
    assert.equal(normalizeNaverBlogId(bad), null, bad)
  }
})

test('게시 주소: https://blog.naver.com/ 또는 https://m.blog.naver.com/ 만', () => {
  assert.ok(isNaverBlogPostUrl('https://blog.naver.com/myblog/223000000000'))
  assert.ok(isNaverBlogPostUrl('https://m.blog.naver.com/myblog/223000000000'))
  for (const bad of ['http://blog.naver.com/myblog/1', 'https://blog.naver.com.example.com/x', 'https://example.com/blog.naver.com/', 'javascript:alert(1)', 'blog.naver.com/myblog']) {
    assert.equal(isNaverBlogPostUrl(bad), false, bad)
  }
})

test('제목·본문 나누기: 첫 줄이 제목, 문단·빈 줄·해시태그는 본문에 그대로', () => {
  assert.deepEqual(splitTitleBody('  딸기 라테 출시  \r\n\r\n첫 문단\r\n\r\n둘째 문단 #신메뉴\n'), { title: '딸기 라테 출시', body: '첫 문단\n\n둘째 문단 #신메뉴' })
  assert.deepEqual(splitTitleBody('제목만'), { title: '제목만', body: '' })
  assert.deepEqual(splitTitleBody('\n본문만'), { title: '', body: '본문만' })
  assert.deepEqual(hashtagsInOrder('본문 #라떼 #Cafe_Morak #라떼 #2024'), ['라떼', 'Cafe_Morak'])
})

test('게시물 상태 계산: 대기 > 실패 > 직접 게시 대기 > 게시됨', () => {
  assert.equal(postStatusOf(['manual']), 'manual')
  assert.equal(postStatusOf(['manual', 'published']), 'manual')
  assert.equal(postStatusOf(['published', 'published']), 'published')
  assert.equal(postStatusOf(['manual', 'failed']), 'partial')
  assert.equal(postStatusOf(['manual', 'published', 'failed']), 'partial')
  assert.equal(postStatusOf(['failed']), 'failed')
  assert.equal(postStatusOf(['manual', 'pending']), 'publishing')
  assert.equal(postStatusOf([]), 'failed')
})

// ───────────── 계정 추가 ─────────────

test('계정 추가: 블로그 아이디만 받고 자격 증명은 받지 않는다(체험 모드에서도 같은 방식)', async () => {
  const path = `/api/brands/${cafe.id}/accounts`
  const withPassword = await env.call<{ error: string }>('POST', path, { network: 'naver_blog', mode: 'manual', handle: 'cafe_blog', credentials: { password: 'secret' } })
  assert.equal(withPassword.status, 400)
  assert.match(withPassword.data.error, /로그인 정보/)
  assert.equal((await env.call('POST', path, { network: 'naver_blog', mode: 'manual', handle: '카페 블로그' })).status, 400)
  assert.equal((await env.call('POST', path, { network: 'naver_blog', mode: 'demo', handle: 'cafe_blog' })).status, 400)
  assert.equal((await env.call('POST', path, { network: 'naver_blog', mode: 'live', handle: 'cafe_blog' })).status, 400)
  // Bluesky는 심사 없이 자동 게시가 되므로 직접 게시로는 추가하지 않는다.
  assert.equal((await env.call('POST', path, { network: 'bluesky', mode: 'manual', handle: 'cafe.bsky.social' })).status, 400)

  const { result: added, calls } = await countingFetch(() =>
    env.call<AccountSummary>('POST', path, { network: 'naver_blog', mode: 'manual', handle: 'https://blog.naver.com/cafe_blog', display_name: '카페 블로그' }))
  assert.equal(added.status, 200, JSON.stringify(added.data))
  assert.deepEqual(calls, [])
  blog = added.data
  assert.equal(blog.mode, 'manual')
  assert.equal(blog.handle, 'cafe_blog')
  assert.equal(blog.display_name, '카페 블로그')
  assert.equal(blog.status, 'ok')
  assert.equal(blog.followers, 0)
  assert.equal(blog.last_synced_at, null)
  assert.equal(blog.profile_url, 'https://blog.naver.com/cafe_blog')
  assert.equal(env.ctx.db.value<string>('SELECT credentials FROM accounts WHERE id = ?', blog.id), '')
  // 가상 지표·인박스를 만들지 않는다.
  for (const table of ['account_daily', 'network_posts', 'inbox_items']) {
    assert.equal(env.ctx.db.value<number>(`SELECT COUNT(*) FROM ${table} WHERE account_id = ?`, blog.id), 0, table)
  }
  assert.equal((await env.call('POST', path, { network: 'naver_blog', mode: 'manual', handle: 'cafe_blog' })).status, 409)
  cafe = (await env.call<Brand[]>('GET', '/api/brands')).data[0]
})

test('동기화·경쟁사·분석: 제공 안 함으로 처리하고 계정을 오류로 만들지 않는다', async () => {
  const sync = await env.call<{ error: string }>('POST', `/api/accounts/${blog.id}/sync`)
  assert.equal(sync.status, 400)
  assert.match(sync.data.error, /제공하지 않습니다/)
  await countingFetch(() => syncDue(env.ctx, Date.now() + 86_400_000))
  const row = env.ctx.db.get<{ status: string; status_message: string; last_synced_at: number | null }>(
    'SELECT status, status_message, last_synced_at FROM accounts WHERE id = ?', blog.id,
  )
  assert.deepEqual({ ...row }, { status: 'ok', status_message: '', last_synced_at: null })

  const competitor = await env.call<{ error: string }>('POST', `/api/brands/${cafe.id}/competitors`, { network: 'naver_blog', handle: 'rival_blog' })
  assert.equal(competitor.status, 400)
  assert.match(competitor.data.error, /경쟁사 비교를 제공하지 않습니다/)
  const comparison = (await env.call<CompetitorComparison>('GET', `/api/brands/${cafe.id}/competitors?network=naver_blog`)).data
  assert.ok(!comparison.networks.includes('naver_blog'))
  assert.notEqual(comparison.network, 'naver_blog')

  const overview = (await env.call<{ accounts: { account: { id: number } }[] }>('GET', `/api/brands/${cafe.id}/overview`)).data
  assert.ok(!overview.accounts.some((a) => a.account.id === blog.id))
})

// ───────────── 검사 ─────────────

test('검사: 첫 줄(제목)이나 본문이 비면 오류, 사진이 있으면 직접 넣으라는 경고', async () => {
  const validate = (body: Record<string, unknown>) =>
    env.call<ValidationIssue[]>('POST', `/api/brands/${cafe.id}/planned/validate`, { media: [], account_ids: [blog.id], scheduled_at: Date.now() + 86_400_000, status: 'scheduled', ...body })
  const noTitle = (await validate({ text: '\n본문만 있습니다' })).data
  assert.ok(noTitle.some((i) => i.level === 'error' && i.account_id === blog.id && i.message.includes('제목')))
  const noBody = (await validate({ text: '제목만 있습니다' })).data
  assert.ok(noBody.some((i) => i.level === 'error' && i.message.includes('본문')))
  const ok = (await validate({ text: '딸기 라테 출시\n\n오늘부터 판매합니다. #신메뉴' })).data
  assert.ok(!ok.some((i) => i.level === 'error'), JSON.stringify(ok))
  // 계정별 문구가 있으면 그 문구로 검사한다.
  const override = (await validate({ text: '제목만', overrides: { [blog.id]: '블로그 제목\n블로그 본문' } })).data
  assert.ok(!override.some((i) => i.level === 'error'), JSON.stringify(override))
  // 초안 저장은 미완성 글도 받도록 경고로만 알린다.
  const draft = (await validate({ text: '제목만', status: 'draft', scheduled_at: null })).data
  assert.ok(draft.length > 0 && draft.every((i) => i.level === 'warning'))

  const image = env.ctx.db.value<string>("SELECT media FROM posts WHERE media != '[]' LIMIT 1")
  const media = JSON.parse(image ?? '[]').slice(0, 1)
  assert.equal(media.length, 1, '체험 데이터에 사진 첨부 글이 있어야 한다')
  const withPhoto = (await validate({ text: '사진 있는 글\n본문', media })).data
  assert.ok(withPhoto.some((i) => i.level === 'warning' && i.message.includes('사진이 복사되지 않으니')))
})

// ───────────── 게시 흐름 ─────────────

test('즉시 게시: 네이버 대상은 API·시뮬레이터 없이 직접 게시 대기, 다른 대상은 그대로 게시', async () => {
  const x = accountOf('x').id
  const post = await newPost('딸기 라테 출시\n\n오늘부터 판매합니다.\n\n#신메뉴', [x, blog.id])
  const { result, calls } = await countingFetch(() => env.call<PlannedPost>('POST', `/api/planned/${post.id}/publish`))
  assert.equal(result.status, 200, JSON.stringify(result.data))
  assert.deepEqual(calls, [])
  const published = result.data
  assert.equal(published.status, 'manual')
  const naver = published.targets.find((t) => t.account_id === blog.id)!
  assert.equal(naver.status, 'manual')
  assert.equal(naver.url, '')
  assert.equal(naver.published_at, null)
  assert.equal(published.targets.find((t) => t.account_id === x)!.status, 'published')
  // 시뮬레이터(demoPublish)가 분석 데이터에 글을 넣지 않았다.
  assert.equal(env.ctx.db.value<number>('SELECT COUNT(*) FROM network_posts WHERE post_target_id = ?', naver.id), 0)
  // 직접 게시 대기 목록·대시보드에 보인다.
  const waiting = (await env.call<PlannedPost[]>('GET', `/api/brands/${cafe.id}/planned?status=manual`)).data
  assert.ok(waiting.some((p) => p.id === post.id))
  const upcoming = (await env.call<{ upcoming: PlannedPost[] }>('GET', `/api/brands/${cafe.id}/overview`)).data.upcoming
  assert.equal(upcoming[0].id, post.id)
  // 직접 게시 대기 글은 고칠 수 없고, 남은 대상이 직접 게시뿐이면 다시 게시할 것이 없다.
  assert.equal((await env.call('PATCH', `/api/planned/${post.id}`, { text: '바꿈\n본문', media: [], account_ids: [blog.id], scheduled_at: null, status: 'draft' })).status, 409)
  assert.equal((await env.call('POST', `/api/planned/${post.id}/publish`)).status, 409)
})

test('예약 시각이 되면 스케줄러가 네이버 대상을 직접 게시 대기로 바꾼다', async () => {
  const soon = Date.now() + 60_000
  const post = await newPost('예약한 블로그 글\n본문입니다.', [blog.id], { scheduled_at: soon, status: 'scheduled' })
  assert.equal(post.status, 'scheduled')
  const { calls } = await countingFetch(() => processDue(env.ctx, soon + 1000))
  assert.deepEqual(calls, [])
  const after = (await env.call<PlannedPost[]>('GET', `/api/brands/${cafe.id}/planned?status=manual`)).data.find((p) => p.id === post.id)
  assert.ok(after)
  assert.equal(after.targets[0].status, 'manual')
  assert.equal(after.targets[0].attempts, 1)
})

test('섞인 대상: 실패가 있으면 직접 게시 대기가 남아 있어도 일부 실패로 보인다', async () => {
  const threads = accountOf('threads').id
  const soon = Date.now() + 60_000
  const post = await newPost('섞인 글\n본문입니다.', [threads, blog.id], { scheduled_at: soon, status: 'scheduled' })
  // 예약 뒤에 계정을 일시정지하면 그 계정은 실패한다.
  env.ctx.db.run("UPDATE accounts SET status = 'paused' WHERE id = ?", threads)
  try {
    await processDue(env.ctx, soon + 1000)
  } finally {
    env.ctx.db.run("UPDATE accounts SET status = 'ok' WHERE id = ?", threads)
  }
  const result = (await env.call<PlannedPost[]>('GET', `/api/brands/${cafe.id}/planned?status=partial`)).data.find((p) => p.id === post.id)
  assert.ok(result, '일부 실패여야 한다')
  assert.equal(result.targets.find((t) => t.account_id === threads)!.status, 'failed')
  assert.equal(result.targets.find((t) => t.account_id === blog.id)!.status, 'manual')
  // 글 상태가 '일부 실패'여도 네이버에 직접 올릴 차례인 것을 놓치지 않게 대기 목록과 대시보드에 보인다.
  const waiting = (await env.call<PlannedPost[]>('GET', `/api/brands/${cafe.id}/planned?status=manual`)).data
  assert.ok(waiting.some((p) => p.id === post.id), '직접 게시 대기 목록에 있어야 한다')
  assert.ok(upcomingPosts(env.ctx, cafe.id, 50).some((p) => p.id === post.id), '다가오는 예약에 있어야 한다')
  // 실패한 계정만 다시 올리면 직접 게시 대기만 남는다.
  const retried = (await env.call<PlannedPost>('POST', `/api/planned/${post.id}/publish`)).data
  assert.equal(retried.status, 'manual')
})

test('게시 완료·되돌리기: 주소 검사, 권한, 상태 다시 계산, 활동 기록', async () => {
  const post = await newPost('완료 시험\n본문입니다.', [blog.id])
  const published = (await env.call<PlannedPost>('POST', `/api/planned/${post.id}/publish`)).data
  const target = published.targets[0]
  const done = `/api/targets/${target.id}/manual-done`

  assert.equal((await env.call('POST', done, {}, { anonymous: true })).status, 401)
  assert.equal((await env.call('POST', done, {}, { noHeader: true })).status, 403)
  for (const url of ['http://blog.naver.com/cafe_blog/1', 'https://example.com/post', 'https://blog.naver.com.example.com/1']) {
    assert.equal((await env.call('POST', done, { url })).status, 400, url)
  }
  assert.equal((await env.call('POST', '/api/targets/999999/manual-done', {})).status, 404)
  // 직접 게시 계정이 아닌 대상은 완료로 표시할 수 없다.
  const xTarget = env.ctx.db.value<number>("SELECT t.id FROM post_targets t JOIN accounts a ON a.id = t.account_id WHERE a.mode = 'demo' LIMIT 1")
  assert.equal((await env.call('POST', `/api/targets/${xTarget}/manual-done`, {})).status, 400)

  const url = 'https://m.blog.naver.com/cafe_blog/223000000001'
  const marked = await env.call<PlannedPost>('POST', done, { url })
  assert.equal(marked.status, 200, JSON.stringify(marked.data))
  assert.equal(marked.data.status, 'published')
  assert.equal(marked.data.targets[0].status, 'published')
  assert.equal(marked.data.targets[0].url, url)
  assert.ok(marked.data.published_at)
  assert.equal((await env.call('POST', done, {})).status, 409)
  assert.equal(env.ctx.db.value<string>("SELECT actor FROM activity WHERE action = '직접 게시 완료' ORDER BY id DESC LIMIT 1"), '체험 사용자')

  const undo = await env.call<PlannedPost>('POST', `/api/targets/${target.id}/manual-undo`)
  assert.equal(undo.status, 200)
  assert.equal(undo.data.status, 'manual')
  assert.equal(undo.data.targets[0].status, 'manual')
  assert.equal(undo.data.targets[0].url, '')
  assert.equal(undo.data.published_at, null)
  assert.equal((await env.call('POST', `/api/targets/${target.id}/manual-undo`)).status, 409)
  assert.ok(env.ctx.db.value<number>("SELECT COUNT(*) FROM activity WHERE action = '직접 게시 완료 취소'"))

  // 주소 없이도 완료로 표시할 수 있다.
  const plain = await env.call<PlannedPost>('POST', done, {})
  assert.equal(plain.data.status, 'published')
  assert.equal(plain.data.targets[0].url, '')
})

test('직접 게시 대기만 남은 글에서 블로그 계정을 지우면 초안으로 돌아간다', async () => {
  const other = (await env.call<AccountSummary>('POST', `/api/brands/${cafe.id}/accounts`, { network: 'naver_blog', mode: 'manual', handle: 'temp_blog' })).data
  const post = await newPost('지울 블로그 글\n본문입니다.', [other.id])
  assert.equal((await env.call<PlannedPost>('POST', `/api/planned/${post.id}/publish`)).data.status, 'manual')
  const failures = () => env.ctx.db.value<number>("SELECT COUNT(*) FROM activity WHERE action LIKE '%실패%'")
  const before = failures()
  assert.equal((await env.call('DELETE', `/api/accounts/${other.id}`)).status, 200)
  assert.equal(env.ctx.db.value<string>('SELECT status FROM posts WHERE id = ?', post.id), 'draft')
  // 실제로 실패한 적이 없으니 실패 기록이 생기면 안 된다.
  assert.equal(failures(), before)
})

// ───────────── MCP ─────────────

async function mcpClient(key: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: async (input, init) => env.app.fetch(new Request(input, init)),
  })
  const client = new Client({ name: 'ollim-naver-test', version: '1.0.0' })
  await client.connect(transport)
  return client
}

const textOf = (result: Awaited<ReturnType<Client['callTool']>>) => (result.content as { text: string }[]).map((c) => c.text).join('\n')

test('MCP: 직접 게시 뜻을 알리고, 게시하면 manual, 쓰기 키로만 완료 표시', async () => {
  const writeKey = (await env.call<{ key: string }>('POST', '/api/keys', { name: '네이버 쓰기', scope: 'write' })).data.key
  const readKey = (await env.call<{ key: string }>('POST', '/api/keys', { name: '네이버 읽기', scope: 'read' })).data.key
  const writer = await mcpClient(writeKey)
  const reader = await mcpClient(readKey)
  try {
    assert.match(writer.getInstructions() ?? '', /네이버 블로그/)
    const tools = (await writer.listTools()).tools
    const mark = tools.find((t) => t.name === 'mark_manual_published')
    assert.ok(mark)
    assert.ok(!(await reader.listTools()).tools.some((t) => t.name === 'mark_manual_published'))
    assert.match(tools.find((t) => t.name === 'list_planned_posts')!.description ?? '', /manual/)
    assert.match(tools.find((t) => t.name === 'create_post')!.description ?? '', /첫 줄이 제목/)

    const brands = JSON.parse(textOf(await writer.callTool({ name: 'list_brands', arguments: {} })))
    const mine = brands[0].accounts.find((a: { account_id: number }) => a.account_id === blog.id)
    assert.match(mine.data, /직접 게시/)

    const created = JSON.parse(textOf(await writer.callTool({
      name: 'create_post', arguments: { brand_id: cafe.id, account_ids: [blog.id], text: 'MCP 블로그 글\n\n본문입니다.', mode: 'publish_now' },
    })))
    assert.equal(created.post.status, 'manual')
    assert.equal(created.post.targets[0].status, 'manual')
    assert.match(created.post.targets[0].action_needed, /직접/)

    const listed = JSON.parse(textOf(await reader.callTool({ name: 'list_planned_posts', arguments: { brand_id: cafe.id, status: ['manual'] } })))
    assert.ok(listed.posts.some((p: { post_id: number }) => p.post_id === created.post.post_id))

    const badUrl = await writer.callTool({ name: 'mark_manual_published', arguments: { post_id: created.post.post_id, account_id: blog.id, url: 'https://example.com/x' } })
    assert.equal(badUrl.isError, true)
    const marked = JSON.parse(textOf(await writer.callTool({
      name: 'mark_manual_published', arguments: { post_id: created.post.post_id, account_id: blog.id, url: 'https://blog.naver.com/cafe_blog/223000000002' },
    })))
    assert.equal(marked.post.status, 'published')
    const undone = JSON.parse(textOf(await writer.callTool({ name: 'mark_manual_published', arguments: { post_id: created.post.post_id, account_id: blog.id, undo: true } })))
    assert.equal(undone.post.status, 'manual')

    const analytics = await reader.callTool({ name: 'get_account_analytics', arguments: { account_id: blog.id } })
    assert.equal(analytics.isError, true)
    assert.match(textOf(analytics), /제공하지 않습니다/)
    const competitor = await writer.callTool({ name: 'add_competitor', arguments: { brand_id: cafe.id, network: 'naver_blog', handle: 'rival' } })
    assert.equal(competitor.isError, true)
  } finally {
    await writer.close()
    await reader.close()
  }
})

// ───────────── 예전 DB 고치기 ─────────────

test('예전 DB: CHECK 제약에 manual을 넣고 행·외래 키·색인을 그대로 둔다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ollim-migrate-'))
  try {
    // 지금 스키마를 옛 CHECK 제약으로 되돌려 예전 DB를 만든다.
    const fresh = new Db(join(dir, 'new.db'))
    const objects = fresh.raw.prepare("SELECT type, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'index', rowid").all() as { sql: string }[]
    fresh.close()
    const old = new DatabaseSync(join(dir, 'old.db'))
    for (const { sql } of objects) {
      old.exec(sql
        .replace("CHECK (mode IN ('demo','live','manual'))", "CHECK (mode IN ('demo','live'))")
        .replace("'publishing','manual','published','partial','failed'", "'publishing','published','partial','failed'")
        .replace("('pending','publishing','manual','published','failed')", "('pending','publishing','published','failed')"))
    }
    old.exec(`
      INSERT INTO brands (id, name, color, timezone, created_at) VALUES (1, '시험', '#5b4be0', 'Asia/Seoul', 0);
      INSERT INTO accounts (id, brand_id, network, mode, handle, created_at) VALUES (1, 1, 'x', 'demo', 'old', 0);
      INSERT INTO posts (id, brand_id, text, status, created_at, updated_at) VALUES (1, 1, '옛 글', 'published', 0, 0);
      INSERT INTO post_targets (id, post_id, account_id, status) VALUES (1, 1, 1, 'published');
      INSERT INTO network_posts (account_id, external_id, published_at, post_target_id, updated_at) VALUES (1, 'e1', 0, 1, 0);
      -- 이번 변경과 상관없이 원래부터 어긋나 있던 행. 이것 때문에 이전이 막히면 안 된다.
      PRAGMA foreign_keys = OFF;
      INSERT INTO network_posts (account_id, external_id, published_at, updated_at) VALUES (999, 'orphan', 0, 0);
      PRAGMA foreign_keys = ON;
    `)
    assert.throws(() => old.exec("INSERT INTO accounts (brand_id, network, mode, handle, created_at) VALUES (1, 'naver_blog', 'manual', 'b', 0)"))
    old.close()

    const db = new Db(join(dir, 'old.db'))
    try {
      for (const table of ['accounts', 'posts', 'post_targets']) {
        assert.match(db.value<string>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table) ?? '', /'manual'/, table)
      }
      assert.equal(db.value<string>('SELECT text FROM posts WHERE id = 1'), '옛 글')
      assert.equal(db.value<number>('SELECT post_target_id FROM network_posts WHERE account_id = 1'), 1)
      assert.ok(db.value<string>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'posts_due'"))
      db.run("INSERT INTO accounts (brand_id, network, mode, handle, created_at) VALUES (1, 'naver_blog', 'manual', 'b', 0)")
      db.run("UPDATE posts SET status = 'manual' WHERE id = 1")
      db.run("UPDATE post_targets SET status = 'manual' WHERE id = 1")
      // 외래 키가 다시 켜져 있어 계정을 지우면 대상·게시물 기록도 함께 지워진다.
      db.run('DELETE FROM accounts WHERE id = 1')
      assert.equal(db.value<number>('SELECT COUNT(*) FROM post_targets'), 0)
      assert.equal(db.value<number>('SELECT COUNT(*) FROM network_posts WHERE account_id = 1'), 0)
    } finally {
      db.close()
    }
    // 고치기 전의 DB 사본이 옛 형식 그대로 남는다.
    const backups = readdirSync(dir).filter((name) => /^old\.db\.before-manual-\d+\.bak$/.test(name))
    assert.equal(backups.length, 1)
    const copy = new DatabaseSync(join(dir, backups[0]))
    try {
      assert.equal((copy.prepare('SELECT text FROM posts WHERE id = 1').get() as { text: string }).text, '옛 글')
      assert.doesNotMatch((copy.prepare("SELECT sql FROM sqlite_master WHERE name = 'accounts'").get() as { sql: string }).sql, /'manual'/)
    } finally {
      copy.close()
    }
    // 두 번째로 열 때는 아무것도 바꾸지 않고 사본도 더 만들지 않는다.
    new Db(join(dir, 'old.db')).close()
    assert.equal(readdirSync(dir).filter((name) => name.endsWith('.bak')).length, 1)
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 윈도에서는 파일 잠금이 늦게 풀릴 수 있다.
    }
  }
})
