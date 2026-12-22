import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AlertTriangle, ArrowDown, ChevronLeft, ChevronRight, CirclePause, Info, Plug, Search } from 'lucide-react'
import type {
  AccountAnalytics, AccountSummary, BestTimes, HashtagStat, KindStat, NetworkPost, Point, PostList, PostSort,
} from '../../server/types.ts'
import { BarChart, ChartCard, Heatmap, LineChart, RankBars, StatTile } from '../charts.tsx'
import type { LineSeries, TableView } from '../charts.tsx'
import {
  NETWORKS, POST_KIND_LABELS, WEEKDAYS_KO, compact, dateTimeLabel, dayLabel, hourLabel, num, pct, qs, relativeTime,
  metricAccounts, seriesColor, shortDay, signed, useApi, useBrand, useRange,
} from '../lib.ts'
import type { Network, PostKind } from '../lib.ts'
import { AccountChip, AccountSelect, Empty, ExternalLink, PageHead, Pending, RangePicker, Segmented } from '../ui.tsx'
import './Analytics.css'

export function AnalyticsPage() {
  const { brand } = useBrand()
  const { range } = useRange()
  const [params, setParams] = useSearchParams()
  const requested = Number(params.get('account'))
  // 직접 게시 계정은 지표가 없어 분석 대상에서 뺀다.
  const measured = metricAccounts(brand)
  const account = measured.find((item) => item.id === requested) ?? measured[0]
  const accountId = account?.id ?? null

  // 주소의 계정이 없거나 다른 브랜드의 계정이면 지금 보이는 계정으로 맞춘다(뒤로 가기 기록은 남기지 않는다).
  useEffect(() => {
    if (accountId !== null && requested !== accountId) setParams({ account: String(accountId) }, { replace: true })
  }, [accountId, requested, setParams])

  const analytics = useApi<AccountAnalytics>(
    accountId !== null ? `/accounts/${accountId}/analytics${qs({ from: range.from, to: range.to })}` : null,
  )

  if (!account) {
    const manualOnly = brand.accounts.length > 0
    return (
      <>
        <PageHead title="분석" sub="계정 하나의 성과를 날짜·형식·시간대별로 자세히 살펴봅니다." />
        <section className="card">
          <Empty
            icon={<Plug size={22} />}
            title="분석할 계정이 없습니다"
            action={<Link className="btn btn-primary" to="/connections">{manualOnly ? '계정 연결 보기' : '계정 연결하기'}</Link>}
          >
            {manualOnly
              ? '직접 게시 계정은 올림이 그 SNS에 접속하지 않아 숫자를 가져오지 못합니다. 자동 게시로 연결한 계정이 있으면 볼 수 있습니다.'
              : '계정을 연결하면 팔로워 추이, 게시물별 성과, 최적 게시 시간을 볼 수 있습니다.'}
          </Empty>
        </section>
      </>
    )
  }

  const data = analytics.data
  return (
    <>
      <PageHead title="분석" sub="계정 하나의 성과를 날짜·형식·시간대별로 자세히 살펴봅니다." />
      <div className="toolbar">
        <AccountSelect
          accounts={measured}
          value={account.id}
          onChange={(id) => {
            if (id !== null) setParams({ account: String(id) })
          }}
        />
        <RangePicker />
      </div>
      <AccountNotice account={account} />
      {!data ? (
        <Pending error={analytics.error} retry={() => void analytics.refetch()} />
      ) : (
        // 계정이나 기간을 바꿔 새로 불러오는 동안에는 이전 화면을 흐리게 유지한다.
        <div className={analytics.isPlaceholderData ? 'is-fetching' : undefined}>
          <Report data={data} account={account} />
        </div>
      )}
      <PostsTable account={account} />
    </>
  )
}

