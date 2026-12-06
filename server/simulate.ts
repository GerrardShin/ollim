// 데모 계정·데모 경쟁사의 가상 데이터.
// 같은 씨앗(계정·날짜·게시물 id)으로 만들기 때문에 다시 계산해도 값이 같고, 빠진 날짜만 이어서 채울 수 있다.
// 시간대·게시물 유형·해시태그에 따라 성과가 달라지도록 만들어, 분석 화면(최적 시간·유형별 성과)에 의미 있는 무늬가 보인다.

import { activityPrior } from './audience.ts'
import { getBrand } from './domain.ts'
import type { AccountRow, CompetitorRow, Ctx } from './domain.ts'
import { NETWORKS, extractHashtags } from './networks.ts'
import type { Network, PostKind } from './networks.ts'
import { between, hashString, logNormal, pick, seeded, weightedPick } from './random.ts'
import { DAY, HOUR, MINUTE, addDays, dateRange, startOfDay, todayIn, zonedParts, zonedToUtc } from './time.ts'
import type { MediaItem } from './types.ts'

interface Persona {
  /** 하루 팔로워 증가율(평균) */
  growth: number
  postsPerWeek: number
  /** 게시물 도달 ÷ 팔로워 */
  reachRate: number
  /** 좋아요 ÷ 도달 */
  likeRate: number
  /** 게시물과 상관없는 하루 노출 ÷ 팔로워 */
  baseImpressions: number
  kinds: { value: PostKind; weight: number }[]
  /** 운영자가 주로 올리는 시각 */
  hours: { value: number; weight: number }[]
}

const h = (pairs: [number, number][]) => pairs.map(([value, weight]) => ({ value, weight }))
const k = (pairs: [PostKind, number][]) => pairs.map(([value, weight]) => ({ value, weight }))

/**
 * 가상 데이터를 만드는 네트워크. 직접 게시 네트워크(네이버 블로그)는 지표를 제공하지 않으므로
 * 체험 모드에서도 가상 팔로워·게시물·인박스를 만들지 않는다.
 */
type SimNetwork = Exclude<Network, 'naver_blog'>

const PERSONAS: Record<SimNetwork, Persona> = {
  instagram: { growth: 0.0022, postsPerWeek: 4, reachRate: 0.32, likeRate: 0.075, baseImpressions: 0.08, kinds: k([['image', 4], ['carousel', 3], ['reel', 4], ['story', 1]]), hours: h([[8, 1], [12, 3], [13, 2], [15, 1], [18, 2], [19, 4], [20, 4], [21, 3], [22, 1]]) },
  facebook: { growth: 0.0008, postsPerWeek: 3, reachRate: 0.12, likeRate: 0.04, baseImpressions: 0.05, kinds: k([['image', 4], ['link', 3], ['text', 2], ['video', 2]]), hours: h([[9, 2], [10, 1], [12, 4], [13, 3], [16, 1], [19, 3], [20, 2]]) },
  threads: { growth: 0.004, postsPerWeek: 6, reachRate: 0.45, likeRate: 0.06, baseImpressions: 0.1, kinds: k([['text', 6], ['image', 3], ['carousel', 1]]), hours: h([[8, 2], [11, 1], [12, 3], [15, 1], [21, 4], [22, 4], [23, 2]]) },
  x: { growth: 0.0012, postsPerWeek: 7, reachRate: 0.35, likeRate: 0.02, baseImpressions: 0.12, kinds: k([['text', 6], ['image', 3], ['link', 2]]), hours: h([[8, 4], [9, 3], [12, 3], [15, 1], [18, 2], [21, 3], [22, 2]]) },
  linkedin: { growth: 0.0018, postsPerWeek: 3, reachRate: 0.25, likeRate: 0.03, baseImpressions: 0.04, kinds: k([['text', 3], ['image', 3], ['carousel', 2], ['link', 2], ['video', 1]]), hours: h([[7, 3], [8, 4], [9, 3], [11, 1], [12, 2], [17, 1], [20, 1]]) },
  tiktok: { growth: 0.0035, postsPerWeek: 3, reachRate: 0.9, likeRate: 0.06, baseImpressions: 0.15, kinds: k([['video', 1]]), hours: h([[12, 2], [16, 1], [18, 3], [19, 3], [20, 4], [21, 3]]) },
  youtube: { growth: 0.0015, postsPerWeek: 1.2, reachRate: 0.6, likeRate: 0.04, baseImpressions: 0.2, kinds: k([['video', 1]]), hours: h([[11, 1], [17, 2], [18, 3], [19, 3], [20, 2]]) },
  bluesky: { growth: 0.003, postsPerWeek: 4, reachRate: 0.3, likeRate: 0.05, baseImpressions: 0, kinds: k([['text', 5], ['image', 3], ['link', 2]]), hours: h([[8, 3], [9, 2], [12, 2], [21, 3], [22, 3]]) },
  pinterest: { growth: 0.002, postsPerWeek: 5, reachRate: 0.5, likeRate: 0.015, baseImpressions: 0.3, kinds: k([['image', 5], ['video', 1]]), hours: h([[14, 1], [20, 3], [21, 4], [22, 3]]) },
}

