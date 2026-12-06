// 분석 계산. 웹 화면, MCP 도구, 리포트가 모두 이 함수들을 쓴다.
//
// 용어
// - 참여(engagement) = 좋아요 + 댓글 + 공유 + 저장
// - 게시물 참여율 = 참여 ÷ 도달 × 100 (도달을 주지 않는 네트워크는 게시 당시 팔로워로 나눈다)
// - 기간 참여율 = 기간 안 게시물 참여율의 평균
// - 날짜는 모두 브랜드 시간대 기준

import { activityPrior } from './audience.ts'
import { AppError, accountOfBrand, getAccount, getBrand, metricAccounts, toAccountSummary, toCompetitor } from './domain.ts'
import type { AccountRow, CompetitorRow, Ctx } from './domain.ts'
import { COMPETITOR_NETWORK_IDS, NETWORKS, extractHashtags } from './networks.ts'
import type { Network, PostKind } from './networks.ts'
import { DAY, addDays, dateOf, dateRange, daysBetween, previousRange, startOfDay, zonedParts } from './time.ts'
import type {
  AccountAnalytics, AccountOverview, BestTimes, BrandOverview, CompetitorComparison, CompetitorPost, CompetitorRow as ComparisonRow,
  HashtagStat, KindStat, Kpis, LinkStats, NetworkPost, Point, PostList, PostSort, Range,
} from './types.ts'

export interface PostRow {
  id: number
  account_id: number
  external_id: string
  url: string
  text: string
  kind: PostKind
  thumbnail: string
  published_at: number
  likes: number
  comments: number
  shares: number
  saves: number
  impressions: number | null
  reach: number | null
  video_views: number | null
  clicks: number
  followers_at: number
  post_target_id: number | null
}

const ENGAGEMENT_SQL = '(p.likes + p.comments + p.shares + p.saves)'
const RATE_SQL = `(${ENGAGEMENT_SQL}) * 100.0 / CASE WHEN COALESCE(p.reach, 0) > 0 THEN p.reach ELSE MAX(p.followers_at, 1) END`

export const engagementOf = (p: Pick<PostRow, 'likes' | 'comments' | 'shares' | 'saves'>) => p.likes + p.comments + p.shares + p.saves

export function rateOf(p: Pick<PostRow, 'likes' | 'comments' | 'shares' | 'saves' | 'reach' | 'followers_at'>): number {
  const base = p.reach && p.reach > 0 ? p.reach : Math.max(p.followers_at, 1)
  return (engagementOf(p) * 100) / base
}

const round = (value: number, digits = 2) => Number(value.toFixed(digits))

export function toNetworkPost(row: PostRow, network: Network, handle: string): NetworkPost {
  const metrics = NETWORKS[network].metrics
  return {
    id: row.id,
    account_id: row.account_id,
    network,
    handle,
    external_id: row.external_id,
    url: row.url,
    text: row.text,
    kind: row.kind,
    thumbnail: row.thumbnail,
    published_at: row.published_at,
    likes: row.likes,
    comments: row.comments,
    shares: row.shares,
    saves: row.saves,
    impressions: metrics.impressions ? row.impressions ?? 0 : null,
    reach: metrics.reach ? row.reach ?? 0 : null,
    video_views: metrics.videoViews ? row.video_views ?? 0 : null,
    clicks: row.clicks,
    engagement: engagementOf(row),
    engagement_rate: round(rateOf(row)),
    from_planner: row.post_target_id !== null,
  }
}

/** 기간의 시작·끝 순간(끝은 포함하지 않음) */
export function rangeBounds(range: Range, timeZone: string): [number, number] {
  return [startOfDay(range.from, timeZone), startOfDay(addDays(range.to, 1), timeZone)]
}

function postsOf(ctx: Ctx, accountId: number, start: number, end: number): PostRow[] {
  return ctx.db.all<PostRow>(
    'SELECT * FROM network_posts WHERE account_id = ? AND published_at >= ? AND published_at < ? ORDER BY published_at',
    accountId, start, end,
  )
}