function AccountNotice({ account }: { account: AccountSummary }) {
  if (account.status === 'error') {
    return (
      <div className="notice warning an-notice">
        <AlertTriangle size={16} />
        <div>
          이 계정의 지표를 가져오지 못했습니다{account.status_message ? `: ${account.status_message}` : '.'}{' '}
          <Link to="/connections">계정 연결</Link>에서 다시 연결해 주세요.
        </div>
      </div>
    )
  }
  if (account.status === 'paused') {
    return (
      <div className="notice an-notice">
        <CirclePause size={16} />
        <div>이 계정은 동기화가 일시 중지되어 있어 새 지표가 들어오지 않습니다.</div>
      </div>
    )
  }
  return null
}

// ───────────── 표 보기용 도우미 ─────────────

/** 날짜별 값 여러 개를 하나의 표로 만든다. */
function pointTable(columns: { label: string; points: Point[]; format?: (value: number) => string }[]): TableView {
  const dates = [...new Set(columns.flatMap((column) => column.points.map((point) => point.date)))].sort()
  const lookups = columns.map((column) => new Map(column.points.map((point) => [point.date, point.value])))
  return {
    columns: ['날짜', ...columns.map((column) => column.label)],
    rows: dates.map((date) => [
      dayLabel(date),
      ...columns.map((column, index) => {
        const value = lookups[index].get(date)
        return value === undefined ? '—' : (column.format ?? num)(value)
      }),
    ]),
    numeric: columns.map((_, index) => index + 1),
  }
}

const toBars = (points: Point[]) => points.map((point) => ({ key: point.date, label: shortDay(point.date), value: point.value }))

function NoData({ text = '기간 중 데이터가 없습니다', height = 240 }: { text?: string; height?: number }) {
  return (
    <div className="chart-empty" style={{ height }}>
      {text}
    </div>
  )
}

// ───────────── 지표·차트 ─────────────