/** 이 네트워크에 계정을 처음 만들 때 쓰는 팔로워 규모 */
const DEFAULT_FOLLOWERS: Record<SimNetwork, number> = {
  instagram: 9800, facebook: 4200, threads: 2600, x: 2100, linkedin: 3400, tiktok: 7200, youtube: 1900, bluesky: 850, pinterest: 5100,
}

const KIND_EFFECT: Record<PostKind, { reach: number; engagement: number }> = {
  text: { reach: 0.85, engagement: 0.9 },
  image: { reach: 1, engagement: 1 },
  carousel: { reach: 1.05, engagement: 1.3 },
  reel: { reach: 1.7, engagement: 1.15 },
  video: { reach: 1.25, engagement: 1.05 },
  story: { reach: 0.6, engagement: 0.5 },
  link: { reach: 0.75, engagement: 0.7 },
}

/** 이 네트워크에 계정을 처음 만들 때 쓰는 팔로워 규모. 직접 게시 네트워크는 0 */
export function defaultFollowers(network: Network): number {
  return network === 'naver_blog' ? 0 : DEFAULT_FOLLOWERS[network]
}

function personaFor(network: Network, key: string): Persona {
  if (network === 'naver_blog') throw new Error('직접 게시 네트워크에는 가상 데이터를 만들지 않습니다.')
  const random = seeded('persona', key)
  const base = PERSONAS[network]
  return {
    ...base,
    growth: base.growth * between(random, 0.75, 1.3),
    postsPerWeek: base.postsPerWeek * between(random, 0.8, 1.25),
    reachRate: base.reachRate * between(random, 0.8, 1.2),
    likeRate: base.likeRate * between(random, 0.8, 1.2),
  }
}

// ───────────── 브랜드별 글감 ─────────────

interface ContentPool {
  lines: string[]
  tags: string[]
  /** 성과가 특히 좋은 태그(분석 화면의 해시태그 표에 드러난다) */
  strong: string[]
}

const CAFE: ContentPool = {
  lines: [
    '이번 주 신메뉴 흑임자 라떼가 나왔어요. 고소함이 끝까지 이어지는 맛이에요.',
    '비 오는 날엔 창가 자리에서 따뜻한 수프 한 그릇 어떠세요?',
    '오늘 아침 갓 구운 크루아상이 나왔습니다. 오전 11시 전에 오시면 가장 바삭해요.',
    '단골손님이 추천해 주신 조합: 바닐라 빈 라떼 + 레몬 마들렌.',
    '원두가 바뀌었어요. 이번 달은 에티오피아 구지, 꽃향이 진한 원두입니다.',
    '주말 오후 2~4시는 조금 붐벼요. 조용히 머물고 싶다면 오전을 추천드려요.',
    '바리스타가 직접 알려 드리는 홈카페 드립 비율, 저장해 두고 써 보세요.',
    '창밖으로 단풍이 물들기 시작했어요. 가을 한정 밤 크림 라떼도 함께요.',
    '테이크아웃 컵을 가져오시면 300원 할인해 드려요.',
    '새로 들인 빈티지 의자, 앉아 보신 분들 반응이 좋아요.',
    '오늘의 디저트 진열대. 어떤 걸 고르시겠어요?',
    '모락의 아침은 7시 30분에 시작합니다. 출근길에 들러 주세요.',
    '단체 주문(10잔 이상)은 하루 전에 연락 주시면 준비해 둘게요.',
    '수제 그래놀라 요거트가 다시 돌아왔어요.',
    '우리 동네 작가님의 엽서 전시가 이번 달 내내 열려요.',
    '라떼 아트 연습 중인 막내 바리스타의 하트, 점점 예뻐지고 있어요.',
    '시즌 한정 딸기 케이크 예약을 받아요. 수량이 많지 않아요.',
    '커피 한 잔과 책 한 권, 모락의 조용한 평일 오후.',
    '매장 앞 화분을 새로 심었어요. 지나가다 봐 주세요.',
    '디카페인 원두도 준비돼 있어요. 저녁에도 편하게 즐기세요.',
  ],
  tags: ['카페모락', '신메뉴', '라떼', '디저트', '망원동카페', '주말카페', '커피스타그램', '홈카페', '베이커리', '시즌한정', '카페추천'],
  strong: ['신메뉴', '시즌한정'],
}