function emptyKpis(): Kpis {
  return {
    followers: 0, followers_start: 0, net_followers: 0, impressions: null, reach: null, engagement: 0, engagement_rate: 0,
    posts: 0, avg_engagement: 0, likes: 0, comments: 0, shares: 0, saves: 0, video_views: 0, clicks: 0,
  }
}

function followersAt(ctx: Ctx, account: AccountRow, date: string): number | null {
  return ctx.db.value<number>('SELECT followers FROM account_daily WHERE account_id = ? AND date <= ? ORDER BY date DESC LIMIT 1', account.id, date) ?? null
}

/** 한 계정의 기간 지표 */
export function accountKpis(ctx: Ctx, account: AccountRow, range: Range, timeZone: string): Kpis {
  const kpis = emptyKpis()
  const metrics = NETWORKS[account.network].metrics
  const end = followersAt(ctx, account, range.to)
  const before = followersAt(ctx, account, addDays(range.from, -1))
  const firstInRange = ctx.db.value<number>(
    'SELECT followers FROM account_daily WHERE account_id = ? AND date >= ? AND date <= ? ORDER BY date LIMIT 1',
    account.id, range.from, range.to,
  )
  kpis.followers = end ?? account.followers
  kpis.followers_start = before ?? firstInRange ?? kpis.followers
  kpis.net_followers = kpis.followers - kpis.followers_start

  const sums = ctx.db.get<{ impressions: number | null; reach: number | null }>(
    'SELECT SUM(impressions) AS impressions, SUM(reach) AS reach FROM account_daily WHERE account_id = ? AND date >= ? AND date <= ?',
    account.id, range.from, range.to,
  )
  kpis.impressions = metrics.impressions ? sums?.impressions ?? 0 : null
  kpis.reach = metrics.reach ? sums?.reach ?? 0 : null

  const [start, finish] = rangeBounds(range, timeZone)
  const posts = postsOf(ctx, account.id, start, finish)
  addPosts(kpis, posts)
  return kpis
}

function addPosts(kpis: Kpis, posts: PostRow[]) {
  let rateSum = kpis.engagement_rate * kpis.posts
  for (const post of posts) {
    kpis.likes += post.likes
    kpis.comments += post.comments
    kpis.shares += post.shares
    kpis.saves += post.saves
    kpis.video_views += post.video_views ?? 0
    kpis.clicks += post.clicks
    kpis.engagement += engagementOf(post)
    rateSum += rateOf(post)
  }
  kpis.posts += posts.length
  kpis.engagement_rate = kpis.posts ? round(rateSum / kpis.posts) : 0
  kpis.avg_engagement = kpis.posts ? round(kpis.engagement / kpis.posts, 1) : 0
}

/** 여러 계정 지표를 더한다(참여율은 게시물 수로 가중 평균). */
export function sumKpis(list: Kpis[]): Kpis {
  const total = emptyKpis()
  let rateSum = 0
  for (const k of list) {
    total.followers += k.followers
    total.followers_start += k.followers_start
    total.net_followers += k.net_followers
    if (k.impressions !== null) total.impressions = (total.impressions ?? 0) + k.impressions
    if (k.reach !== null) total.reach = (total.reach ?? 0) + k.reach
    total.engagement += k.engagement
    total.posts += k.posts
    total.likes += k.likes
    total.comments += k.comments
    total.shares += k.shares
    total.saves += k.saves
    total.video_views += k.video_views
    total.clicks += k.clicks
    rateSum += k.engagement_rate * k.posts
  }
  total.engagement_rate = total.posts ? round(rateSum / total.posts) : 0
  total.avg_engagement = total.posts ? round(total.engagement / total.posts, 1) : 0
  return total
}

// ───────────── 일별 시계열 ─────────────

/**
 * 일별 팔로워. 기록이 빠진 날은 바로 앞 기록으로 이어 채워 날짜가 끊기지 않게 한다.
 * 계정을 연결하기 전(첫 기록보다 앞선 날)은 지어낼 수 없으므로 뺀다. 그래서 배열이 기간보다 짧을 수 있다.
 */
