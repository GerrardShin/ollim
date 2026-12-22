import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, CirclePause, Inbox, Info, Lightbulb, Plug, RefreshCw, Sparkles,
} from 'lucide-react'
import type {
  AccountOverview, AccountSummary, BrandOverview, Insight, InsightResult, NetworkPost, PlannedPost, Point,
} from '../../server/types.ts'
import { BarChart, ChartCard, Delta, SegmentBar, Sparkline, StatTile } from '../charts.tsx'
import {
  NETWORKS, accountColor, accountOf, compact, dayLabel, metricAccounts, num, pct, qs, rangeLabel, relativeTime, request, shortDay, signed,
  timeLabel, useApi, useBrand, useRange, zonedParts,
} from '../lib.ts'
import { toast } from '../toast.ts'
import { AccountChip, Empty, NetworkIcon, PageHead, Pending, RangePicker, Spinner, StatusBadge } from '../ui.tsx'
import './Dashboard.css'

export function DashboardPage() {
  const { brand } = useBrand()
  const { range } = useRange()
  const hasAccounts = brand.accounts.length > 0
  // 직접 게시 계정은 숫자를 모으지 않는다. 그런 계정뿐이면 0만 늘어놓지 않고 올릴 글만 보여 준다.
  const hasMetrics = metricAccounts(brand).length > 0
  const overview = useApi<BrandOverview>(
    hasAccounts ? `/brands/${brand.id}/overview${qs({ from: range.from, to: range.to })}` : null,
  )
  const data = overview.data

  return (
    <>
      <PageHead
        title="대시보드"
        sub={hasAccounts && !hasMetrics ? '곧 올라갈 글과 직접 올릴 글을 봅니다.' : `${brand.name}의 모든 계정 성과를 한눈에 봅니다.`}
        actions={
          <Link className="btn btn-primary" to="/planner">
            <CalendarClock size={16} /> 게시물 계획하기
          </Link>
        }
      />
      {!hasAccounts ? (
        <section className="card">
          <Empty
            icon={<Plug size={22} />}
            title="아직 연결된 계정이 없습니다"
            action={<Link className="btn btn-primary" to="/connections">계정 연결하기</Link>}
          >
            Instagram, X, Bluesky 같은 계정을 연결하면 팔로워·참여·게시물 성과가 이곳에 모입니다.
          </Empty>
        </section>
      ) : !hasMetrics ? (
        !data ? (
          <Pending error={overview.error} retry={() => void overview.refetch()} />
        ) : (
          <>
            <Upcoming posts={data.upcoming} />
            <div className="notice" style={{ marginTop: 16 }}>
              <Info size={16} />
              <span>
                팔로워와 반응 숫자는 자동 게시로 연결한 계정에서만 모읍니다. <Link to="/connections">계정 연결 보기</Link>
              </span>
            </div>
          </>
        )
      ) : (
        <>
          <div className="toolbar">
            <RangePicker />
            {data && <span className="tiny faint">이전 기간({rangeLabel(data.previous)})과 비교합니다</span>}
          </div>
          {!data ? (
            <Pending error={overview.error} retry={() => void overview.refetch()} />
          ) : (
            // 기간을 바꿔 새로 불러오는 동안에는 이전 화면을 흐리게 유지한다.
            <div className={overview.isPlaceholderData ? 'is-fetching' : undefined}>
              <Overview data={data} />
            </div>
          )}
        </>
      )}
    </>
  )
}

function Overview({ data }: { data: BrandOverview }) {
  const { brand } = useBrand()
  const { range } = useRange()
  // 계정 순서는 만든 순서로 고정한다(색도 이 순서를 따른다).
  const accounts = [...data.accounts].sort((a, b) => a.account.id - b.account.id)
  return (
    <>
      <KpiCard data={data} />
      <h2 className="dash-section-title">계정별 성과</h2>
      <div className="grid cols-auto">
        {accounts.map((item) => (
          <AccountCard key={item.account.id} item={item} />
        ))}
      </div>
      <div className="grid cols-3">
        <EngagementChart points={data.engagement} />
        <div className="dash-side">
          <EngagementShare accounts={accounts} />
          <InboxCard count={data.inbox_new} />
        </div>
      </div>
      <div className="grid cols-3">
        <Upcoming posts={data.upcoming} />
        <TopPosts posts={data.top_posts} />
        {/* 브랜드나 기간이 바뀌면 이전 인사이트를 지운다 */}
        <InsightsCard key={`${brand.id}:${range.from}:${range.to}`} />
      </div>
    </>
  )
}