const STUDIO: ContentPool = {
  lines: [
    '로고 리디자인 프로젝트 회고: 처음 시안 32개에서 최종안까지 걸린 6주.',
    '디자인 시스템을 처음 만든다면 버튼보다 색과 간격 규칙부터 정하세요.',
    '이번 주 작업실 풍경. 마감 전날의 포스트잇 벽.',
    '좋은 브랜딩은 로고가 아니라 일관된 목소리에서 시작합니다.',
    '타이포그래피 팁: 한글 본문은 자간을 조금 좁히고 행간을 넉넉히.',
    '신규 클라이언트 사례를 공개합니다. 지역 베이커리의 패키지 리뉴얼.',
    '디자이너 채용 중입니다. 포트폴리오보다 생각하는 과정을 보고 싶어요.',
    'UX 리서치 인터뷰에서 자주 하는 실수 다섯 가지.',
    '피그마 컴포넌트 이름 규칙, 우리 팀은 이렇게 정했어요.',
    '브랜드 컬러를 고를 때 접근성 대비부터 확인하세요.',
    '스튜디오 나인의 금요일: 서로의 작업을 30분씩 크리틱합니다.',
    '아이콘 세트를 직접 그리는 이유, 그리고 그 비용.',
    '이번 분기 작업 모아 보기. 가장 오래 고민한 건 어느 것일까요?',
    '디자인 리뷰를 덜 아프게 만드는 질문 세 가지.',
    '모바일 첫 화면에서 사용자가 가장 먼저 보는 곳은 어디일까요?',
  ],
  tags: ['브랜딩', 'UX디자인', '타이포그래피', '디자인시스템', '포트폴리오', '프로젝트회고', '디자인팁', '로고디자인', '스튜디오나인'],
  strong: ['디자인팁', '프로젝트회고'],
}

const GENERAL: ContentPool = {
  lines: [
    '새 소식을 전해 드려요. 이번 달 준비한 이야기를 확인해 보세요.',
    '고객님이 보내 주신 후기를 소개합니다. 늘 감사합니다.',
    '자주 묻는 질문을 모아 정리했어요.',
    '이번 주 비하인드: 제품이 만들어지는 과정을 보여 드려요.',
    '작은 꿀팁 하나. 저장해 두면 언젠가 쓸모 있을 거예요.',
    '이벤트 당첨자를 발표합니다. 참여해 주신 모든 분 감사합니다.',
    '여러분의 의견으로 서비스가 이렇게 바뀌었어요.',
    '주말에 함께하면 좋은 소소한 추천.',
    '팀원을 소개합니다. 오늘은 고객 지원팀 이야기예요.',
    '공지: 연휴 기간 운영 시간을 안내드려요.',
  ],
  tags: ['이벤트', '신제품', '고객후기', '비하인드', '꿀팁', '공지', '일상'],
  strong: ['꿀팁', '고객후기'],
}

function contentFor(brandName: string): ContentPool {
  if (brandName.includes('모락') || /cafe|카페/i.test(brandName)) return CAFE
  if (brandName.includes('나인') || /studio|스튜디오|디자인/i.test(brandName)) return STUDIO
  return GENERAL
}