function dailyFollowers(ctx: Ctx, accountId: number, range: Range): Point[] {
  const rows = ctx.db.all<{ date: string; followers: number }>(
    'SELECT date, followers FROM account_daily WHERE account_id = ? AND date <= ? ORDER BY date',
    accountId, range.to,
  )
  const map = new Map(rows.map((row) => [row.date, row.followers]))
  let last = [...rows].reverse().find((row) => row.date < range.from)?.followers ?? null
  const out: Point[] = []
  for (const date of dateRange(range.from, range.to)) {
    if (map.has(date)) last = map.get(date) as number
    if (last !== null) out.push({ date, value: last })
  }
  return out
}

/** 하루 순증 = 그날 팔로워 − 전날 팔로워(연결 첫날은 비교할 전날이 없어 뺀다) */
function dailyNet(ctx: Ctx, accountId: number, range: Range): Point[] {
  const series = dailyFollowers(ctx, accountId, { from: addDays(range.from, -1), to: range.to })
  const out: Point[] = []
  for (let i = 1; i < series.length; i++) {
    if (series[i].date >= range.from) out.push({ date: series[i].date, value: series[i].value - series[i - 1].value })
  }
  return out
}

/** 노출·도달 일별 값. 첫 기록 이후 빠진 날은 0으로 채운다. */
function dailyColumn(ctx: Ctx, accountId: number, range: Range, column: 'impressions' | 'reach'): Point[] {
  const rows = ctx.db.all<{ date: string; value: number | null }>(
    `SELECT date, ${column} AS value FROM account_daily WHERE account_id = ? AND date >= ? AND date <= ? ORDER BY date`,
    accountId, range.from, range.to,
  )
  if (!rows.length) return []
  const map = new Map(rows.map((row) => [row.date, row.value ?? 0]))
  return dateRange(rows[0].date, range.to).map((date) => ({ date, value: map.get(date) ?? 0 }))
}

/** 게시물에서 일별 합계를 만든다(기간의 모든 날짜를 0으로 채운다). */
function dailyFromPosts(posts: PostRow[], range: Range, timeZone: string, pick: (post: PostRow) => number): Point[] {
  const totals = new Map(dateRange(range.from, range.to).map((date) => [date, 0]))
  for (const post of posts) {
    const date = dateOf(post.published_at, timeZone)
    if (totals.has(date)) totals.set(date, (totals.get(date) ?? 0) + pick(post))
  }
  return [...totals].map(([date, value]) => ({ date, value }))
}

// ───────────── 계정 분석 ─────────────

export function kindStats(posts: PostRow[], network: Network): KindStat[] {
  const groups = new Map<PostKind, PostRow[]>()
  for (const post of posts) groups.set(post.kind, [...(groups.get(post.kind) ?? []), post])
  const hasReach = NETWORKS[network].metrics.reach
  return [...groups]
    .map(([kind, list]) => ({
      kind,
      posts: list.length,
      avg_engagement: round(list.reduce((sum, p) => sum + engagementOf(p), 0) / list.length, 1),
      avg_engagement_rate: round(list.reduce((sum, p) => sum + rateOf(p), 0) / list.length),
      avg_reach: hasReach ? Math.round(list.reduce((sum, p) => sum + (p.reach ?? 0), 0) / list.length) : null,
    }))
    .sort((a, b) => b.avg_engagement_rate - a.avg_engagement_rate)
}

export function hashtagStats(posts: PostRow[], minPosts = 2): HashtagStat[] {
  const groups = new Map<string, PostRow[]>()
  for (const post of posts) {
    for (const tag of extractHashtags(post.text)) groups.set(tag, [...(groups.get(tag) ?? []), post])
  }
  return [...groups]
    .filter(([, list]) => list.length >= minPosts)
    .map(([tag, list]) => ({
      tag,
      posts: list.length,
      avg_engagement: round(list.reduce((sum, p) => sum + engagementOf(p), 0) / list.length, 1),
      avg_engagement_rate: round(list.reduce((sum, p) => sum + rateOf(p), 0) / list.length),
    }))
    .sort((a, b) => b.avg_engagement_rate - a.avg_engagement_rate)
    .slice(0, 20)
}