function Report({ data, account }: { data: AccountAnalytics; account: AccountSummary }) {
  const { current: c, previous: p } = data.kpis
  const { series } = data
  const info = NETWORKS[data.account.network]

  const reachLines: LineSeries[] = []
  const reachColumns: { label: string; points: Point[] }[] = []
  if (series.impressions) {
    reachLines.push({ id: 'impressions', label: '노출', color: seriesColor(0), points: series.impressions })
    reachColumns.push({ label: '노출', points: series.impressions })
  }
  if (series.reach) {
    reachLines.push({ id: 'reach', label: '도달', color: seriesColor(1), points: series.reach })
    reachColumns.push({ label: '도달', points: series.reach })
  }

  return (
    <>
      <section className="card">
        <div className="an-account-head">
          <AccountChip account={account} />
          <div className="row wrap tiny muted">
            <span>{account.last_synced_at ? `${relativeTime(account.last_synced_at)} 동기화` : '아직 동기화 전'}</span>
            {account.mode === 'live' && <ExternalLink href={account.profile_url}>프로필 열기</ExternalLink>}
          </div>
        </div>
        <div className="an-kpis">
          <StatTile label="팔로워" value={num(c.followers)} current={c.followers} previous={p.followers} hint="이전 기간 대비" />
          <StatTile
            label="순증 팔로워"
            value={signed(c.net_followers)}
            current={c.net_followers}
            previous={p.net_followers}
            deltaMode="abs"
          />
          <StatTile
            label="노출"
            value={c.impressions === null ? null : compact(c.impressions)}
            current={c.impressions}
            previous={p.impressions}
          />
          <StatTile label="도달" value={c.reach === null ? null : compact(c.reach)} current={c.reach} previous={p.reach} />
          <StatTile label="참여" value={compact(c.engagement)} current={c.engagement} previous={p.engagement} />
          <StatTile
            label="평균 참여율"
            value={pct(c.engagement_rate, 2)}
            current={c.engagement_rate}
            previous={p.engagement_rate}
            deltaMode="pp"
          />
          <StatTile label="게시물" value={`${num(c.posts)}개`} current={c.posts} previous={p.posts} deltaMode="abs" />
          <StatTile
            label="게시물당 평균 참여"
            value={num(c.avg_engagement)}
            current={c.avg_engagement}
            previous={p.avg_engagement}
          />
        </div>
      </section>

      <div className="grid cols-2">
        <ChartCard title="팔로워 추이" sub="날마다 집계한 팔로워 수입니다" table={pointTable([{ label: '팔로워', points: series.followers }])}>
          {series.followers.length > 1 ? (
            <LineChart
              series={[{ id: 'followers', label: '팔로워', color: seriesColor(0), points: series.followers }]}
              area
              ariaLabel="일별 팔로워 추이 선 차트"
            />
          ) : (
            <NoData />
          )}
        </ChartCard>
        <ChartCard
          title="일별 순증 팔로워"
          sub="새로 생긴 팔로워에서 떠난 팔로워를 뺀 값입니다"
          table={pointTable([{ label: '순증', points: series.net_followers, format: (value) => signed(value) }])}
        >
          {series.net_followers.length > 0 ? (
            <BarChart
              data={toBars(series.net_followers)}
              dateAxis
              format={(value) => signed(value)}
              ariaLabel="일별 순증 팔로워 막대 차트"
            />
          ) : (
            <NoData />
          )}
        </ChartCard>
      </div>

      <div className="grid cols-2">
        <ChartCard
          title="노출·도달"
          sub="노출은 게시물이 보인 횟수, 도달은 본 사람 수입니다"
          table={reachColumns.length > 0 ? pointTable(reachColumns) : undefined}
        >
          {reachLines.length === 0 ? (
            <NoData text={`이 네트워크(${info.label})는 노출·도달 지표를 제공하지 않습니다`} />
          ) : reachLines[0].points.length > 1 ? (
            <LineChart series={reachLines} ariaLabel="일별 노출과 도달 선 차트" />
          ) : (
            <NoData />
          )}
        </ChartCard>
        <ChartCard
          title="일별 참여"
          sub="좋아요·댓글·공유·저장을 모두 더한 값입니다"
          table={pointTable([
            { label: '참여', points: series.engagement },
            { label: '게시물', points: series.posts },
          ])}
        >
          {series.engagement.length > 0 ? (
            <BarChart data={toBars(series.engagement)} dateAxis ariaLabel="일별 참여 막대 차트" />
          ) : (
            <NoData />
          )}
        </ChartCard>
      </div>

      <div className="grid cols-3">
        <BestTimesCards best={data.best_times} network={data.account.network} />
      </div>

      <div className="grid cols-2">
        <KindChart stats={data.by_kind} />
        <HashtagsCard tags={data.hashtags} />
      </div>
    </>
  )
}

type KindMetric = 'avg_engagement' | 'avg_engagement_rate'

function KindChart({ stats }: { stats: KindStat[] }) {
  const [metric, setMetric] = useState<KindMetric>('avg_engagement')
  const format = metric === 'avg_engagement' ? (value: number) => num(value) : (value: number) => pct(value, 2)
  const sorted = [...stats].sort((a, b) => b[metric] - a[metric])
  return (
    <ChartCard
      title="게시물 유형별 성과"
      sub="어떤 형식에 반응이 좋은지 비교합니다"
      actions={
        <Segmented
          label="비교 기준"
          value={metric}
          onChange={setMetric}
          items={[
            { id: 'avg_engagement', label: '평균 참여' },
            { id: 'avg_engagement_rate', label: '평균 참여율' },
          ]}
        />
      }
      table={{
        columns: ['유형', '게시물', '평균 참여', '평균 참여율', '평균 도달'],
        rows: sorted.map((stat) => [
          POST_KIND_LABELS[stat.kind],
          num(stat.posts),
          num(stat.avg_engagement),
          pct(stat.avg_engagement_rate, 2),
          stat.avg_reach === null ? '제공 안 함' : num(stat.avg_reach),
        ]),
        numeric: [1, 2, 3, 4],
      }}
    >
      {sorted.length === 0 ? (
        <NoData text="기간 중 게시물이 없습니다" height={160} />
      ) : (
        <RankBars
          data={sorted.map((stat) => ({
            key: stat.kind,
            label: `${POST_KIND_LABELS[stat.kind]} · 게시물 ${num(stat.posts)}개`,
            value: stat[metric],
          }))}
          format={format}
        />
      )}
    </ChartCard>
  )
}