function makeText(random: () => number, pool: ContentPool, network: Network): string {
  let text = pick(random, pool.lines)
  const tagCount = network === 'linkedin' || network === 'x' || network === 'bluesky' ? Math.floor(random() * 2) + 1 : Math.floor(random() * 3) + 1
  const tags = new Set<string>()
  if (random() < 0.3) tags.add(pick(random, pool.strong))
  while (tags.size < tagCount) tags.add(pick(random, pool.tags))
  text += `\n\n${[...tags].map((t) => `#${t}`).join(' ')}`
  return text
}

function tagEffect(tag: string, pool: ContentPool): number {
  if (pool.strong.includes(tag)) return 1.3
  return 0.9 + (hashString(tag) % 100) / 600
}

// ───────────── 게시물 성과 ─────────────

interface Metrics {
  reach: number
  impressions: number
  likes: number
  comments: number
  shares: number
  saves: number
  videoViews: number
  clicks: number
}

/** 게시물이 충분히 퍼졌을 때(이틀쯤 뒤)의 최종 성과. 같은 씨앗이면 늘 같다. */
function finalMetrics(network: Network, persona: Persona, kind: PostKind, publishedAt: number, timeZone: string, text: string, followers: number, seed: string, pool: ContentPool): Metrics {
  const random = seeded('post', seed)
  const { weekday, hour } = zonedParts(publishedAt, timeZone)
  const time = activityPrior(network, weekday, hour) ** 1.6
  const effect = KIND_EFFECT[kind]
  const tags = extractHashtags(text).reduce((m, tag) => m * tagEffect(tag, pool), 1)
  const viral = random() < 0.05 ? between(random, 2.5, 5) : 1
  const reach = followers * persona.reachRate * time * effect.reach * logNormal(random, 0.3) * viral
  const likes = reach * persona.likeRate * effect.engagement * Math.min(1.8, tags) * logNormal(random, 0.2)
  const metrics = NETWORKS[network].metrics
  return {
    reach,
    impressions: reach * between(random, 1.2, 1.7),
    likes,
    comments: likes * between(random, 0.03, 0.09),
    shares: likes * between(random, 0.015, 0.06),
    saves: metrics.saves ? likes * between(random, 0.04, 0.14) * (kind === 'carousel' ? 1.8 : 1) : 0,
    videoViews: kind === 'video' || kind === 'reel' ? reach * between(random, 0.9, 1.6) : 0,
    clicks: kind === 'link' ? reach * between(random, 0.01, 0.03) : reach * between(random, 0, 0.003),
  }
}

/** 올린 뒤 시간이 지날수록 반응이 쌓인다(10시간 정도면 대부분 모인다). */
function ageFactor(ageMs: number): number {
  return ageMs <= 0 ? 0 : 1 - Math.exp(-ageMs / (10 * HOUR))
}

function postValues(network: Network, m: Metrics, factor: number) {
  const metrics = NETWORKS[network].metrics
  const n = (value: number) => Math.round(value * factor)
  return {
    likes: n(m.likes),
    comments: n(m.comments),
    shares: n(m.shares),
    saves: n(m.saves),
    impressions: metrics.impressions ? n(m.impressions) : null,
    reach: metrics.reach ? n(m.reach) : null,
    videoViews: metrics.videoViews ? n(m.videoViews) : null,
    clicks: n(m.clicks),
  }
}

// ───────────── 데모 계정 ─────────────

interface DayContext {
  ctx: Ctx
  account: AccountRow
  persona: Persona
  pool: ContentPool
  timeZone: string
  now: number
}