/**
 * 최적 게시 시간. 최근 90일 게시물의 참여율을 계정 평균으로 나눈 값(1 = 평균)을 요일·시간 칸에 모으고,
 * 기록이 적은 칸은 네트워크 일반 경향과 섞는다(칸마다 가상의 게시물 2개만큼). 옆 시간과 살짝 고르게 다듬는다.
 */
export function bestTimes(ctx: Ctx, account: AccountRow, timeZone: string, now = Date.now()): BestTimes {
  const posts = ctx.db.all<PostRow>(
    'SELECT * FROM network_posts WHERE account_id = ? AND published_at >= ? AND published_at <= ?',
    account.id, now - 90 * DAY, now,
  )
  const rates = posts.map(rateOf)
  const mean = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : 1
  const sums = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  const counts = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  posts.forEach((post, i) => {
    const { weekday, hour } = zonedParts(post.published_at, timeZone)
    sums[weekday][hour] += mean > 0 ? rates[i] / mean : 0
    counts[weekday][hour] += 1
  })

  const method: BestTimes['method'] = posts.length < 8 ? 'default' : posts.length < 40 ? 'blended' : 'history'
  const weight = method === 'default' ? 1e6 : 2
  // 일반 경향도 평균이 1이 되게 맞춰야 내 기록(평균 대비 배수)과 같은 눈금으로 섞인다.
  const priors = Array.from({ length: 7 }, (_, w) => Array.from({ length: 24 }, (_, h) => activityPrior(account.network, w, h)))
  const priorMean = priors.flat().reduce((a, b) => a + b, 0) / (7 * 24)
  const raw = sums.map((row, w) => row.map((sum, h) => (sum + weight * (priors[w][h] / priorMean)) / (counts[w][h] + weight)))
  const smooth = raw.map((row) => row.map((value, h) => 0.25 * row[(h + 23) % 24] + 0.5 * value + 0.25 * row[(h + 1) % 24]))
  const flat = smooth.flat()
  const min = Math.min(...flat)
  const max = Math.max(...flat)
  const grid = smooth.map((row) => row.map((value) => round(max > min ? (value - min) / (max - min) : 0.5, 3)))

  const cells = grid.flatMap((row, weekday) => row.map((score, hour) => ({ weekday, hour, score, posts: counts[weekday][hour] })))
  cells.sort((a, b) => b.score - a.score)
  const top: BestTimes['top'] = []
  for (const cell of cells) {
    if (top.some((t) => t.weekday === cell.weekday && Math.abs(t.hour - cell.hour) < 3)) continue
    top.push(cell)
    if (top.length === 5) break
  }
  return { timezone: timeZone, grid, counts, top, based_on_posts: posts.length, method }
}

export function accountAnalytics(ctx: Ctx, accountId: number, range: Range): AccountAnalytics {
  const account = getAccount(ctx, accountId)
  const brand = getBrand(ctx, account.brand_id)
  const tz = brand.timezone
  const previous = previousRange(range.from, range.to)
  const metrics = NETWORKS[account.network].metrics
  const [start, end] = rangeBounds(range, tz)
  const posts = postsOf(ctx, account.id, start, end)
  return {
    account: toAccountSummary(account),
    range,
    previous,
    kpis: { current: accountKpis(ctx, account, range, tz), previous: accountKpis(ctx, account, previous, tz) },
    series: {
      followers: dailyFollowers(ctx, account.id, range),
      net_followers: dailyNet(ctx, account.id, range),
      impressions: metrics.impressions ? dailyColumn(ctx, account.id, range, 'impressions') : null,
      reach: metrics.reach ? dailyColumn(ctx, account.id, range, 'reach') : null,
      engagement: dailyFromPosts(posts, range, tz, engagementOf),
      posts: dailyFromPosts(posts, range, tz, () => 1),
    },
    by_kind: kindStats(posts, account.network),
    best_times: bestTimes(ctx, account, tz),
    hashtags: hashtagStats(posts),
  }
}