/** 여러 계정의 일별 팔로워를 날짜별로 더한다(히어로 지표의 추세선용). */
function sumByDate(lists: Point[][]): number[] {
  const totals = new Map<string, number>()
  for (const list of lists) {
    for (const point of list) totals.set(point.date, (totals.get(point.date) ?? 0) + point.value)
  }
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value)
}

function KpiCard({ data }: { data: BrandOverview }) {
  const { current, previous } = data.totals
  return (
    <section className="card dash-kpis" aria-label="브랜드 핵심 지표">
      <div className="dash-hero">
        <StatTile
          hero
          label="총 팔로워"
          value={num(current.followers)}
          current={current.followers}
          previous={previous.followers}
          hint="이전 기간 대비"
          spark={sumByDate(data.accounts.map((item) => item.followers))}
        />
      </div>
      <StatTile
        label="순증 팔로워"
        value={signed(current.net_followers)}
        current={current.net_followers}
        previous={previous.net_followers}
        deltaMode="abs"
      />
      <StatTile
        label="노출"
        value={current.impressions === null ? null : compact(current.impressions)}
        current={current.impressions}
        previous={previous.impressions}
      />
      <StatTile label="참여" value={compact(current.engagement)} current={current.engagement} previous={previous.engagement} />
      <StatTile
        label="평균 참여율"
        value={pct(current.engagement_rate, 2)}
        current={current.engagement_rate}
        previous={previous.engagement_rate}
        deltaMode="pp"
      />
      <StatTile
        label="게시물"
        value={`${num(current.posts)}개`}
        current={current.posts}
        previous={previous.posts}
        deltaMode="abs"
      />
    </section>
  )
}

function AccountState({ account }: { account: AccountSummary }) {
  if (account.status === 'error') {
    return (
      <span className="badge badge-critical" title={account.status_message || '지표를 가져오지 못했습니다'}>
        <AlertTriangle />
        연결 오류
      </span>
    )
  }
  if (account.status === 'paused') {
    return (
      <span className="badge">
        <CirclePause />
        일시 중지
      </span>
    )
  }
  return null
}

function AccountCard({ item }: { item: AccountOverview }) {
  const { brand } = useBrand()
  const { account, kpis } = item
  return (
    <Link to={`/analytics?account=${account.id}`} className="card dash-account">
      <div className="row between top">
        <AccountChip account={account} />
        <AccountState account={account} />
      </div>
      <div className="dash-account-metrics">
        <div>
          <div className="dash-metric-label">팔로워</div>
          <div className="dash-metric-value">{num(kpis.current.followers)}</div>
          <div className="dash-metric-foot">
            기간 순증 <Delta current={kpis.current.followers} previous={kpis.current.followers_start} mode="abs" />
          </div>
        </div>
        <div>
          <div className="dash-metric-label">평균 참여율</div>
          <div className="dash-metric-value">{pct(kpis.current.engagement_rate, 2)}</div>
          <div className="dash-metric-foot">
            이전 대비 <Delta current={kpis.current.engagement_rate} previous={kpis.previous.engagement_rate} mode="pp" />
          </div>
        </div>
      </div>
      {item.followers.length > 1 && (
        <Sparkline points={item.followers.map((point) => point.value)} color={accountColor(brand, account.id)} />
      )}
      <div className="dash-account-foot">
        <span>게시물 {num(kpis.current.posts)}개</span>
        <span>참여 {compact(kpis.current.engagement)}</span>
      </div>
    </Link>
  )
}

function NoData({ text = '기간 중 데이터가 없습니다', height = 220 }: { text?: string; height?: number }) {
  return (
    <div className="chart-empty" style={{ height }}>
      {text}
    </div>
  )
}

function EngagementChart({ points }: { points: Point[] }) {
  const total = points.reduce((sum, point) => sum + point.value, 0)
  return (
    <ChartCard
      className="span-2"
      title="일별 참여"
      sub={`좋아요·댓글·공유·저장을 모두 더한 값입니다 · 기간 합계 ${num(total)}`}
      table={{ columns: ['날짜', '참여'], rows: points.map((point) => [dayLabel(point.date), num(point.value)]), numeric: [1] }}
    >
      {points.length > 0 ? (
        <BarChart
          data={points.map((point) => ({ key: point.date, label: shortDay(point.date), value: point.value }))}
          dateAxis
          ariaLabel="브랜드 전체 일별 참여 막대 차트"
        />
      ) : (
        <NoData />
      )}
    </ChartCard>
  )
}