/** 하루치 게시물·지표를 만들고 그날의 팔로워 수를 돌려준다. */
function generateDay(day: DayContext, date: string, previousFollowers: number): number {
  const { ctx, account, persona, pool, timeZone, now } = day
  const random = seeded('day', account.id, account.handle, date)
  const expected = persona.postsPerWeek / 7
  const count = random() < expected ? (random() < expected * 0.25 ? 2 : 1) : 0
  let dayLikes = 0
  let dayImpressions = 0

  for (let i = 0; i < count; i++) {
    const hour = weightedPick(random, persona.hours)
    const minute = Math.floor(random() * 60)
    const publishedAt = zonedToUtc(date, `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, timeZone)
    const kind = weightedPick(random, persona.kinds)
    const text = makeText(random, pool, account.network)
    if (publishedAt > now) continue
    const externalId = `demo-${account.id}-${date}-${i}`
    const final = finalMetrics(account.network, persona, kind, publishedAt, timeZone, text, previousFollowers, externalId, pool)
    const factor = ageFactor(now - publishedAt)
    const v = postValues(account.network, final, factor)
    dayLikes += final.likes * factor
    dayImpressions += final.impressions * factor
    ctx.db.run(
      `INSERT INTO network_posts (account_id, external_id, url, text, kind, thumbnail, published_at, likes, comments, shares, saves,
         impressions, reach, video_views, clicks, followers_at, updated_at)
       VALUES (?, ?, '', ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, external_id) DO UPDATE SET likes = excluded.likes, comments = excluded.comments, shares = excluded.shares,
         saves = excluded.saves, impressions = excluded.impressions, reach = excluded.reach, video_views = excluded.video_views,
         clicks = excluded.clicks, updated_at = excluded.updated_at`,
      account.id, externalId, text, kind, publishedAt, v.likes, v.comments, v.shares, v.saves, v.impressions, v.reach, v.videoViews,
      v.clicks, Math.round(previousFollowers), now,
    )
  }

  // 오늘은 지금까지 지난 만큼만 반영한다.
  const dayStart = startOfDay(date, timeZone)
  const progress = Math.min(1, Math.max(0, (now - dayStart) / DAY))
  const net = previousFollowers * persona.growth * between(random, 0.2, 1.8) + dayLikes * 0.02 - (random() < 0.1 ? previousFollowers * 0.0008 : 0)
  const followers = Math.max(0, Math.round(previousFollowers + net * progress))
  const { weekday } = zonedParts(dayStart + 12 * HOUR, timeZone)
  const weekdayFactor = weekday >= 5 ? 1.1 : 1
  const impressions = (followers * persona.baseImpressions * between(random, 0.75, 1.25) * weekdayFactor) * progress + dayImpressions
  const metrics = NETWORKS[account.network].metrics
  ctx.db.run(
    `INSERT INTO account_daily (account_id, date, followers, impressions, reach, profile_views, link_clicks) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id, date) DO UPDATE SET followers = excluded.followers, impressions = excluded.impressions, reach = excluded.reach,
       profile_views = excluded.profile_views, link_clicks = excluded.link_clicks`,
    account.id, date, followers,
    metrics.impressions ? Math.round(impressions) : null,
    metrics.reach ? Math.round(impressions * between(random, 0.55, 0.7)) : null,
    Math.round(impressions * 0.015),
    Math.round(impressions * 0.003),
  )
  return followers
}

/** 계정을 처음 만들 때 지난 90일을 채운다. 오늘 팔로워가 target 근처가 되도록 거꾸로 시작값을 잡는다. */
export function simulateAccountHistory(ctx: Ctx, account: AccountRow, target: number, days = 90, now = Date.now()) {
  const brand = getBrand(ctx, account.brand_id)
  const persona = personaFor(account.network, `${account.id}|${account.handle}`)
  const day: DayContext = { ctx, account, persona, pool: contentFor(brand.name), timeZone: brand.timezone, now }
  const today = todayIn(brand.timezone, now)
  let followers = target / (1 + persona.growth * 1.05) ** days
  ctx.db.tx(() => {
    for (const date of dateRange(addDays(today, -(days - 1)), today)) {
      followers = generateDay(day, date, followers)
      if (date >= addDays(today, -20)) generateInbox(ctx, account, date, brand.timezone, now)
    }
    ctx.db.run('UPDATE accounts SET followers = ?, last_synced_at = ?, status = ?, status_message = ? WHERE id = ?', followers, now, account.status === 'paused' ? 'paused' : 'ok', '', account.id)
  })
}

/** 마지막 기록 다음 날부터 오늘까지 채우고, 최근 게시물의 반응을 시간에 맞게 키운다. */
export function advanceDemoAccount(ctx: Ctx, account: AccountRow, now = Date.now()) {
  const brand = getBrand(ctx, account.brand_id)
  const last = ctx.db.value<string>('SELECT MAX(date) FROM account_daily WHERE account_id = ?', account.id)
  if (!last) {
    simulateAccountHistory(ctx, account, account.followers || defaultFollowers(account.network), 90, now)
    return
  }
  const persona = personaFor(account.network, `${account.id}|${account.handle}`)
  const pool = contentFor(brand.name)
  const day: DayContext = { ctx, account, persona, pool, timeZone: brand.timezone, now }
  const today = todayIn(brand.timezone, now)
  // 너무 오래 꺼져 있었으면 최근 120일만 채운다.
  const from = last < addDays(today, -120) ? addDays(today, -120) : last
  let followers = ctx.db.value<number>('SELECT followers FROM account_daily WHERE account_id = ? AND date < ? ORDER BY date DESC LIMIT 1', account.id, from) ?? account.followers

  ctx.db.tx(() => {
    for (const date of dateRange(from, today)) {
      followers = generateDay(day, date, followers)
      generateInbox(ctx, account, date, brand.timezone, now)
    }
    // 플래너에서 올린 데모 게시물을 포함해 최근 3일 게시물의 반응을 키운다.
    const recent = ctx.db.all<{ id: number; external_id: string; kind: PostKind; text: string; published_at: number; followers_at: number }>(
      'SELECT id, external_id, kind, text, published_at, followers_at FROM network_posts WHERE account_id = ? AND published_at > ?',
      account.id, now - 3 * DAY,
    )
    for (const post of recent) {
      const final = finalMetrics(account.network, persona, post.kind, post.published_at, brand.timezone, post.text, post.followers_at || followers, post.external_id, pool)
      const v = postValues(account.network, final, ageFactor(now - post.published_at))
      ctx.db.run(
        'UPDATE network_posts SET likes = ?, comments = ?, shares = ?, saves = ?, impressions = ?, reach = ?, video_views = ?, clicks = ?, updated_at = ? WHERE id = ?',
        v.likes, v.comments, v.shares, v.saves, v.impressions, v.reach, v.videoViews, v.clicks, now, post.id,
      )
    }
    ctx.db.run("UPDATE accounts SET followers = ?, last_synced_at = ?, status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'ok' END, status_message = '' WHERE id = ?", followers, now, account.id)
  })
}

/** 플래너에서 데모 계정으로 '게시'하면 실제로 올리는 대신 분석 데이터에 글을 추가한다. */
export function demoPublish(ctx: Ctx, account: AccountRow, input: { text: string; media: MediaItem[]; link: string; targetId: number }, now = Date.now()) {
  const video = input.media.some((m) => m.kind === 'video')
  const kind: PostKind = video
    ? account.network === 'instagram' ? 'reel' : 'video'
    : input.media.length > 1 && NETWORKS[account.network].kinds.includes('carousel') ? 'carousel'
    : input.media.length ? 'image'
    : input.link ? 'link' : 'text'
  const allowed = NETWORKS[account.network].kinds
  const externalId = `demo-pub-${input.targetId}-${now}`
  ctx.db.run(
    `INSERT INTO network_posts (account_id, external_id, url, text, kind, thumbnail, published_at, followers_at, post_target_id, updated_at)
     VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
    account.id, externalId, input.text, allowed.includes(kind) ? kind : allowed[0], input.media.find((m) => m.kind === 'image')?.url ?? '',
    now, account.followers, input.targetId, now,
  )
  return { externalId, url: '' }
}