// ───────────── 브랜드 개요 ─────────────

export function brandOverviewCore(ctx: Ctx, brandId: number, range: Range, accountIds?: number[]) {
  const brand = getBrand(ctx, brandId)
  const tz = brand.timezone
  const previous = previousRange(range.from, range.to)
  // 직접 게시 계정(네이버 블로그)은 지표가 없어 개요·합계에서 뺀다.
  const accounts = metricAccounts(ctx, brandId).filter((a) => !accountIds || accountIds.includes(a.id))
  const [start, end] = rangeBounds(range, tz)
  const allPosts: PostRow[] = []
  const overviews: AccountOverview[] = accounts.map((account) => {
    allPosts.push(...postsOf(ctx, account.id, start, end))
    return {
      account: toAccountSummary(account),
      kpis: { current: accountKpis(ctx, account, range, tz), previous: accountKpis(ctx, account, previous, tz) },
      followers: dailyFollowers(ctx, account.id, range),
    }
  })
  return {
    range,
    previous,
    totals: {
      current: sumKpis(overviews.map((o) => o.kpis.current)),
      previous: sumKpis(overviews.map((o) => o.kpis.previous)),
    },
    accounts: overviews,
    engagement: dailyFromPosts(allPosts, range, tz, engagementOf),
  }
}

export function brandOverview(ctx: Ctx, brandId: number, range: Range, upcoming: BrandOverview['upcoming']): BrandOverview {
  const core = brandOverviewCore(ctx, brandId, range)
  return {
    ...core,
    upcoming,
    top_posts: listPosts(ctx, brandId, { from: range.from, to: range.to, sort: 'engagement', limit: 5 }).items,
    inbox_new: ctx.db.value<number>(
      "SELECT COUNT(*) FROM inbox_items i JOIN accounts a ON a.id = i.account_id WHERE a.brand_id = ? AND i.status = 'new'",
      brandId,
    ) ?? 0,
  }
}

// ───────────── 게시물 목록 ─────────────

const SORT_SQL: Record<PostSort, string> = {
  recent: 'p.published_at',
  engagement: ENGAGEMENT_SQL,
  engagement_rate: RATE_SQL,
  reach: 'COALESCE(p.reach, 0)',
  impressions: 'COALESCE(p.impressions, 0)',
  likes: 'p.likes',
  comments: 'p.comments',
  shares: 'p.shares',
}

export interface PostQuery {
  from: string
  to: string
  account?: number | null
  sort?: PostSort
  kind?: PostKind | null
  q?: string | null
  limit?: number
  offset?: number
}

