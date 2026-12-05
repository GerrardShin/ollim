import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { processDue } from '../server/planner.ts'
import type {
  AccountAnalytics, Brand, BrandOverview, CompetitorComparison, InboxList, LinkPage, PlannedPost, PostList, ReportData, ReportSummary, SaveResult, ValidationIssue,
} from '../server/types.ts'
import { setup } from './helpers.ts'

let env: Awaited<ReturnType<typeof setup>>
let cafe: Brand

before(async () => {
  env = await setup()
  cafe = (await env.call<Brand[]>('GET', '/api/brands')).data[0]
})

after(() => env.close())

const accountOf = (network: string) => cafe.accounts.find((a) => a.network === network)!

test('로그인하지 않으면 401, 우리 헤더가 없는 변경 요청은 403', async () => {
  assert.equal((await env.call('GET', '/api/brands', undefined, { anonymous: true })).status, 401)
  assert.equal((await env.call('POST', '/api/brands', { name: 'x' }, { noHeader: true })).status, 403)
})

test('체험 데이터: 브랜드 2개, 계정 11개', async () => {
  const brands = (await env.call<Brand[]>('GET', '/api/brands')).data
  assert.equal(brands.length, 2)
  assert.equal(brands.reduce((n, b) => n + b.accounts.length, 0), 11)
  assert.ok(brands.every((b) => b.accounts.every((a) => a.mode === 'demo' && a.followers > 0)))
})

test('브랜드 개요: 기간 30일 시계열과 이전 기간 비교', async () => {
  const { status, data } = await env.call<BrandOverview>('GET', `/api/brands/${cafe.id}/overview`)
  assert.equal(status, 200)
  assert.equal(data.engagement.length, 30)
  assert.equal(data.accounts.length, 6)
  assert.ok(data.totals.current.posts > 0)
  assert.ok(data.totals.previous.followers > 0)
  assert.ok(data.upcoming.length > 0 && data.upcoming.every((p) => p.status === 'scheduled'))
  // 노출을 주지 않는 네트워크는 없고(카페 브랜드), 합계는 숫자다.
  assert.equal(typeof data.totals.current.impressions, 'number')
})

test('계정 분석: 최적 시간 7×24, 0~1, 지표를 주지 않는 네트워크는 null', async () => {
  const ig = (await env.call<AccountAnalytics>('GET', `/api/accounts/${accountOf('instagram').id}/analytics`)).data
  assert.equal(ig.best_times.grid.length, 7)
  assert.ok(ig.best_times.grid.every((row) => row.length === 24 && row.every((v) => v >= 0 && v <= 1)))
  assert.equal(Math.max(...ig.best_times.grid.flat()), 1)
  assert.equal(ig.series.followers.length, 30)
  assert.ok(ig.by_kind.length > 0)

  const studio = (await env.call<Brand[]>('GET', '/api/brands')).data[1]
  const bsky = studio.accounts.find((a) => a.network === 'bluesky')!
  const b = (await env.call<AccountAnalytics>('GET', `/api/accounts/${bsky.id}/analytics`)).data
  assert.equal(b.kpis.current.impressions, null)
  assert.equal(b.series.reach, null)
})

test('게시물 목록: 정렬·유형·검색', async () => {
  const byEngagement = (await env.call<PostList>('GET', `/api/brands/${cafe.id}/posts?sort=engagement&limit=5`)).data
  assert.equal(byEngagement.items.length, 5)
  for (let i = 1; i < 5; i++) assert.ok(byEngagement.items[i - 1].engagement >= byEngagement.items[i].engagement)
  const reels = (await env.call<PostList>('GET', `/api/brands/${cafe.id}/posts?kind=reel&limit=50`)).data
  assert.ok(reels.items.every((p) => p.kind === 'reel'))
  const search = (await env.call<PostList>('GET', `/api/brands/${cafe.id}/posts?q=${encodeURIComponent('원두')}&limit=50`)).data
  assert.ok(search.items.every((p) => p.text.includes('원두')))
})