// ───────────── 데모 인박스 ─────────────

const INBOX_TEMPLATES: { text: string; sentiment: 'positive' | 'neutral' | 'negative' | 'question'; kind?: 'comment' | 'mention' | 'message' }[] = [
  { text: '사진 너무 예뻐요! 다음 주에 꼭 가 볼게요 😍', sentiment: 'positive' },
  { text: '혹시 주말에도 영업하시나요?', sentiment: 'question' },
  { text: '주차할 곳이 있을까요?', sentiment: 'question' },
  { text: '지난번에 주문한 게 아직 안 왔어요. 확인 부탁드립니다.', sentiment: 'negative', kind: 'message' },
  { text: '이 글 보고 친구랑 다녀왔는데 정말 좋았어요!', sentiment: 'positive' },
  { text: '가격 정보도 함께 알려 주시면 좋겠어요.', sentiment: 'question' },
  { text: '@친구 여기 같이 가자!', sentiment: 'neutral', kind: 'mention' },
  { text: '단체 예약도 가능한가요? 12명 정도예요.', sentiment: 'question', kind: 'message' },
  { text: '응대가 너무 불친절했어요. 개선 부탁드립니다.', sentiment: 'negative' },
  { text: '늘 좋은 정보 감사합니다 🙏', sentiment: 'positive' },
  { text: '이번 시즌 한정은 언제까지인가요?', sentiment: 'question' },
  { text: '오늘 다녀왔어요. 분위기 최고!', sentiment: 'positive' },
  { text: '저희 회사 협업 제안을 드리고 싶습니다. 담당자 연락처를 알 수 있을까요?', sentiment: 'neutral', kind: 'message' },
  { text: '앱으로 주문하면 적립도 되나요?', sentiment: 'question' },
  { text: '좋은 글 공유합니다. 다들 읽어 보세요.', sentiment: 'positive', kind: 'mention' },
  { text: '링크가 안 열려요.', sentiment: 'negative' },
  { text: '저도 같은 생각이에요. 공감합니다.', sentiment: 'neutral' },
  { text: '혹시 채용 계획 있으신가요? 지원하고 싶어요.', sentiment: 'question' },
]