export function listPosts(ctx: Ctx, brandId: number, query: PostQuery): PostList {
  const brand = getBrand(ctx, brandId)
  if (query.account) accountOfBrand(ctx, brandId, query.account)
  const [start, end] = rangeBounds({ from: query.from, to: query.to }, brand.timezone)
  const where = ['a.brand_id = ?', 'p.published_at >= ?', 'p.published_at < ?']
  const params: (string | number)[] = [brandId, start, end]
  if (query.account) {
    where.push('p.account_id = ?')
    params.push(query.account)
  }
  if (query.kind) {
    where.push('p.kind = ?')
    params.push(query.kind)
  }
  if (query.q?.trim()) {
    where.push("p.text LIKE ? ESCAPE '\\'")
    params.push(`%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
  }
  const sort = SORT_SQL[query.sort ?? 'recent'] ?? SORT_SQL.recent
  const limit = Math.min(100, Math.max(1, query.limit ?? 20))
  const offset = Math.max(0, query.offset ?? 0)
  const from = `FROM network_posts p JOIN accounts a ON a.id = p.account_id WHERE ${where.join(' AND ')}`
  const total = ctx.db.value<number>(`SELECT COUNT(*) ${from}`, ...params) ?? 0
  const rows = ctx.db.all<PostRow & { network: Network; handle: string }>(
    `SELECT p.*, a.network, a.handle ${from} ORDER BY ${sort} DESC, p.published_at DESC LIMIT ? OFFSET ?`,
    ...params, limit, offset,
  )
  return { total, items: rows.map((row) => toNetworkPost(row, row.network, row.handle)) }
}

// ───────────── 경쟁사 비교 ─────────────

interface CompetitorPostRow {
  id: number
  competitor_id: number
  external_id: string
  url: string
  text: string
  kind: PostKind
  published_at: number
  likes: number
  comments: number
  shares: number
}

/** calc는 순증 계산용(기간 직전 기록 포함), chart는 화면에 그릴 기간 안 기록 */
function comparisonRow(
  base: Pick<ComparisonRow, 'kind' | 'id' | 'network' | 'handle' | 'display_name' | 'avatar_url'>,
  calc: Point[],
  chart: Point[],
  fallbackFollowers: number,
  posts: { likes: number; comments: number; shares: number }[],
  days: number,
): ComparisonRow {
  const followers = calc.at(-1)?.value ?? fallbackFollowers
  const start = calc[0]?.value ?? followers
  const net = followers - start
  const engagement = posts.reduce((sum, p) => sum + p.likes + p.comments + p.shares, 0)
  const avg = posts.length ? engagement / posts.length : 0
  return {
    ...base,
    followers,
    net_followers: net,
    growth_rate: start > 0 ? round((net / start) * 100) : 0,
    posts: posts.length,
    posts_per_week: round((posts.length / Math.max(1, days)) * 7, 1),
    avg_engagement: round(avg, 1),
    engagement_rate: followers > 0 ? round((avg / followers) * 100, 3) : 0,
    followers_series: chart,
  }
}

export function competitorComparison(ctx: Ctx, brandId: number, network: Network | null, range: Range): CompetitorComparison {
  const brand = getBrand(ctx, brandId)
  const tz = brand.timezone
  // 직접 게시 계정(네이버 블로그)은 공개 지표가 없어 비교 대상에서 뺀다.
  const accounts = metricAccounts(ctx, brandId)
  const competitors = ctx.db.all<CompetitorRow>('SELECT * FROM competitors WHERE brand_id = ? ORDER BY id', brandId)
  const networks = COMPETITOR_NETWORK_IDS.filter((n) => accounts.some((a) => a.network === n) || competitors.some((c) => c.network === n))
  const asked = network && COMPETITOR_NETWORK_IDS.includes(network) ? network : null
  const chosen: Network = asked ?? competitors[0]?.network ?? accounts[0]?.network ?? 'bluesky'
  const days = daysBetween(range.from, range.to) + 1
  const [start, end] = rangeBounds(range, tz)

  // 공개 데이터로 비교할 수 있도록 저장 수는 빼고(좋아요 + 댓글 + 공유) 계산한다.
  const rows: ComparisonRow[] = []
  for (const account of accounts.filter((a) => a.network === chosen)) {
    // 기간 첫날 직전 기록을 앞에 붙여야 순증이 '기간 동안 늘어난 수'가 된다.
    const before = ctx.db.get<{ date: string; followers: number }>(
      'SELECT date, followers FROM account_daily WHERE account_id = ? AND date < ? ORDER BY date DESC LIMIT 1', account.id, range.from,
    )
    const series = dailyFollowers(ctx, account.id, range)
    rows.push(comparisonRow(
      { kind: 'mine', id: account.id, network: account.network, handle: account.handle, display_name: account.display_name, avatar_url: account.avatar_url },
      before ? [{ date: before.date, value: before.followers }, ...series] : series,
      series,
      account.followers,
      postsOf(ctx, account.id, start, end),
      days,
    ))
  }
  for (const competitor of competitors.filter((c) => c.network === chosen)) {
    const before = ctx.db.get<{ date: string; followers: number }>(
      'SELECT date, followers FROM competitor_daily WHERE competitor_id = ? AND date < ? ORDER BY date DESC LIMIT 1', competitor.id, range.from,
    )
    const series = ctx.db
      .all<{ date: string; followers: number }>(
        'SELECT date, followers FROM competitor_daily WHERE competitor_id = ? AND date >= ? AND date <= ? ORDER BY date',
        competitor.id, range.from, range.to,
      )
      .map((r) => ({ date: r.date, value: r.followers }))
    const posts = ctx.db.all<CompetitorPostRow>(
      'SELECT * FROM competitor_posts WHERE competitor_id = ? AND published_at >= ? AND published_at < ?',
      competitor.id, start, end,
    )
    rows.push(comparisonRow(
      { kind: 'competitor', id: competitor.id, network: competitor.network, handle: competitor.handle, display_name: competitor.display_name, avatar_url: competitor.avatar_url },
      before ? [{ date: before.date, value: before.followers }, ...series] : series,
      series,
      0,
      posts,
      days,
    ))
  }

  const ids = competitors.filter((c) => c.network === chosen).map((c) => c.id)
  const top: CompetitorPost[] = ids.length
    ? ctx.db
      .all<CompetitorPostRow & { handle: string }>(
        `SELECT p.*, c.handle FROM competitor_posts p JOIN competitors c ON c.id = p.competitor_id
         WHERE p.competitor_id IN (${ids.map(() => '?').join(',')}) AND p.published_at >= ? AND p.published_at < ?
         ORDER BY (p.likes + p.comments + p.shares) DESC LIMIT 10`,
        ...ids, start, end,
      )
      .map((p) => ({
        id: p.id, competitor_id: p.competitor_id, handle: p.handle, url: p.url, text: p.text, kind: p.kind,
        published_at: p.published_at, likes: p.likes, comments: p.comments, shares: p.shares, engagement: p.likes + p.comments + p.shares,
      }))
    : []

  return { network: chosen, networks, range, rows, competitors: competitors.map(toCompetitor), top_posts: top }
}

// ───────────── 스마트 링크 통계 ─────────────

export function linkStats(ctx: Ctx, pageId: number, range: Range): LinkStats {
  const fill = (rows: { date: string; value: number }[]): Point[] => {
    const map = new Map(rows.map((r) => [r.date, r.value]))
    return dateRange(range.from, range.to).map((date) => ({ date, value: map.get(date) ?? 0 }))
  }
  const views = fill(ctx.db.all(
    'SELECT date, count AS value FROM link_events WHERE page_id = ? AND item_id = 0 AND date >= ? AND date <= ?',
    pageId, range.from, range.to,
  ))
  const clicks = fill(ctx.db.all(
    'SELECT date, SUM(count) AS value FROM link_events WHERE page_id = ? AND item_id > 0 AND date >= ? AND date <= ? GROUP BY date',
    pageId, range.from, range.to,
  ))
  const items = ctx.db.all<{ id: number; label: string; clicks: number }>(
    `SELECT i.id, i.label, COALESCE(SUM(e.count), 0) AS clicks FROM link_items i
     LEFT JOIN link_events e ON e.page_id = i.page_id AND e.item_id = i.id AND e.date >= ? AND e.date <= ?
     WHERE i.page_id = ? GROUP BY i.id ORDER BY clicks DESC, i.position`,
    range.from, range.to, pageId,
  )
  const totalViews = views.reduce((sum, p) => sum + p.value, 0)
  const totalClicks = clicks.reduce((sum, p) => sum + p.value, 0)
  return {
    range,
    views,
    clicks,
    total_views: totalViews,
    total_clicks: totalClicks,
    ctr: totalViews ? round((totalClicks / totalViews) * 100) : 0,
    items,
  }
}

/** 기간 인수를 확인한다. 없으면 최근 30일(오늘 포함). */
export function resolveRange(from: unknown, to: unknown, timeZone: string, defaultDays = 30): Range {
  const today = dateOf(Date.now(), timeZone)
  const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  const end = isDate(to) ? to : today
  const start = isDate(from) ? from : addDays(end, -(defaultDays - 1))
  if (start > end) throw new AppError(400, '시작일이 종료일보다 늦습니다.')
  if (daysBetween(start, end) > 400) throw new AppError(400, '기간은 400일 이내로 골라 주세요.')
  return { from: start, to: end }
}