function EngagementShare({ accounts }: { accounts: AccountOverview[] }) {
  const { brand } = useBrand()
  const parts = accounts
    .map(({ account, kpis }) => {
      const color = accountColor(brand, account.id)
      return {
        key: String(account.id),
        label: `${NETWORKS[account.network].label} @${account.handle}`,
        value: kpis.current.engagement,
        color,
        // 노랑 칸 안의 글자만 검정으로 쓴다(흰 글자는 대비가 부족하다).
        darkText: color === 'var(--series-4)',
      }
    })
    .sort((a, b) => b.value - a.value)
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  return (
    <ChartCard
      title="계정별 참여 비중"
      sub="기간 중 참여가 어느 계정에서 나왔는지 보여 줍니다"
      table={{
        columns: ['계정', '참여', '비중'],
        rows: parts.map((part) => [part.label, num(part.value), total > 0 ? pct((part.value / total) * 100) : '—']),
        numeric: [1, 2],
      }}
    >
      {total > 0 ? <SegmentBar parts={parts} /> : <NoData text="기간 중 참여가 없습니다" height={60} />}
    </ChartCard>
  )
}

function InboxCard({ count }: { count: number }) {
  return (
    <Link to="/inbox" className="card dash-inbox">
      <span className="dash-inbox-icon">
        <Inbox size={20} />
      </span>
      <span className="grow">
        <span className="strong" style={{ display: 'block' }}>새 인박스</span>
        <span className="tiny muted">{count > 0 ? '답장을 기다리는 댓글·멘션이 있습니다' : '새로 온 댓글·멘션이 없습니다'}</span>
      </span>
      <span className="dash-inbox-count">{num(count)}</span>
      <ArrowRight size={16} className="muted" />
    </Link>
  )
}

function CardHead({ title, sub, action }: { title: string; sub?: string; action?: ReactNode }) {
  return (
    <div className="card-head">
      <div>
        <h3 className="card-title">{title}</h3>
        {sub && <p className="card-sub">{sub}</p>}
      </div>
      {action}
    </div>
  )
}