const AUTHORS = [
  ['jiwoo.day', '김지우'], ['minseo_log', '이민서'], ['hyun.coffee', '박현'], ['seoyeon.k', '최서연'], ['doyun_walks', '정도윤'],
  ['haeun.plan', '강하은'], ['yujin_eats', '윤유진'], ['jun.design', '임준'], ['soa.film', '한소아'], ['taeho.run', '오태호'],
  ['nari.studio', '서나리'], ['eunji.home', '신은지'], ['woojin.dev', '권우진'], ['ara_daily', '황아라'], ['siwoo.trip', '안시우'],
] as const

const REPLIES = ['감사합니다! 다음에도 들러 주세요 😊', '네, 주말에도 영업합니다. 오전 9시부터예요!', '불편을 드려 죄송합니다. 메시지로 자세히 안내드릴게요.', '좋게 봐 주셔서 감사해요!']

function generateInbox(ctx: Ctx, account: AccountRow, date: string, timeZone: string, now: number) {
  const random = seeded('inbox', account.id, date)
  const count = random() < 0.35 ? 0 : random() < 0.75 ? 1 : 2
  for (let i = 0; i < count; i++) {
    const template = pick(random, INBOX_TEMPLATES)
    const receivedAt = startOfDay(date, timeZone) + Math.floor(between(random, 8, 23.5) * HOUR)
    const [handle, name] = pick(random, AUTHORS)
    if (receivedAt > now) continue
    const kind = template.kind === 'message' && !['instagram', 'facebook', 'x', 'linkedin'].includes(account.network) ? 'comment' : template.kind ?? 'comment'
    const age = now - receivedAt
    const status = age > 5 * DAY ? pick(random, ['replied', 'archived', 'read', 'replied'] as const) : age > 2 * DAY && random() < 0.5 ? 'read' : 'new'
    const post = ctx.db.get<{ text: string }>('SELECT text FROM network_posts WHERE account_id = ? AND published_at < ? ORDER BY published_at DESC LIMIT 1', account.id, receivedAt)
    ctx.db.run(
      `INSERT OR IGNORE INTO inbox_items (account_id, kind, external_id, author_handle, author_name, author_avatar, text, post_url, post_excerpt, ref,
         received_at, status, reply_text, replied_at, sentiment)
       VALUES (?, ?, ?, ?, ?, '', ?, '', ?, '', ?, ?, ?, ?, ?)`,
      account.id, kind, `demo-inbox-${account.id}-${date}-${i}`, handle, name, template.text,
      (post?.text ?? '').split('\n')[0].slice(0, 80), receivedAt, status,
      status === 'replied' ? pick(random, REPLIES) : '', status === 'replied' ? receivedAt + 3 * HOUR : null, template.sentiment,
    )
  }
}

// ───────────── 데모 경쟁사 ─────────────