test('플래너 검사: 예약이면 규칙 위반이 오류, 초안이면 경고', async () => {
  const ig = accountOf('instagram').id
  const later = Date.now() + 86_400_000
  const scheduled = (await env.call<ValidationIssue[]>('POST', `/api/brands/${cafe.id}/planned/validate`, {
    text: '사진 없는 글', media: [], account_ids: [ig], scheduled_at: later, status: 'scheduled',
  })).data
  assert.ok(scheduled.some((i) => i.level === 'error' && i.message.includes('사진')))
  const draft = (await env.call<ValidationIssue[]>('POST', `/api/brands/${cafe.id}/planned/validate`, {
    text: '사진 없는 글', media: [], account_ids: [ig], scheduled_at: null, status: 'draft',
  })).data
  assert.ok(draft.every((i) => i.level === 'warning'))
  const x = accountOf('x').id
  const tooLong = (await env.call<ValidationIssue[]>('POST', `/api/brands/${cafe.id}/planned/validate`, {
    text: '가'.repeat(141), media: [], account_ids: [x], scheduled_at: later, status: 'scheduled',
  })).data
  assert.ok(tooLong.some((i) => i.level === 'error' && i.message.includes('282/280')))
  const past = (await env.call<ValidationIssue[]>('POST', `/api/brands/${cafe.id}/planned/validate`, {
    text: '지난 시각', media: [], account_ids: [x], scheduled_at: Date.now() - 3_600_000, status: 'scheduled',
  })).data
  assert.ok(past.some((i) => i.message.includes('지났습니다')))
})

test('플래너: 초안 → 수정 → 지금 게시(데모) → 분석 데이터에 연결', async () => {
  const x = accountOf('x').id
  const threads = accountOf('threads').id
  const created = await env.call<SaveResult>('POST', `/api/brands/${cafe.id}/planned`, {
    text: '테스트 초안 #신메뉴', media: [], account_ids: [x], scheduled_at: null, status: 'draft',
  })
  assert.equal(created.status, 200)
  assert.equal(created.data.post.status, 'draft')
  const id = created.data.post.id

  const edited = await env.call<SaveResult>('PATCH', `/api/planned/${id}`, {
    text: '테스트 글 #신메뉴', media: [], account_ids: [x, threads], overrides: { [threads]: '스레드용 문구' }, scheduled_at: null, status: 'draft',
  })
  assert.equal(edited.data.post.targets.length, 2)
  assert.equal(edited.data.post.targets.find((t) => t.account_id === threads)?.text_override, '스레드용 문구')

  const published = await env.call<PlannedPost>('POST', `/api/planned/${id}/publish`)
  assert.equal(published.status, 200)
  assert.equal(published.data.status, 'published')
  assert.ok(published.data.targets.every((t) => t.status === 'published'))
  const linked = env.ctx.db.value<number>('SELECT COUNT(*) FROM network_posts p JOIN post_targets t ON t.id = p.post_target_id WHERE t.post_id = ?', id)
  assert.equal(linked, 2)
  // 게시된 글은 고칠 수 없다.
  assert.equal((await env.call('PATCH', `/api/planned/${id}`, { text: '바꿈', media: [], account_ids: [x], scheduled_at: null, status: 'draft' })).status, 409)
  // 복제하면 초안이 된다.
  const copy = await env.call<PlannedPost>('POST', `/api/planned/${id}/duplicate`)
  assert.equal(copy.data.status, 'draft')
  assert.equal((await env.call('DELETE', `/api/planned/${copy.data.id}`)).status, 200)
})

test('예약 시각이 되면 스케줄러가 게시한다', async () => {
  const x = accountOf('x').id
  const soon = Date.now() + 60_000
  const saved = (await env.call<SaveResult>('POST', `/api/brands/${cafe.id}/planned`, {
    text: '예약 테스트', media: [], account_ids: [x], scheduled_at: soon, status: 'scheduled',
  })).data
  assert.equal(saved.post.status, 'scheduled')
  assert.equal(await processDue(env.ctx, Date.now()), 0)
  await processDue(env.ctx, soon + 1000)
  const after = (await env.call<PlannedPost[]>('GET', `/api/brands/${cafe.id}/planned?status=published`)).data
  assert.ok(after.some((p) => p.id === saved.post.id))
})

test('경쟁사: 데모 네트워크 추가 → 비교 행이 생기고 지울 수 있다', async () => {
  const added = await env.call<{ id: number; mode: string }>('POST', `/api/brands/${cafe.id}/competitors`, { network: 'facebook', handle: '@rival.page' })
  assert.equal(added.status, 200)
  assert.equal(added.data.mode, 'demo')
  const comparison = (await env.call<CompetitorComparison>('GET', `/api/brands/${cafe.id}/competitors?network=facebook`)).data
  assert.equal(comparison.network, 'facebook')
  assert.ok(comparison.rows.some((r) => r.kind === 'mine'))
  assert.ok(comparison.rows.some((r) => r.kind === 'competitor' && r.handle === 'rival.page' && r.followers > 0))
  assert.equal((await env.call('POST', `/api/brands/${cafe.id}/competitors`, { network: 'facebook', handle: 'rival.page' })).status, 409)
  assert.equal((await env.call('DELETE', `/api/competitors/${added.data.id}`)).status, 200)
})