function Upcoming({ posts }: { posts: PlannedPost[] }) {
  const { brand } = useBrand()
  return (
    <section className="card">
      <CardHead
        title="다가오는 예약"
        sub={posts.some((post) => post.status === 'manual') ? '곧 올라갈 글과 직접 올릴 글입니다' : '곧 올라갈 게시물입니다'}
        action={
          <Link to="/planner" className="btn btn-ghost btn-sm">
            플래너 <ArrowRight size={14} />
          </Link>
        }
      />
      {posts.length === 0 ? (
        <Empty title="예약된 게시물이 없습니다" action={<Link className="btn btn-sm" to="/planner">게시물 예약하기</Link>} />
      ) : (
        <div className="list">
          {posts.map((post) => (
            <Link key={post.id} to="/planner" state={{ open: post }} className="list-item dash-upcoming">
              <div className="dash-when">
                {post.scheduled_at ? (
                  <>
                    <strong>{timeLabel(post.scheduled_at, brand.timezone)}</strong>
                    <span>{dayLabel(zonedParts(post.scheduled_at, brand.timezone).date)}</span>
                    <span className="faint">{relativeTime(post.scheduled_at)}</span>
                  </>
                ) : (
                  <strong>시간 미정</strong>
                )}
              </div>
              <div className="grow">
                <div className="clamp-2 small">{post.text || '(본문 없음)'}</div>
                <div className="row wrap" style={{ marginTop: 6, gap: 4 }}>
                  {post.targets.map((target) => (
                    <NetworkIcon
                      key={target.id}
                      network={target.network}
                      size={18}
                      title={`${NETWORKS[target.network].label} @${target.handle}`}
                    />
                  ))}
                  <StatusBadge status={post.status} />
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

function TopPosts({ posts }: { posts: NetworkPost[] }) {
  const { brand } = useBrand()
  return (
    <section className="card">
      <CardHead
        title="반응 좋은 게시물"
        sub="기간 중 참여가 많았던 순서입니다"
        action={
          <Link to="/analytics" className="btn btn-ghost btn-sm">
            분석 <ArrowRight size={14} />
          </Link>
        }
      />
      {posts.length === 0 ? (
        <Empty title="기간 중 올라간 게시물이 없습니다" />
      ) : (
        <div className="list">
          {posts.map((post, index) => {
            // 데모 계정의 게시물 주소는 실제로 없으므로 링크를 걸지 않는다.
            const live = accountOf(brand, post.account_id)?.mode === 'live'
            const text = post.text || '(본문 없음)'
            return (
              <div key={post.id} className="list-item dash-post">
                <span className="dash-rank">{index + 1}</span>
                <div className="grow">
                  <div className="row tiny muted" style={{ gap: 6 }}>
                    <NetworkIcon network={post.network} size={16} />
                    <span className="ellipsis">
                      @{post.handle} · {dayLabel(zonedParts(post.published_at, brand.timezone).date)}
                    </span>
                  </div>
                  <div className="clamp-2 small" style={{ marginTop: 2 }}>
                    {live && post.url ? (
                      <a href={post.url} target="_blank" rel="noopener noreferrer">{text}</a>
                    ) : (
                      text
                    )}
                  </div>
                </div>
                <div className="dash-post-metric">
                  <strong>{compact(post.engagement)}</strong>
                  <span>참여율 {pct(post.engagement_rate, 1)}</span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

const INSIGHT_KIND: Record<Insight['kind'], { label: string; className: string; icon: ReactNode }> = {
  good: { label: '잘된 점', className: 'badge badge-good', icon: <CheckCircle2 /> },
  warning: { label: '살펴볼 점', className: 'badge badge-warning', icon: <AlertTriangle /> },
  idea: { label: '제안', className: 'badge badge-accent', icon: <Lightbulb /> },
}

function InsightsCard() {
  const { brand, state } = useBrand()
  const { range } = useRange()
  const [result, setResult] = useState<InsightResult | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async () => {
    setBusy(true)
    try {
      setResult(await request<InsightResult>('POST', '/ai/insights', { brand_id: brand.id, from: range.from, to: range.to }))
    } catch (error) {
      toast(error instanceof Error ? error.message : 'AI 인사이트를 만들지 못했습니다.', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <CardHead
        title="AI 인사이트"
        sub={`AI(${state.ai.model_label})가 이 기간의 숫자를 읽고 정리합니다`}
        action={
          result && !busy ? (
            <button className="btn btn-ghost btn-sm" onClick={() => void run()}>
              <RefreshCw size={14} /> 다시 만들기
            </button>
          ) : undefined
        }
      />
      {!state.ai.available ? (
        <div className="notice accent">
          <Sparkles size={16} />
          <div>
            {state.ai.provider_label} API 키를 등록하면 AI가 잘된 점·살펴볼 점·다음에 해 볼 일을 정리해 드립니다. <Link to="/ai">AI 설정으로 가기</Link>
          </div>
        </div>
      ) : busy ? (
        <div className="row muted small" style={{ padding: '24px 0', justifyContent: 'center' }}>
          <Spinner /> 성과를 읽고 있습니다…
        </div>
      ) : result ? (
        <div>
          {result.insights.length === 0 ? (
            <p className="muted small">정리할 만한 내용을 찾지 못했습니다.</p>
          ) : (
            result.insights.map((insight, index) => {
              const kind = INSIGHT_KIND[insight.kind] ?? INSIGHT_KIND.idea
              return (
                <div key={index} className="dash-insight">
                  <span className={kind.className}>
                    {kind.icon}
                    {kind.label}
                  </span>
                  <strong className="small">{insight.title}</strong>
                  <p className="small muted">{insight.detail}</p>
                </div>
              )
            })
          )}
          <p className="tiny faint" style={{ marginTop: 8 }}>{relativeTime(result.generated_at)} 만듦</p>
        </div>
      ) : (
        <div className="stack" style={{ alignItems: 'flex-start' }}>
          <p className="small muted">
            {rangeLabel(range)}의 성과를 바탕으로 잘된 점과 다음 제안을 만듭니다. 누를 때마다 {state.ai.provider_label} API를 한 번 호출합니다.
          </p>
          <button className="btn btn-primary btn-sm" onClick={() => void run()}>
            <Sparkles size={14} /> 인사이트 만들기
          </button>
        </div>
      )}
    </section>
  )
}
