// 로그인하지 않아도 보이는 페이지(소개·사용 방법·이용약관·개인정보처리방침) 시험.
// 앱 심사하는 곳은 로그인 화면이 아닌 홈페이지에 기능 설명과 약관·방침 링크가 보이기를 요구한다.

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openContext } from '../server/context.ts'
import type { Ctx } from '../server/domain.ts'
import { NETWORKS } from '../server/networks.ts'
import { guidePage, introPage } from '../server/site.ts'
import type { SiteInfo } from '../server/site.ts'
import { TERMS_VERSION } from '../server/terms.ts'
import { saveSignupSettings } from '../server/users.ts'

const ORIGIN = 'https://ollim.test'
let dir: string
let ctx: Ctx
let app: ReturnType<typeof createApp>

// 체험 모드에서는 가입을 받지 않으므로 체험 데이터 없이 연다.
before(async () => {
  process.env.GOOGLE_CLIENT_ID = '123456789012-sitetest.apps.googleusercontent.com'
  process.env.GOOGLE_CLIENT_SECRET = 'site-test-only'
  dir = mkdtempSync(join(tmpdir(), 'ollim-site-'))
  process.env.DATA_DIR = dir
  process.env.OLLIM_KEY_STORE ??= 'file'
  ctx = await openContext({ demo: false, baseUrl: ORIGIN })
  app = createApp(ctx, { secureCookie: true })
})

after(() => {
  delete process.env.GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_SECRET
  ctx.db.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // 윈도에서는 파일 잠금이 늦게 풀릴 수 있다. 임시 폴더라 남아도 괜찮다.
  }
})

const page = (path: string, headers: Record<string, string> = {}) => app.fetch(new Request(`${ORIGIN}${path}`, { headers }))
const openSignup = (open: boolean) =>
  saveSignupSettings(ctx, { open, operator_name: '올림 <운영팀>', operator_email: 'help@example.com', brand_limit: 2, storage_mb: 1500 }, '운영자', true)

const SITE: SiteInfo = {
  baseUrl: ORIGIN, operator: { name: '올림', email: 'help@example.com' }, auto: ['bluesky'], limits: { brand_limit: 2, storage_mb: 1500 }, signup: true,
}

test('이용약관: 운영자 정보와 시행일이 적히고, 운영자 이름은 HTML로 해석되지 않는다', async () => {
  openSignup(true)
  const response = await page('/terms')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /text\/html/)
  const html = await response.text()
  assert.ok(html.includes('이용약관'))
  assert.ok(html.includes(TERMS_VERSION))
  assert.ok(html.includes('올림 &lt;운영팀&gt;'))
  assert.ok(!html.includes('<운영팀>'))
  assert.ok(html.includes('mailto:help@example.com'))
  // YouTube API를 쓰는 서비스는 약관에 YouTube 서비스 약관과 Google 개인정보처리방침을 걸어야 한다.
  assert.ok(html.includes('https://www.youtube.com/t/terms'))
  assert.ok(html.includes('https://policies.google.com/privacy'))
})

test('첫 주소: 가입을 받을 때만 로그인하지 않은 사람에게 소개 페이지를 보여 준다', async () => {
  openSignup(true)
  const intro = await page('/')
  assert.equal(intro.status, 200)
  const html = await intro.text()
  assert.ok(html.includes('여러 SNS에 예약하세요'))
  assert.ok(html.includes('href="/api/auth/google/start?purpose=login"'))
  assert.ok(html.includes('href="/privacy"') && html.includes('href="/terms"') && html.includes('href="/guide"'))
  // 로그인한 사람의 화면과 섞여 저장되지 않게 한다.
  assert.equal(intro.headers.get('cache-control'), 'private, no-cache')
  assert.equal(intro.headers.get('vary'), 'Cookie')

  // 로그인 쿠키가 있거나 가입·로그인에서 돌아온 주소면 앱 화면(여기서는 빌드 파일이 없어 404)으로 넘긴다.
  for (const [path, headers] of [['/', { cookie: 'ollim_session=abc' }], ['/?signup=1', {}], ['/?google_error=no_user', {}]] as [string, Record<string, string>][]) {
    const response = await page(path, headers)
    assert.ok(!(await response.text()).includes('여러 SNS에 예약하세요'), path)
  }

  // 혼자 쓰는 올림(가입을 받지 않음)은 예전처럼 바로 앱 화면이다.
  openSignup(false)
  assert.ok(!(await (await page('/')).text()).includes('여러 SNS에 예약하세요'))
  openSignup(true)
})

test('소개·사용 방법: 지금 열려 있는 연결 방식과 한도를 그대로 보여 준다', () => {
  const auto = (html: string) => html.slice(html.indexOf('올림이 대신 올려요'), html.indexOf('시간에 맞춰 직접 올려요'))
  const manual = (html: string) => html.slice(html.indexOf('시간에 맞춰 직접 올려요'), html.indexOf('올린 뒤에도 챙겨요'))
  const before = introPage(SITE)
  assert.ok(auto(before).includes('Bluesky') && !auto(before).includes('Threads'))
  assert.ok(manual(before).includes('Threads') && manual(before).includes('네이버 블로그'))
  const opened = introPage({ ...SITE, auto: ['bluesky', 'threads'] })
  assert.ok(auto(opened).includes('Threads'))
  assert.ok(!manual(opened).includes('Threads'))
  // 가입을 받지 않으면 Google로 시작하는 단추 대신 로그인으로 보낸다.
  assert.ok(!introPage({ ...SITE, signup: false }).includes('/api/auth/google/start'))

  const guide = guidePage(SITE)
  assert.ok(guide.includes('1,500'), '저장 용량 한도가 적혀야 한다')
  for (const network of Object.values(NETWORKS)) assert.ok(guide.includes(network.label), network.label)
})

test('공개 페이지의 그림과 아이콘 파일이 모두 있다', () => {
  for (const html of [introPage(SITE), guidePage(SITE)]) {
    for (const [, src] of html.matchAll(/<img[^>]+src="\/([^"]+)"/g)) assert.ok(existsSync(`public/${src}`), src)
    // 스크립트 없이 그린 페이지라, 스크립트가 섞여 들어가면 무언가 잘못된 것이다.
    assert.ok(!/<script/i.test(html))
  }
  for (const file of ['favicon.svg', 'apple-touch-icon.png', 'icon-1024.png']) assert.ok(existsSync(`public/${file}`), file)
})

test('페이지 안의 바로 가기(#)가 모두 이어진다', () => {
  for (const html of [introPage(SITE), guidePage(SITE), guidePage({ ...SITE, auto: ['bluesky', 'threads', 'instagram', 'facebook', 'linkedin', 'youtube', 'pinterest', 'tiktok'] })]) {
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id))
    for (const [, anchor] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(anchor), `#${anchor}`)
  }
  // 이용약관이 가리키는 곳
  assert.ok(guidePage(SITE).includes('id="post"'))
})