test('인박스: 탭 개수, 데모 답장 기록, 읽음·보관', async () => {
  const list = (await env.call<InboxList>('GET', `/api/brands/${cafe.id}/inbox?status=new`)).data
  assert.ok(list.counts.new > 0)
  assert.equal(list.items.length, list.counts.new)
  const item = list.items[0]
  const replied = await env.call<{ status: string; reply_text: string }>('POST', `/api/inbox/${item.id}/reply`, { text: '감사합니다!' })
  assert.equal(replied.data.status, 'replied')
  const other = list.items[1]
  assert.equal((await env.call<{ updated: number }>('POST', '/api/inbox/mark', { ids: [other.id], status: 'archived' })).data.updated, 1)
  const archived = (await env.call<InboxList>('GET', `/api/brands/${cafe.id}/inbox?status=archived`)).data
  assert.ok(archived.items.some((i) => i.id === other.id))
})

test('스마트 링크: 순서대로 저장, 빠진 항목 삭제, 주소 규칙', async () => {
  const page = (await env.call<LinkPage>('GET', `/api/brands/${cafe.id}/link-page`)).data
  const [first, second] = page.items
  const saved = (await env.call<LinkPage>('PUT', `/api/brands/${cafe.id}/link-page`, {
    slug: page.slug, title: page.title, bio: page.bio, avatar_url: '', theme: 'light',
    items: [
      { id: second.id, label: second.label, url: second.url, active: true },
      { label: '새 링크', url: 'https://example.com/new', active: true },
      { id: first.id, label: first.label, url: first.url, active: false },
    ],
  })).data
  assert.deepEqual(saved.items.map((i) => i.label), [second.label, '새 링크', first.label])
  assert.equal(saved.items[2].active, false)
  assert.ok(saved.items[1].id > 0)
  assert.equal((await env.call('PUT', `/api/brands/${cafe.id}/link-page`, { ...saved, slug: 'Bad Slug!', items: [] })).status, 400)
  assert.equal((await env.call('PUT', `/api/brands/${cafe.id}/link-page`, { ...saved, slug: 'studio-nine', items: [] })).status, 409)
  const html = await env.app.fetch(new Request(`http://test.local/l/${page.slug}`))
  assert.equal(html.status, 200)
  assert.ok((await html.text()).includes('새 링크'))
})

test('리포트: 만들기 → 열기 → 지우기(숫자는 만든 순간 고정)', async () => {
  const created = await env.call<ReportSummary>('POST', `/api/brands/${cafe.id}/reports`, {
    title: '테스트 리포트', from: '2026-11-01', to: '2026-11-30', account_ids: [], ai_summary: false,
  })
  assert.equal(created.status, 200)
  const report = (await env.call<ReportData>('GET', `/api/reports/${created.data.id}`)).data
  assert.equal(report.report.title, '테스트 리포트')
  assert.equal(report.accounts.length, 6)
  assert.equal(report.ai_summary, null)
  // AI 키가 없으면 AI 요약 리포트는 거절한다.
  assert.equal((await env.call('POST', `/api/brands/${cafe.id}/reports`, { title: 'x', from: '2026-11-01', to: '2026-11-30', account_ids: [], ai_summary: true })).status, 400)
  assert.equal((await env.call('DELETE', `/api/reports/${created.data.id}`)).status, 200)
})

test('AI: 키가 없으면 상태가 꺼져 있고, 형식이 틀린 키는 받지 않는다', async () => {
  const saved = process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_API_KEY
  // 이 PC에 Grok 키·제공자 환경 변수가 있으면 기본 제공자가 바뀌므로 이 검사 동안만 치운다.
  const savedGrok = { XAI_API_KEY: process.env.XAI_API_KEY, OLLIM_AI_PROVIDER: process.env.OLLIM_AI_PROVIDER }
  delete process.env.XAI_API_KEY
  delete process.env.OLLIM_AI_PROVIDER
  try {
    const status = (await env.call<{ available: boolean; model: string }>('GET', '/api/ai/status')).data
    assert.equal(status.available, false)
    assert.equal(status.model, 'claude-opus-5-5')
    assert.equal((await env.call('PUT', '/api/ai/key', { apiKey: 'not-a-key' })).status, 400)
    const compose = await env.call<{ error: string }>('POST', '/api/ai/compose', { brand_id: cafe.id, brief: '신메뉴', account_ids: [accountOf('x').id] })
    assert.equal(compose.status, 400)
    assert.match(compose.data.error, /API 키/)
  } finally {
    if (saved) process.env.ANTHROPIC_API_KEY = saved
    for (const [name, value] of Object.entries(savedGrok)) if (value) process.env[name] = value
  }
})