function BestTimesCards({ best, network }: { best: BestTimes; network: Network }) {
  const label = NETWORKS[network].label
  const method =
    best.method === 'history'
      ? `내 게시물 ${num(best.based_on_posts)}개의 참여율을 요일·시간대별로 비교했습니다.`
      : best.method === 'blended'
        ? `게시물이 ${num(best.based_on_posts)}개뿐이라 내 기록에 ${label} 이용자의 일반적인 활동 시간대를 섞어 계산했습니다. 게시물이 쌓일수록 내 기록 비중이 커집니다.`
        : `게시 기록이 거의 없어 ${label} 이용자의 일반적인 활동 시간대를 보여 드립니다. 게시물이 쌓이면 내 기록 기준으로 바뀝니다.`
  const hours = Array.from({ length: 24 }, (_, hour) => hour)

  return (
    <>
      <ChartCard
        className="span-2"
        title="최적 게시 시간"
        sub={`요일·시간대별 참여 점수입니다 (${best.timezone} 기준)`}
        table={{
          columns: ['요일', ...hours.map((hour) => `${hour}시`)],
          rows: best.grid.map((row, r) => [`${WEEKDAYS_KO[r]}요일`, ...row.map((value) => Math.round(value * 100))]),
          numeric: hours.map((hour) => hour + 1),
        }}
      >
        <Heatmap
          grid={best.grid}
          counts={best.counts}
          rowLabels={[...WEEKDAYS_KO]}
          ariaLabel="요일·시간대별 게시 성과 히트맵"
          format={(row, col, value, count) => ({
            title: `${WEEKDAYS_KO[row]}요일 ${hourLabel(col)}`,
            value: `점수 ${Math.round(value * 100)}`,
            note: count > 0 ? `게시물 ${num(count)}개 기준` : value > 0 ? '내 기록 없음 · 일반 경향' : '게시 기록 없음',
          })}
        />
        {best.method !== 'history' && (
          <div className="notice" style={{ marginTop: 12 }}>
            <Info size={16} />
            <div>{method}</div>
          </div>
        )}
      </ChartCard>
      <section className="card">
        <div className="card-head">
          <div>
            <h3 className="card-title">추천 게시 시간</h3>
            <p className="card-sub">{best.method === 'history' ? method : '아래 시간대부터 올려 보세요.'}</p>
          </div>
        </div>
        {best.top.length === 0 ? (
          <Empty title="추천할 시간대가 아직 없습니다" />
        ) : (
          <ol className="an-top">
            {best.top.map((slot, index) => (
              <li key={`${slot.weekday}-${slot.hour}`}>
                <span className="an-rank">{index + 1}</span>
                <div className="grow">
                  <div className="strong">
                    {WEEKDAYS_KO[slot.weekday]}요일 {hourLabel(slot.hour)}
                  </div>
                  <div className="tiny muted">{slot.posts > 0 ? `게시물 ${num(slot.posts)}개 기준` : '일반 경향 기준'}</div>
                </div>
                <span className="num strong">{Math.round(slot.score * 100)}</span>
              </li>
            ))}
          </ol>
        )}
        <p className="tiny faint" style={{ marginTop: 10 }}>점수는 가장 좋은 시간대를 100으로 놓은 상대 값입니다.</p>
      </section>
    </>
  )
}

function SortHeader({ label, active, onClick, numeric = true }: {
  label: string
  active: boolean
  onClick: () => void
  numeric?: boolean
}) {
  return (
    <th className={`${numeric ? 'num ' : ''}sortable${active ? ' sorted' : ''}`} aria-sort={active ? 'descending' : 'none'}>
      <button type="button" className="an-sort" onClick={onClick}>
        {label}
        {active && <ArrowDown size={12} />}
      </button>
    </th>
  )
}