function competitorTarget(ctx: Ctx, competitor: CompetitorRow): number {
  const random = seeded('rival', competitor.network, competitor.handle)
  const mine = ctx.db.value<number>('SELECT AVG(followers) FROM accounts WHERE brand_id = ? AND network = ?', competitor.brand_id, competitor.network)
  return Math.round((mine || defaultFollowers(competitor.network)) * between(random, 0.45, 2.3))
}

function generateCompetitorDay(ctx: Ctx, competitor: CompetitorRow, persona: Persona, pool: ContentPool, timeZone: string, date: string, previous: number, now: number): number {
  const random = seeded('rival-day', competitor.id, competitor.handle, date)
  const count = random() < persona.postsPerWeek / 7 ? 1 : 0
  let posts = ctx.db.value<number>('SELECT posts_count FROM competitor_daily WHERE competitor_id = ? AND date < ? ORDER BY date DESC LIMIT 1', competitor.id, date) ?? Math.round(previous / 40)
  for (let i = 0; i < count; i++) {
    const hour = weightedPick(random, persona.hours)
    const publishedAt = zonedToUtc(date, `${String(hour).padStart(2, '0')}:${String(Math.floor(random() * 60)).padStart(2, '0')}`, timeZone)
    const kind = weightedPick(random, persona.kinds)
    const text = makeText(random, pool, competitor.network)
    if (publishedAt > now) continue
    const externalId = `rival-${competitor.id}-${date}-${i}`
    const final = finalMetrics(competitor.network, persona, kind, publishedAt, timeZone, text, previous, externalId, pool)
    const factor = ageFactor(now - publishedAt)
    ctx.db.run(
      `INSERT INTO competitor_posts (competitor_id, external_id, url, text, kind, published_at, likes, comments, shares)
       VALUES (?, ?, '', ?, ?, ?, ?, ?, ?)
       ON CONFLICT(competitor_id, external_id) DO UPDATE SET likes = excluded.likes, comments = excluded.comments, shares = excluded.shares`,
      competitor.id, externalId, text, kind, publishedAt,
      Math.round(final.likes * factor), Math.round(final.comments * factor), Math.round(final.shares * factor),
    )
    posts++
  }
  const dayStart = startOfDay(date, timeZone)
  const progress = Math.min(1, Math.max(0, (now - dayStart) / DAY))
  const followers = Math.max(0, Math.round(previous + previous * persona.growth * between(random, 0.1, 1.9) * progress))
  ctx.db.run(
    `INSERT INTO competitor_daily (competitor_id, date, followers, posts_count) VALUES (?, ?, ?, ?)
     ON CONFLICT(competitor_id, date) DO UPDATE SET followers = excluded.followers, posts_count = excluded.posts_count`,
    competitor.id, date, followers, posts,
  )
  return followers
}

export function advanceDemoCompetitor(ctx: Ctx, competitor: CompetitorRow, now = Date.now()) {
  const brand = getBrand(ctx, competitor.brand_id)
  const persona = personaFor(competitor.network, `rival|${competitor.handle}`)
  const pool = contentFor(brand.name)
  const today = todayIn(brand.timezone, now)
  const last = ctx.db.value<string>('SELECT MAX(date) FROM competitor_daily WHERE competitor_id = ?', competitor.id)
  let from: string
  let followers: number
  if (!last) {
    from = addDays(today, -89)
    followers = competitorTarget(ctx, competitor) / (1 + persona.growth) ** 90
  } else {
    from = last < addDays(today, -120) ? addDays(today, -120) : last
    followers = ctx.db.value<number>('SELECT followers FROM competitor_daily WHERE competitor_id = ? AND date < ? ORDER BY date DESC LIMIT 1', competitor.id, from)
      ?? competitorTarget(ctx, competitor)
  }
  ctx.db.tx(() => {
    for (const date of dateRange(from, today)) {
      followers = generateCompetitorDay(ctx, competitor, persona, pool, brand.timezone, date, followers, now)
    }
    ctx.db.run("UPDATE competitors SET last_synced_at = ?, status = 'ok', status_message = '' WHERE id = ?", now, competitor.id)
  })
}

export { MINUTE as SIMULATION_TICK }
