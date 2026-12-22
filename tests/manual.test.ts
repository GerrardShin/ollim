// 네이버 블로그가 아닌 네트워크의 직접 게시(manual) 시험.
// 앱 심사를 받지 않은 네트워크도 회원이 바로 쓸 수 있게, 올림은 글과 사진을 챙겨 두고 올리는 일은 회원이 한다.
// 네이버 블로그만의 규칙(제목·본문 나누기, 블로그 아이디)은 naver.test.ts에서 본다.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { NETWORKS, NETWORK_IDS, canPublishManually, isManualPostUrl, manualCompose, normalizeManualHandle } from '../server/networks.ts'
import type { Network } from '../server/networks.ts'
import { processDue } from '../server/planner.ts'
import type { AccountSummary, Brand, PlannedPost, SaveResult } from '../server/types.ts'
import { setup } from './helpers.ts'

let env: Awaited<ReturnType<typeof setup>>
let cafe: Brand

before(async () => {
  env = await setup()
  cafe = (await env.call<Brand[]>('GET', '/api/brands')).data[0]
})

after(() => env.close())

/** 직접 게시에서는 올림이 어디에도 접속하지 않아야 한다. 접속하려 하면 주소를 모으고 막는다. */
async function withoutNetwork<T>(run: () => Promise<T>): Promise<{ result: T; calls: string[] }> {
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

const add = (body: Record<string, unknown>) => env.call<AccountSummary & { error?: string }>('POST', `/api/brands/${cafe.id}/accounts`, { mode: 'manual', ...body })

// ───────────── 네트워크 규칙 ─────────────

test('직접 게시는 Bluesky 말고 모든 네트워크에서 된다', () => {
  assert.deepEqual(NETWORK_IDS.filter((n) => !canPublishManually(n)), ['bluesky'])
  // 자동 게시를 지원하지 않는 네트워크는 반드시 직접 게시로라도 쓸 수 있어야 한다.
  for (const network of NETWORK_IDS) {
    if (NETWORKS[network].live !== 'available') assert.ok(canPublishManually(network), network)
  }
})

test('아이디: 프로필 주소를 붙여넣어도 아이디만 남긴다', () => {
  const good: [Network, string, string][] = [
    ['instagram', '@cafe.morak', 'cafe.morak'],
    ['instagram', 'https://www.instagram.com/cafe.morak/', 'cafe.morak'],
    ['instagram', 'instagram.com/cafe.morak?igsh=abc', 'cafe.morak'],
    ['threads', 'https://www.threads.com/@cafe_morak', 'cafe_morak'],
    ['threads', 'https://www.threads.net/@cafe_morak/post/abc', 'cafe_morak'],
    ['x', 'https://twitter.com/cafe_morak', 'cafe_morak'],
    ['x', '  @cafe_morak ', 'cafe_morak'],
    ['linkedin', 'https://www.linkedin.com/in/gildong-hong/', 'gildong-hong'],
    ['linkedin', 'https://kr.linkedin.com/in/%EA%B8%B8%EB%8F%99', '길동'],
    ['linkedin', 'https://www.linkedin.com/company/cafe-morak/posts/', 'cafe-morak'],
    ['youtube', 'https://www.youtube.com/@cafemorak', 'cafemorak'],
    ['youtube', 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv', 'UCabcdefghijklmnopqrstuv'],
    ['tiktok', 'https://www.tiktok.com/@cafe.morak?lang=ko-KR', 'cafe.morak'],
    ['facebook', 'https://www.facebook.com/profile.php?id=100000000000001', '100000000000001'],
    ['facebook', 'https://m.facebook.com/cafemorak', 'cafemorak'],
    ['pinterest', 'https://kr.pinterest.com/cafemorak/', 'cafemorak'],
    ['naver_blog', 'https://blog.naver.com/cafe_blog', 'cafe_blog'],
  ]
  for (const [network, input, expected] of good) assert.equal(normalizeManualHandle(network, input), expected, `${network}: ${input}`)

  const bad: [Network, string][] = [
    ['instagram', ''], ['instagram', '   '], ['instagram', '@'], ['instagram', 'cafe morak'],
    // 다른 SNS의 주소나 비슷하게 꾸민 주소
    ['instagram', 'https://www.threads.com/@cafe'], ['x', 'https://x.com.example.com/cafe'], ['x', 'https://notx.com/cafe'],
    ['instagram', 'https://www.instagram.com/'], ['instagram', '<script>'], ['instagram', 'a'.repeat(101)],
    ['threads', 'https://www.threads.com/%E0%A4%A'],
    ['bluesky', 'cafe.bsky.social'],
  ]
  for (const [network, input] of bad) assert.equal(normalizeManualHandle(network, input), null, `${network}: ${input}`)
})

test('게시 주소: 그 네트워크의 https 주소만', () => {
  const good: [Network, string][] = [
    ['instagram', 'https://www.instagram.com/p/abc/'], ['threads', 'https://www.threads.com/@a/post/1'], ['threads', 'https://www.threads.net/@a/post/1'],
    ['x', 'https://x.com/a/status/1'], ['x', 'https://twitter.com/a/status/1'], ['linkedin', 'https://www.linkedin.com/feed/update/urn:li:share:1/'],
    ['youtube', 'https://youtu.be/abc'], ['youtube', 'https://www.youtube.com/watch?v=abc'], ['tiktok', 'https://vt.tiktok.com/abc/'],
    ['facebook', 'https://m.facebook.com/a/posts/1'], ['pinterest', 'https://pin.it/abc'], ['naver_blog', 'https://m.blog.naver.com/a/1'],
  ]
  for (const [network, url] of good) assert.ok(isManualPostUrl(network, url), `${network}: ${url}`)
  const bad: [Network, string][] = [
    ['instagram', 'http://www.instagram.com/p/abc/'], ['instagram', 'https://instagram.com.example.com/p/abc'], ['instagram', 'https://www.threads.com/@a/post/1'],
    ['instagram', 'https://user@example.com/instagram.com'], ['instagram', 'javascript:alert(1)'], ['x', 'https://'], ['naver_blog', 'https://www.naver.com/a'],
    ['bluesky', 'https://bsky.app/profile/a/post/1'],
  ]
  for (const [network, url] of bad) assert.equal(isManualPostUrl(network, url), false, `${network}: ${url}`)
})

test('글쓰기 주소: Threads·X는 글이 미리 채워지고, 아주 긴 글이면 비운 채로 연다', () => {
  const text = '오늘 볶은 원두 & 신메뉴\n#카페'
  const threads = manualCompose('threads', 'cafe', text)
  assert.equal(threads.prefilled, true)
  const url = new URL(threads.url)
  assert.equal(`${url.origin}${url.pathname}`, 'https://www.threads.com/intent/post')
  assert.equal(url.searchParams.get('text'), text)
  assert.equal(new URL(manualCompose('x', 'cafe', text).url).searchParams.get('text'), text)

  const long = manualCompose('threads', 'cafe', '가'.repeat(5000))
  assert.equal(long.prefilled, false)
  assert.equal(new URL(long.url).searchParams.get('text'), '')

  for (const network of NETWORK_IDS.filter((n) => canPublishManually(n) && n !== 'threads' && n !== 'x')) {
    const { url, prefilled } = manualCompose(network, 'cafe', text)
    assert.equal(prefilled, false, network)
    assert.ok(isManualPostUrl(network, url) || new URL(url).protocol === 'https:', network)
    assert.ok(!url.includes(encodeURIComponent('신메뉴')), `${network}: 글을 채워 주지 않는 곳에는 글을 보내지 않는다`)
  }
})

// ───────────── 계정과 게시 ─────────────

test('계정 추가: 아이디만 받고, 로그인 정보·잘못된 아이디·겹치는 계정은 막는다', async () => {
  const withPassword = await add({ network: 'instagram', handle: 'cafe.new', credentials: { password: 'secret' } })
  assert.equal(withPassword.status, 400)
  assert.match(withPassword.data.error!, /로그인 정보/)
  const wrong = await add({ network: 'instagram', handle: 'https://www.threads.com/@cafe' })
  assert.equal(wrong.status, 400)
  assert.match(wrong.data.error!, /Instagram 아이디/)

  const { result: added, calls } = await withoutNetwork(() => add({ network: 'instagram', handle: 'https://www.instagram.com/cafe.new/', display_name: '카페 새 계정' }))
  assert.equal(added.status, 200, JSON.stringify(added.data))
  assert.deepEqual(calls, [])
  assert.equal(added.data.mode, 'manual')
  assert.equal(added.data.handle, 'cafe.new')
  assert.equal(added.data.display_name, '카페 새 계정')
  assert.equal(added.data.auth, null)
  assert.equal(added.data.profile_url, 'https://www.instagram.com/cafe.new/')
  assert.equal(env.ctx.db.value<string>('SELECT credentials FROM accounts WHERE id = ?', added.data.id), '')
  assert.equal((await add({ network: 'instagram', handle: '@cafe.new' })).status, 409)

  const linkedin = await add({ network: 'linkedin', handle: 'gildong-hong' })
  assert.equal(linkedin.data.profile_url, 'https://www.linkedin.com/in/gildong-hong/')
})

test('예약 시각이 되면 접속 없이 직접 게시 대기가 되고, 그 네트워크 주소로 마무리한다', async () => {
  const account = (await add({ network: 'threads', handle: 'cafe_by_hand' })).data
  const soon = Date.now() + 60_000
  const saved = await env.call<SaveResult>('POST', `/api/brands/${cafe.id}/planned`, {
    text: '직접 올릴 글', media: [], account_ids: [account.id], scheduled_at: soon, status: 'scheduled',
  })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  const { calls } = await withoutNetwork(() => processDue(env.ctx, soon + 1000))
  assert.deepEqual(calls, [])
  const waiting = (await env.call<PlannedPost[]>('GET', `/api/brands/${cafe.id}/planned?status=manual`)).data.find((p) => p.id === saved.data.post.id)
  assert.ok(waiting, '직접 게시 대기 목록에 있어야 한다')
  const target = waiting.targets[0]
  assert.equal(target.status, 'manual')

  const done = `/api/targets/${target.id}/manual-done`
  const wrong = await env.call<{ error: string }>('POST', done, { url: 'https://www.instagram.com/p/abc/' })
  assert.equal(wrong.status, 400)
  assert.match(wrong.data.error, /Threads 주소/)
  const url = 'https://www.threads.com/@cafe_by_hand/post/abc'
  const marked = await env.call<PlannedPost>('POST', done, { url })
  assert.equal(marked.status, 200, JSON.stringify(marked.data))
  assert.equal(marked.data.status, 'published')
  assert.equal(marked.data.targets[0].url, url)
})

test('글자 수·첨부 규칙은 직접 게시에도 그대로 적용한다', async () => {
  const account = (await add({ network: 'instagram', handle: 'cafe.rules' })).data
  const issues = (await env.call<{ level: string; account_id: number | null; message: string }[]>('POST', `/api/brands/${cafe.id}/planned/validate`, {
    text: '사진 없는 글', media: [], account_ids: [account.id], scheduled_at: Date.now() + 86_400_000, status: 'scheduled',
  })).data
  assert.ok(issues.some((i) => i.level === 'error' && i.account_id === account.id), JSON.stringify(issues))
})

test('직접 게시 계정은 지표를 모으지 않고, 동기화해도 오류로 바뀌지 않는다', async () => {
  const account = (await add({ network: 'youtube', handle: '@cafemorak' })).data
  assert.equal(account.handle, 'cafemorak')
  const sync = await env.call<{ error: string }>('POST', `/api/accounts/${account.id}/sync`)
  assert.equal(sync.status, 400)
  assert.match(sync.data.error, /제공하지 않습니다/)
  assert.equal(env.ctx.db.value<string>('SELECT status FROM accounts WHERE id = ?', account.id), 'ok')
  const overview = (await env.call<{ accounts: { account: { id: number } }[] }>('GET', `/api/brands/${cafe.id}/overview`)).data
  assert.ok(!overview.accounts.some((a) => a.account.id === account.id))
})