type TagSort = 'posts' | 'avg_engagement' | 'avg_engagement_rate'

function HashtagsCard({ tags }: { tags: HashtagStat[] }) {
  const [sort, setSort] = useState<TagSort>('posts')
  const rows = [...tags].sort((a, b) => b[sort] - a[sort] || b.posts - a.posts).slice(0, 30)
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title">해시태그 성과</h3>
          <p className="card-sub">
            기간 중 쓴 해시태그별 평균 반응입니다{tags.length > 30 ? ' (30개까지 표시)' : ''}. 열 이름을 누르면 정렬합니다.
          </p>
        </div>
      </div>
      {rows.length === 0 ? (
        <Empty title="해시태그를 쓴 게시물이 없습니다" />
      ) : (
        <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>해시태그</th>
                <SortHeader label="게시물" active={sort === 'posts'} onClick={() => setSort('posts')} />
                <SortHeader label="평균 참여" active={sort === 'avg_engagement'} onClick={() => setSort('avg_engagement')} />
                <SortHeader
                  label="평균 참여율"
                  active={sort === 'avg_engagement_rate'}
                  onClick={() => setSort('avg_engagement_rate')}
                />
              </tr>
            </thead>
            <tbody>
              {rows.map((tag) => (
                <tr key={tag.tag}>
                  <td className="strong">#{tag.tag}</td>
                  <td className="num">{num(tag.posts)}</td>
                  <td className="num">{num(tag.avg_engagement)}</td>
                  <td className="num">{pct(tag.avg_engagement_rate, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

// ───────────── 게시물 표 ─────────────

const LIMIT = 20

interface PostColumn {
  key: string
  label: string
  sort?: PostSort
  value: (post: NetworkPost) => string
}

function Thumb({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return <img className="an-thumb" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
}

function PostsTable({ account }: { account: AccountSummary }) {
  const { brand } = useBrand()
  const { range } = useRange()
  const info = NETWORKS[account.network]
  const [sort, setSort] = useState<PostSort>('recent')
  const [kind, setKind] = useState<PostKind | ''>('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')

  // 검색어는 입력을 멈추고 잠시 뒤에 보낸다.
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 350)
    return () => clearTimeout(timer)
  }, [search])

  // 계정을 바꿨을 때 그 네트워크에 없는 기준·유형은 기본값으로 되돌린다.
  const sortValue: PostSort =
    (sort === 'reach' && !info.metrics.reach) || (sort === 'impressions' && !info.metrics.impressions) ? 'recent' : sort
  const kindValue: PostKind | '' = kind && info.kinds.includes(kind) ? kind : ''

  // 조건이 바뀌면 첫 페이지부터 본다.
  const signature = [account.id, range.from, range.to, sortValue, kindValue, q].join('|')
  const [page, setPage] = useState({ signature, offset: 0 })
  const offset = page.signature === signature ? page.offset : 0

  const list = useApi<PostList>(
    `/brands/${brand.id}/posts${qs({
      account: account.id, from: range.from, to: range.to, sort: sortValue, kind: kindValue, q, limit: LIMIT, offset,
    })}`,
  )

  const optional = (value: number | null) => (value === null ? '—' : num(value))
  const columns: PostColumn[] = [
    { key: 'likes', label: '좋아요', sort: 'likes', value: (post) => num(post.likes) },
    { key: 'comments', label: '댓글', sort: 'comments', value: (post) => num(post.comments) },
    {
      key: 'shares',
      label: ['x', 'bluesky', 'threads'].includes(account.network) ? '리포스트' : '공유',
      sort: 'shares',
      value: (post) => num(post.shares),
    },
  ]
  if (info.metrics.saves) columns.push({ key: 'saves', label: '저장', value: (post) => num(post.saves) })
  if (info.metrics.impressions) {
    columns.push({ key: 'impressions', label: '노출', sort: 'impressions', value: (post) => optional(post.impressions) })
  }
  if (info.metrics.reach) columns.push({ key: 'reach', label: '도달', sort: 'reach', value: (post) => optional(post.reach) })
  columns.push({ key: 'engagement', label: '참여', sort: 'engagement', value: (post) => num(post.engagement) })
  columns.push({ key: 'engagement_rate', label: '참여율', sort: 'engagement_rate', value: (post) => pct(post.engagement_rate, 2) })

  const data = list.data
  const total = data?.total ?? 0
  // 데모 계정의 게시물 주소는 실제로 없으므로 링크를 걸지 않는다.
  const live = account.mode === 'live'

  return (
    <section className="card flush an-posts">
      <div className="an-posts-head">
        <div>
          <h3 className="card-title">게시물별 성과</h3>
          <p className="card-sub">{data ? `기간 중 게시물 ${num(total)}개 · 열 이름을 누르면 정렬합니다` : '게시물을 불러오는 중입니다'}</p>
        </div>
        <div className="an-table-tools">
          <select
            className="select inline"
            aria-label="게시물 유형"
            value={kindValue}
            onChange={(event) => setKind(event.target.value as PostKind | '')}
          >
            <option value="">모든 유형</option>
            {info.kinds.map((item) => (
              <option key={item} value={item}>{POST_KIND_LABELS[item]}</option>
            ))}
          </select>
          <label className="an-search">
            <Search size={15} />
            <input
              className="input inline"
              type="search"
              placeholder="본문 검색"
              aria-label="게시물 본문 검색"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
      </div>
      {!data ? (
        <div style={{ padding: '0 20px 20px' }}>
          <Pending error={list.error} retry={() => void list.refetch()} />
        </div>
      ) : data.items.length === 0 ? (
        <Empty title={q || kindValue ? '조건에 맞는 게시물이 없습니다' : '기간 중 올라간 게시물이 없습니다'} />
      ) : (
        <div className={`table-wrap${list.isPlaceholderData ? ' is-fetching' : ''}`}>
          <table className="table">
            <thead>
              <tr>
                <th>게시물</th>
                <SortHeader label="게시일" numeric={false} active={sortValue === 'recent'} onClick={() => setSort('recent')} />
                {columns.map((column) => {
                  const key = column.sort
                  return key ? (
                    <SortHeader key={column.key} label={column.label} active={sortValue === key} onClick={() => setSort(key)} />
                  ) : (
                    <th key={column.key} className="num">{column.label}</th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {data.items.map((post) => {
                const text = post.text || '(본문 없음)'
                return (
                  <tr key={post.id}>
                    <td className="an-post-cell">
                      <div className="row top" style={{ gap: 10 }}>
                        {post.thumbnail && <Thumb src={post.thumbnail} />}
                        <div className="grow">
                          <div className="clamp-2">
                            {live && post.url ? (
                              <a href={post.url} target="_blank" rel="noopener noreferrer">{text}</a>
                            ) : (
                              text
                            )}
                          </div>
                          <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
                            <span className="badge">{POST_KIND_LABELS[post.kind]}</span>
                            {post.from_planner && <span className="badge badge-accent">올림에서 예약</span>}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="muted an-date">{dateTimeLabel(post.published_at, brand.timezone)}</td>
                    {columns.map((column) => (
                      <td key={column.key} className="num">{column.value(post)}</td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && total > 0 && (
        <div className="an-pager">
          <span className="tiny muted">
            {num(offset + 1)}–{num(Math.min(offset + LIMIT, total))} / 총 {num(total)}개
          </span>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            aria-label="이전 페이지"
            disabled={offset === 0}
            onClick={() => setPage({ signature, offset: Math.max(0, offset - LIMIT) })}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            aria-label="다음 페이지"
            disabled={offset + LIMIT >= total}
            onClick={() => setPage({ signature, offset: offset + LIMIT })}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      )}
    </section>
  )
}
