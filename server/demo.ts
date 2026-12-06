// 체험 모드 데이터: 브랜드 2개, 데모 계정 11개(지난 90일 지표), 경쟁사, 예약 게시물, 인박스, 스마트 링크, 리포트.

import { deflateSync } from 'node:zlib'
import { hashPassword } from './auth.ts'
import { createBrand } from './brands.ts'
import { getAccount, getCompetitor } from './domain.ts'
import type { AccountRow, Ctx } from './domain.ts'
import { saveLinkPage } from './linkpage.ts'
import { storeMedia } from './media.ts'
import type { Network } from './networks.ts'
import { savePlanned } from './planner.ts'
import { between, seeded } from './random.ts'
import { createReport } from './reports.ts'
import { advanceDemoCompetitor, simulateAccountHistory } from './simulate.ts'
import { DAY, HOUR, addDays, dateRange, todayIn, zonedToUtc } from './time.ts'
import type { MediaItem } from './types.ts'

export const DEMO_LOGIN = { email: 'demo@ollim.local', password: 'ollim-demo-2026' }
const ACTOR = '체험 사용자'

// ───────────── 작은 PNG 만들기(데모 게시물 첨부용) ─────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let c = 0xffffffff
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

export function makePng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const row = width * 3 + 1
  const raw = Buffer.alloc(row * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      raw.set([r, g, b], y * row + 1 + x * 3)
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const mix = (a: number[], b: number[], t: number) => a.map((v, i) => Math.round(v + (b[i] - v) * t)) as [number, number, number]

const IMAGES: Record<string, { alt: string; draw: (x: number, y: number, s: number) => [number, number, number] }> = {
  latte: {
    alt: '위에서 내려다본 라떼 한 잔',
    draw: (x, y, s) => {
      const d = Math.hypot(x - s / 2, y - s / 2) / (s / 2)
      if (d > 0.78) return mix([236, 222, 204], [214, 196, 174], y / s)
      if (d > 0.7) return [250, 247, 242]
      const ring = Math.sin(d * 26) > 0.2 && d < 0.5 && Math.abs(x - s / 2) < s * 0.22
      return ring ? [244, 230, 210] : mix([150, 96, 58], [120, 72, 40], d)
    },
  },
  dessert: {
    alt: '딸기 타르트가 놓인 접시',
    draw: (x, y, s) => {
      const d = Math.hypot(x - s / 2, y - s * 0.55) / (s / 2)
      if (d < 0.55) return Math.hypot((x % 60) - 30, (y % 60) - 30) < 16 ? [214, 48, 70] : [232, 190, 120]
      if (d < 0.62) return [250, 250, 250]
      return mix([255, 214, 204], [255, 178, 150], (x + y) / (2 * s))
    },
  },
  grid: {
    alt: '격자 위에 놓인 브랜드 컬러 원과 사각형',
    draw: (x, y, s) => {
      if (x % 40 < 2 || y % 40 < 2) return [44, 92, 214]
      if (Math.hypot(x - s * 0.35, y - s * 0.4) < s * 0.2) return [255, 196, 64]
      if (x > s * 0.55 && x < s * 0.85 && y > s * 0.5 && y < s * 0.8) return [250, 250, 252]
      return mix([37, 99, 235], [23, 64, 170], y / s)
    },
  },
}

async function demoImage(ctx: Ctx, name: keyof typeof IMAGES): Promise<MediaItem> {
  const { alt, draw } = IMAGES[name]
  const size = 480
  const item = await storeMedia(ctx, makePng(size, size, (x, y) => draw(x, y, size)), `${name}.png`)
  return { ...item, alt }
}

// ───────────── 시드 ─────────────

function addDemoAccount(ctx: Ctx, brandId: number, network: Network, handle: string, displayName: string, followers: number): AccountRow {
  const id = ctx.db.run(
    "INSERT INTO accounts (brand_id, network, mode, handle, display_name, created_at) VALUES (?, ?, 'demo', ?, ?, ?)",
    brandId, network, handle, displayName, Date.now() - 120 * DAY,
  ).lastId
  const account = getAccount(ctx, id)
  simulateAccountHistory(ctx, account, followers)
  return getAccount(ctx, id)
}

function addDemoCompetitor(ctx: Ctx, brandId: number, network: Network, handle: string, displayName: string) {
  const id = ctx.db.run(
    "INSERT INTO competitors (brand_id, network, handle, display_name, mode, created_at) VALUES (?, ?, ?, ?, 'demo', ?)",
    brandId, network, handle, displayName, Date.now() - 100 * DAY,
  ).lastId
  advanceDemoCompetitor(ctx, getCompetitor(ctx, id))
}

/** 예약 시각: 오늘부터 days일 뒤 브랜드 시간대 HH:mm */
function at(timeZone: string, days: number, time: string): number {
  return zonedToUtc(addDays(todayIn(timeZone), days), time, timeZone)
}

/** 최근에 올라간 시뮬레이션 게시물 몇 개를 '플래너에서 올린 글'로 이어 붙인다. */
function linkPublished(ctx: Ctx, brandId: number, accounts: AccountRow[], count: number) {
  const ids = accounts.map((a) => a.id)
  const rows = ctx.db.all<{ id: number; account_id: number; text: string; published_at: number; external_id: string }>(
    `SELECT id, account_id, text, published_at, external_id FROM network_posts
     WHERE account_id IN (${ids.map(() => '?').join(',')}) AND published_at < ? AND post_target_id IS NULL
     ORDER BY published_at DESC LIMIT ?`,
    ...ids, Date.now() - DAY, count * 3,
  )
  rows.filter((_, i) => i % 3 === 0).slice(0, count).forEach((row) => {
    const postId = ctx.db.run(
      `INSERT INTO posts (brand_id, text, status, scheduled_at, published_at, source, created_at, updated_at)
       VALUES (?, ?, 'published', ?, ?, 'web', ?, ?)`,
      brandId, row.text, row.published_at, row.published_at, row.published_at - 2 * DAY, row.published_at,
    ).lastId
    const targetId = ctx.db.run(
      "INSERT INTO post_targets (post_id, account_id, status, attempts, external_id, published_at) VALUES (?, ?, 'published', 1, ?, ?)",
      postId, row.account_id, row.external_id, row.published_at,
    ).lastId
    ctx.db.run('UPDATE network_posts SET post_target_id = ? WHERE id = ?', targetId, row.id)
  })
}

function failedPost(ctx: Ctx, brandId: number, account: AccountRow, text: string, when: number, error: string) {
  const postId = ctx.db.run(
    `INSERT INTO posts (brand_id, text, status, scheduled_at, source, created_at, updated_at) VALUES (?, ?, 'failed', ?, 'web', ?, ?)`,
    brandId, text, when, when - DAY, when + 10 * 60_000,
  ).lastId
  ctx.db.run("INSERT INTO post_targets (post_id, account_id, status, attempts, error) VALUES (?, ?, 'failed', 3, ?)", postId, account.id, error)
}

function linkEvents(ctx: Ctx, pageId: number, itemIds: number[], timeZone: string) {
  const today = todayIn(timeZone)
  for (const date of dateRange(addDays(today, -59), today)) {
    const random = seeded('link', pageId, date)
    const views = Math.round(between(random, 40, 130) * (new Date(`${date}T00:00:00Z`).getUTCDay() % 6 === 0 ? 1.3 : 1))
    ctx.db.run('INSERT OR REPLACE INTO link_events (page_id, item_id, date, count) VALUES (?, 0, ?, ?)', pageId, date, views)
    itemIds.forEach((itemId, i) => {
      const clicks = Math.round(views * between(random, 0.04, 0.22) / (i + 1) ** 0.6)
      if (clicks > 0) ctx.db.run('INSERT OR REPLACE INTO link_events (page_id, item_id, date, count) VALUES (?, ?, ?, ?)', pageId, itemId, date, clicks)
    })
  }
}

export async function seedDemo(ctx: Ctx) {
  if (ctx.db.get('SELECT 1 FROM users LIMIT 1')) return
  const started = Date.now()
  const userId = ctx.db.run(
    "INSERT INTO users (email, name, pw_hash, created_at, role) VALUES (?, ?, ?, ?, 'admin')",
    DEMO_LOGIN.email, ACTOR, await hashPassword(DEMO_LOGIN.password), started,
  ).lastId
  const owner = { id: userId, name: ACTOR, role: 'admin' as const }

  // 브랜드 1: 동네 카페
  const cafe = createBrand(ctx, {
    name: '카페 모락',
    color: '#c2410c',
    timezone: 'Asia/Seoul',
    description: '망원동의 작은 로스터리 카페. 직접 볶은 원두와 매일 아침 굽는 디저트.',
    voice: '따뜻하고 다정한 존댓말(~해요). 이모지는 한두 개만. 다른 카페를 깎아내리지 않는다. "최고", "1등" 같은 과장 표현은 쓰지 않는다.',
  }, owner)
  const cafeAccounts = {
    instagram: addDemoAccount(ctx, cafe.id, 'instagram', 'morak.cafe', '카페 모락', 12840),
    threads: addDemoAccount(ctx, cafe.id, 'threads', 'morak.cafe', '카페 모락', 3120),
    facebook: addDemoAccount(ctx, cafe.id, 'facebook', 'morakcafe', '카페 모락', 5230),
    x: addDemoAccount(ctx, cafe.id, 'x', 'morak_cafe', '카페 모락', 1870),
    tiktok: addDemoAccount(ctx, cafe.id, 'tiktok', 'morakcafe', '모락 바리스타', 8410),
    youtube: addDemoAccount(ctx, cafe.id, 'youtube', 'morakcafe', '모락 TV', 2260),
  }

  // 브랜드 2: 디자인 스튜디오
  const studio = createBrand(ctx, {
    name: '스튜디오 나인',
    color: '#2563eb',
    timezone: 'Asia/Seoul',
    description: '브랜딩과 UX 디자인을 하는 아홉 명의 디자인 스튜디오.',
    voice: '전문적이지만 딱딱하지 않게. 디자인 용어는 쉬운 말로 풀어 쓴다. 이모지는 쓰지 않는다.',
  }, owner)
  const studioAccounts = {
    linkedin: addDemoAccount(ctx, studio.id, 'linkedin', 'studio-nine', 'Studio Nine', 4610),
    instagram: addDemoAccount(ctx, studio.id, 'instagram', 'studionine.design', '스튜디오 나인', 21300),
    bluesky: addDemoAccount(ctx, studio.id, 'bluesky', 'studionine.bsky.social', 'Studio Nine', 930),
    pinterest: addDemoAccount(ctx, studio.id, 'pinterest', 'studionine', 'Studio Nine', 6180),
    x: addDemoAccount(ctx, studio.id, 'x', 'studio_nine', 'Studio Nine', 3340),
  }

  addDemoCompetitor(ctx, cafe.id, 'instagram', 'dalcom.roasters', '달콤 로스터스')
  addDemoCompetitor(ctx, cafe.id, 'instagram', 'soop.coffee.house', '숲 커피하우스')
  addDemoCompetitor(ctx, cafe.id, 'instagram', 'mintbean.cafe', '민트빈')
  addDemoCompetitor(ctx, cafe.id, 'threads', 'soop.coffee.house', '숲 커피하우스')
  addDemoCompetitor(ctx, cafe.id, 'tiktok', 'dalcom.roasters', '달콤 로스터스')
  addDemoCompetitor(ctx, studio.id, 'linkedin', 'forma-lab', 'Forma Lab')
  addDemoCompetitor(ctx, studio.id, 'linkedin', 'grid-and-co', 'Grid & Co.')
  addDemoCompetitor(ctx, studio.id, 'instagram', 'forma.lab', 'Forma Lab')
  addDemoCompetitor(ctx, studio.id, 'instagram', 'gridandco.studio', 'Grid & Co.')

  // 플래너
  const latte = await demoImage(ctx, 'latte')
  const dessert = await demoImage(ctx, 'dessert')
  const grid = await demoImage(ctx, 'grid')
  const tz = cafe.timezone
  const mcp = 'MCP · Claude Desktop'

  await savePlanned(ctx, cafe.id, {
    text: "겨울 한정 '군고구마 라떼'가 내일부터 나와요 🍠\n달큰한 군고구마와 고소한 우유가 만나 한 모금에 겨울이 느껴져요.\n\n#카페모락 #시즌한정 #신메뉴",
    media: [latte], account_ids: [cafeAccounts.instagram.id, cafeAccounts.threads.id],
    overrides: { [cafeAccounts.threads.id]: '겨울 한정 군고구마 라떼, 내일부터 시작해요 🍠 따뜻한 한 잔 하러 오세요.' },
    scheduled_at: at(tz, 1, '19:00'), status: 'scheduled', labels: ['겨울 시즌'],
  }, { source: 'mcp', actor: mcp })
  await savePlanned(ctx, cafe.id, {
    text: '평일 점심 세트를 시작해요. 수프 + 샌드위치 + 아메리카노 [가격]. 오전 11시 30분부터 오후 2시까지예요.',
    media: [], account_ids: [cafeAccounts.facebook.id], scheduled_at: at(tz, 2, '12:00'), status: 'scheduled', labels: ['점심 세트'],
  }, { source: 'web', actor: ACTOR })
  await savePlanned(ctx, cafe.id, {
    text: '오늘의 원두는 에티오피아 구지. 꽃향이 진하게 올라와요 ☕ #카페모락',
    media: [], account_ids: [cafeAccounts.x.id, cafeAccounts.threads.id], scheduled_at: at(tz, 3, '08:30'), status: 'scheduled',
  }, { source: 'web', actor: ACTOR })
  await savePlanned(ctx, cafe.id, {
    text: '주말 한정 딸기 타르트 예약을 받아요. 수량이 많지 않아 미리 알려 주세요 🍓\n\n#디저트 #카페모락',
    media: [dessert], account_ids: [cafeAccounts.instagram.id], scheduled_at: at(tz, 6, '20:00'), status: 'scheduled',
  }, { source: 'ai', actor: 'AI' })
  await savePlanned(ctx, cafe.id, {
    text: '모락 2주년 감사 이벤트! 12월 한 달 동안 스탬프를 두 배로 적립해 드려요. #이벤트 #카페모락',
    media: [latte], account_ids: [cafeAccounts.instagram.id, cafeAccounts.facebook.id, cafeAccounts.threads.id],
    scheduled_at: at(tz, 9, '10:00'), status: 'scheduled', labels: ['2주년'],
  }, { source: 'mcp', actor: mcp })
  await savePlanned(ctx, cafe.id, {
    text: '크리스마스 시즌 메뉴 아이디어: 진저브레드 라떼? 뱅쇼?', media: [], account_ids: [cafeAccounts.instagram.id],
    scheduled_at: null, status: 'draft', note: '사장님 확인 필요',
  }, { source: 'web', actor: ACTOR })
  await savePlanned(ctx, cafe.id, {
    text: '연말 휴무 안내 (날짜 정해지면 예약하기)', media: [], account_ids: [], scheduled_at: null, status: 'draft',
  }, { source: 'web', actor: ACTOR })
  failedPost(ctx, cafe.id, cafeAccounts.x, '점심엔 모락 샌드위치 🥪 #카페모락', at(tz, -2, '13:00'),
    'X API 요청 한도를 넘어 세 번 시도했지만 올리지 못했습니다. (체험용 예시 오류)')
  linkPublished(ctx, cafe.id, Object.values(cafeAccounts), 5)

  await savePlanned(ctx, studio.id, {
    text: '로고 리디자인 프로젝트 회고: 시안 32개에서 최종안까지 6주가 걸린 이유를 정리했습니다.\n\n#프로젝트회고 #브랜딩',
    media: [], account_ids: [studioAccounts.linkedin.id], scheduled_at: at(tz, 1, '08:00'), status: 'scheduled',
  }, { source: 'web', actor: ACTOR })
  await savePlanned(ctx, studio.id, {
    text: '이번 분기 작업 모아 보기. 가장 오래 고민한 작업은 어느 것일까요?\n\n#스튜디오나인 #포트폴리오',
    media: [grid], account_ids: [studioAccounts.instagram.id, studioAccounts.pinterest.id], scheduled_at: at(tz, 2, '21:00'), status: 'scheduled',
  }, { source: 'mcp', actor: mcp })
  await savePlanned(ctx, studio.id, {
    text: '디자인 리뷰를 덜 아프게 만드는 질문 세 가지. 1) 무엇을 확인받고 싶은가 2) 어디까지 정해졌는가 3) 무엇이 바뀌어도 되는가 #디자인팁',
    media: [], account_ids: [studioAccounts.x.id, studioAccounts.bluesky.id], scheduled_at: at(tz, 4, '09:00'), status: 'scheduled',
  }, { source: 'web', actor: ACTOR })
  await savePlanned(ctx, studio.id, {
    text: '디자이너를 모십니다. 포트폴리오보다 생각하는 과정을 보고 싶어요. (채용 공고 초안)', media: [], account_ids: [studioAccounts.linkedin.id],
    scheduled_at: null, status: 'draft',
  }, { source: 'web', actor: ACTOR })
  linkPublished(ctx, studio.id, Object.values(studioAccounts), 4)

  // 스마트 링크
  const cafePage = saveLinkPage(ctx, cafe.id, {
    slug: 'morak', title: '카페 모락', bio: '망원동 로스터리 카페 ☕\n매일 오전 8시 ~ 오후 9시', avatar_url: '', theme: 'brand',
    items: [
      { label: '메뉴 보기', url: 'https://example.com/morak/menu', active: true },
      { label: '오시는 길', url: 'https://example.com/morak/map', active: true },
      { label: '원두 정기 구독', url: 'https://example.com/morak/subscribe', active: true },
      { label: '단체 주문 문의', url: 'https://example.com/morak/group-order', active: true },
      { label: '지난 이벤트 (숨김)', url: 'https://example.com/morak/events', active: false },
    ],
  }, ACTOR)
  linkEvents(ctx, cafePage.id, cafePage.items.filter((i) => i.active).map((i) => i.id), tz)
  const studioPage = saveLinkPage(ctx, studio.id, {
    slug: 'studio-nine', title: 'Studio Nine', bio: '브랜딩 · UX 디자인 스튜디오', avatar_url: '', theme: 'dark',
    items: [
      { label: '포트폴리오', url: 'https://example.com/studio-nine/work', active: true },
      { label: '프로젝트 문의', url: 'https://example.com/studio-nine/contact', active: true },
      { label: '채용', url: 'https://example.com/studio-nine/careers', active: true },
      { label: '뉴스레터 구독', url: 'https://example.com/studio-nine/newsletter', active: true },
    ],
  }, ACTOR)
  linkEvents(ctx, studioPage.id, studioPage.items.map((i) => i.id), tz)

  // 지난달 리포트
  const today = todayIn(tz)
  const lastMonthEnd = addDays(`${today.slice(0, 8)}01`, -1)
  await createReport(ctx, cafe.id, {
    title: `${Number(lastMonthEnd.slice(5, 7))}월 성과 리포트`, from: `${lastMonthEnd.slice(0, 8)}01`, to: lastMonthEnd, account_ids: [], ai_summary: false,
  }, ACTOR)

  // 활동 기록이 모두 '방금'으로 보이지 않게 지난 사흘에 흩어 둔다.
  ctx.db.run('UPDATE activity SET at = at - ((id * 7919) % 72) * ? - ((id * 104729) % 60) * 60000', HOUR)
  console.error(`체험 데이터를 만들었습니다(${((Date.now() - started) / 1000).toFixed(1)}초).`)
}
