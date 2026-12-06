import { useState } from 'react'
import type { FormEvent } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Info, Plus, Radio, RefreshCw, Trash2, Users } from 'lucide-react'
import type { Competitor, CompetitorComparison, CompetitorPost, CompetitorRow, ID } from '../../server/types.ts'
import { ChartCard, LineChart, RankBars } from '../charts.tsx'
import type { LineSeries, TableView } from '../charts.tsx'
import {
  COMPETITOR_NETWORK_IDS, NETWORKS, POST_KIND_LABELS, compact, dayLabel, num, pct, qs, relativeTime, seriesColor, signed, useAction,
  useApi, useBrand, useRange, zonedParts,
} from '../lib.ts'
import type { Network } from '../lib.ts'
import {
  Avatar, DemoBadge, Empty, ExternalLink, Field, Modal, NetworkIcon, PageHead, Pending, RangePicker, Spinner, confirmDialog,
} from '../ui.tsx'
import './Competitors.css'

export function CompetitorsPage() {
  const { brand } = useBrand()
  const { range } = useRange()
  // 고른 네트워크는 브랜드마다 따로 기억한다. 처음에는 서버가 정한 기본 네트워크를 쓴다.
  const [choice, setChoice] = useState<{ brandId: ID; network: Network | null }>({ brandId: brand.id, network: null })
  const network = choice.brandId === brand.id ? choice.network : null
  const [adding, setAdding] = useState(false)
  const comparison = useApi<CompetitorComparison>(
    `/brands/${brand.id}/competitors${qs({ network, from: range.from, to: range.to })}`,
  )
  const data = comparison.data
  const selectNetwork = (next: Network) => setChoice({ brandId: brand.id, network: next })

  return (
    <>
      <PageHead
        title="경쟁사"
        sub="같은 네트워크의 경쟁 계정과 팔로워 성장·게시 빈도·참여율을 나란히 비교합니다."
        actions={
          <button className="btn btn-primary" onClick={() => setAdding(true)}>
            <Plus size={16} /> 경쟁사 추가
          </button>
        }
      />
      <div className="toolbar">
        {data && data.networks.length > 0 && (
          <div className="row wrap" role="group" aria-label="비교할 네트워크">
            {data.networks.map((item) => (
              <button
                key={item}
                type="button"
                className={`chip${item === data.network ? ' on' : ''}`}
                aria-pressed={item === data.network}
                onClick={() => selectNetwork(item)}
              >
                <NetworkIcon network={item} size={20} />
                {NETWORKS[item].label}
              </button>
            ))}
          </div>
        )}
        <RangePicker />
      </div>
      {!data ? (
        <Pending error={comparison.error} retry={() => void comparison.refetch()} />
      ) : (
        // 네트워크나 기간을 바꿔 새로 불러오는 동안에는 이전 화면을 흐리게 유지한다.
        <div className={comparison.isPlaceholderData ? 'is-fetching' : undefined}>
          <Comparison data={data} onAdd={() => setAdding(true)} />
        </div>
      )}
      {adding && (
        <AddCompetitor
          defaultNetwork={data?.network ?? 'bluesky'}
          onClose={() => setAdding(false)}
          onAdded={(created) => selectNetwork(created.network)}
        />
      )}
    </>
  )
}

const rowKey = (row: CompetitorRow) => `${row.kind}:${row.id}`
const rowLabel = (row: CompetitorRow) => `@${row.handle}${row.kind === 'mine' ? ' (내 계정)' : ''}`
const byId = (a: CompetitorRow, b: CompetitorRow) => a.id - b.id

function SourceNotice({ network }: { network: Network }) {
  if (network === 'bluesky') {
    return (
      <div className="notice accent cmp-notice">
        <Radio size={16} />
        <div>Bluesky 경쟁사는 공개 API로 실제 팔로워·게시물 데이터를 가져옵니다. 갱신 버튼으로 바로 새로 고칠 수도 있습니다.</div>
      </div>
    )
  }
  return (
    <div className="notice cmp-notice">
      <Info size={16} />
      <div>
        {NETWORKS[network].label} 경쟁사는 공식 API를 연결하기 전까지 가상(데모) 데이터로 비교됩니다. 실제 데이터로 비교하려면
        Bluesky 경쟁사를 추가해 보세요.
      </div>
    </div>
  )
}

function Comparison({ data, onAdd }: { data: CompetitorComparison; onAdd: () => void }) {
  const mine = data.rows.filter((row) => row.kind === 'mine').sort(byId)
  const others = data.rows.filter((row) => row.kind === 'competitor').sort(byId)

  if (data.rows.length === 0) {
    return (
      <>
        <SourceNotice network={data.network} />
        <section className="card">
          <Empty
            icon={<Users size={22} />}
            title="비교할 계정이 없습니다"
            action={
              <button className="btn btn-primary" onClick={onAdd}>
                <Plus size={16} /> 경쟁사 추가
              </button>
            }
          >
            내 계정을 연결하거나 경쟁 계정을 추가하면 이곳에서 나란히 비교할 수 있습니다.
          </Empty>
        </section>
        {data.competitors.length > 0 && <CompetitorList competitors={data.competitors} />}
      </>
    )
  }

  // 색은 순위가 아니라 계정을 따라간다: 내 계정이 1번 칸, 경쟁사는 id 순으로 다음 칸.
  const ordered = [...mine, ...others]
  const colors = new Map(ordered.map((row, index) => [rowKey(row), seriesColor(index)]))

  return (
    <>
      <SourceNotice network={data.network} />
      <CompareTable rows={data.rows} colors={colors} hasCompetitors={others.length > 0} onAdd={onAdd} />
      <GrowthChart ordered={ordered} colors={colors} />
      <div className="grid cols-2">
        <ChartCard
          title="주당 게시물"
          sub="기간 동안 1주에 평균 몇 개를 올렸는지 보여 줍니다"
          table={{
            columns: ['계정', '주당 게시물', '게시물 수'],
            rows: [...ordered]
              .sort((a, b) => b.posts_per_week - a.posts_per_week)
              .map((row) => [rowLabel(row), row.posts_per_week.toFixed(1), num(row.posts)]),
            numeric: [1, 2],
          }}
        >
          <RankBars
            data={[...ordered]
              .sort((a, b) => b.posts_per_week - a.posts_per_week)
              .map((row) => ({ key: rowKey(row), label: rowLabel(row), value: row.posts_per_week, color: colors.get(rowKey(row)) }))}
            format={(value) => `${value.toFixed(1)}개`}
          />
        </ChartCard>
        <ChartCard
          title="참여율"
          sub="게시물당 참여를 팔로워 수로 나눈 값입니다"
          table={{
            columns: ['계정', '참여율', '게시물당 참여'],
            rows: [...ordered]
              .sort((a, b) => b.engagement_rate - a.engagement_rate)
              .map((row) => [rowLabel(row), pct(row.engagement_rate, 2), num(row.avg_engagement)]),
            numeric: [1, 2],
          }}
        >
          <RankBars
            data={[...ordered]
              .sort((a, b) => b.engagement_rate - a.engagement_rate)
              .map((row) => ({ key: rowKey(row), label: rowLabel(row), value: row.engagement_rate, color: colors.get(rowKey(row)) }))}
            format={(value) => pct(value, 2)}
          />
        </ChartCard>
      </div>
      <div className="grid cols-2">
        <CompetitorTopPosts posts={data.top_posts} competitors={data.competitors} />
        <CompetitorList competitors={data.competitors} />
      </div>
    </>
  )
}

type RowSort = 'followers' | 'net_followers' | 'growth_rate' | 'posts_per_week' | 'avg_engagement' | 'engagement_rate'

const ROW_COLUMNS: { key: RowSort; label: string; format: (row: CompetitorRow) => string }[] = [
  { key: 'followers', label: '팔로워', format: (row) => num(row.followers) },
  { key: 'net_followers', label: '순증', format: (row) => signed(row.net_followers) },
  { key: 'growth_rate', label: '증가율', format: (row) => signed(row.growth_rate, (value) => pct(value, 2)) },
  { key: 'posts_per_week', label: '주당 게시물', format: (row) => row.posts_per_week.toFixed(1) },
  { key: 'avg_engagement', label: '게시물당 참여', format: (row) => num(row.avg_engagement) },
  { key: 'engagement_rate', label: '참여율', format: (row) => pct(row.engagement_rate, 2) },
]

function CompareTable({ rows, colors, hasCompetitors, onAdd }: {
  rows: CompetitorRow[]
  colors: Map<string, string>
  hasCompetitors: boolean
  onAdd: () => void
}) {
  const [sort, setSort] = useState<{ key: RowSort; desc: boolean }>({ key: 'followers', desc: true })
  const sorted = [...rows].sort((a, b) => (sort.desc ? b[sort.key] - a[sort.key] : a[sort.key] - b[sort.key]))
  return (
    <section className="card flush cmp-table">
      <div className="cmp-table-head">
        <h3 className="card-title">한눈에 비교</h3>
        <p className="card-sub">열 이름을 누르면 정렬합니다. 내 계정은 강조해 표시합니다.</p>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>계정</th>
              {ROW_COLUMNS.map((column) => {
                const active = sort.key === column.key
                return (
                  <th
                    key={column.key}
                    className={`num sortable${active ? ' sorted' : ''}`}
                    aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : 'none'}
                  >
                    <button
                      type="button"
                      className="cmp-sort"
                      onClick={() => setSort(active ? { key: column.key, desc: !sort.desc } : { key: column.key, desc: true })}
                    >
                      {column.label}
                      {active && (sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr key={rowKey(row)} className={row.kind === 'mine' ? 'cmp-mine' : undefined}>
                <td>
                  <div className="cmp-who">
                    <span className="key-line" style={{ background: colors.get(rowKey(row)) }} aria-hidden="true" />
                    <Avatar src={row.avatar_url} name={row.display_name || row.handle} size={30} network={row.network} />
                    <div className="who">
                      <span className="row" style={{ gap: 6 }}>
                        <strong className="ellipsis">{row.display_name || row.handle}</strong>
                        {row.kind === 'mine' && <span className="badge badge-accent">내 계정</span>}
                      </span>
                      <span className="tiny muted">@{row.handle}</span>
                    </div>
                  </div>
                </td>
                {ROW_COLUMNS.map((column) => (
                  <td key={column.key} className="num">{column.format(row)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!hasCompetitors && (
        <div className="notice accent cmp-table-foot">
          <Info size={16} />
          <div className="grow">
            아직 이 네트워크에 추적 중인 경쟁사가 없습니다. 경쟁사를 추가하면 내 계정과 나란히 비교합니다.{' '}
            <button type="button" className="link-btn" onClick={onAdd}>경쟁사 추가</button>
          </div>
        </div>
      )}
    </section>
  )
}

/** 기간 첫날 팔로워를 100으로 놓은 지수. 규모가 다른 계정도 한 축에서 성장 속도를 비교할 수 있다. */
function GrowthChart({ ordered, colors }: { ordered: CompetitorRow[]; colors: Map<string, string> }) {
  // 계정마다 기록이 시작된 날이 다를 수 있으므로 날짜 축을 하나로 맞춘다.
  const dates = [...new Set(ordered.flatMap((row) => row.followers_series.map((point) => point.date)))].sort()
  const series: LineSeries[] = ordered.map((row) => {
    const byDate = new Map(row.followers_series.map((point) => [point.date, point.value]))
    const base = dates.map((date) => byDate.get(date)).find((value): value is number => value !== undefined && value > 0)
    return {
      id: rowKey(row),
      label: rowLabel(row),
      color: colors.get(rowKey(row)) ?? 'var(--series-other)',
      points: dates.map((date) => {
        const value = byDate.get(date)
        return { date, value: base && value !== undefined && value > 0 ? (value / base) * 100 : null }
      }),
    }
  })
  const table: TableView = {
    columns: ['날짜', ...series.map((item) => item.label)],
    rows: dates.map((date, index) => [
      dayLabel(date),
      ...series.map((item) => {
        const value = item.points[index].value
        return value === null ? '—' : value.toFixed(1)
      }),
    ]),
    numeric: series.map((_, index) => index + 1),
  }
  const hasValues = series.some((item) => item.points.some((point) => point.value !== null))
  const tooMany = ordered.length > 8

  return (
    <ChartCard
      title="팔로워 증가 지수"
      sub="기간 첫날 팔로워를 100으로 놓고 증가 속도를 비교합니다. 규모가 다른 계정도 한 축에서 볼 수 있습니다."
      table={table}
    >
      {tooMany ? (
        <div className="notice">
          <Info size={16} />
          <div>비교 대상이 8개를 넘으면 선끼리 구분하기 어려워 표로만 보여 드립니다. 오른쪽 위의 표 보기 버튼을 눌러 주세요.</div>
        </div>
      ) : dates.length < 2 || !hasValues ? (
        <div className="chart-empty" style={{ height: 260 }}>기간 중 팔로워 기록이 없습니다</div>
      ) : (
        <LineChart
          series={series}
          height={260}
          integer={false}
          format={(value) => value.toFixed(1)}
          axisFormat={(value) => value.toFixed(0)}
          ariaLabel="계정별 팔로워 증가 지수 선 차트"
        />
      )}
    </ChartCard>
  )
}

function CompetitorTopPosts({ posts, competitors }: { posts: CompetitorPost[]; competitors: Competitor[] }) {
  const { brand } = useBrand()
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title">경쟁사 인기 게시물</h3>
          <p className="card-sub">기간 중 참여가 많았던 경쟁사 게시물입니다</p>
        </div>
      </div>
      {posts.length === 0 ? (
        <Empty title="기간 중 경쟁사 게시물이 없습니다" />
      ) : (
        <div className="list">
          {posts.map((post) => {
            const owner = competitors.find((item) => item.id === post.competitor_id)
            // 데모 경쟁사의 게시물 주소는 실제로 없으므로 링크를 걸지 않는다.
            const live = owner?.mode === 'live'
            const text = post.text || '(본문 없음)'
            return (
              <div key={post.id} className="list-item cmp-post">
                <div className="grow">
                  <div className="row tiny muted" style={{ gap: 6 }}>
                    {owner && <NetworkIcon network={owner.network} size={16} />}
                    <span className="ellipsis">
                      @{post.handle} · {dayLabel(zonedParts(post.published_at, brand.timezone).date)} · {POST_KIND_LABELS[post.kind]}
                    </span>
                  </div>
                  <div className="clamp-2 small" style={{ marginTop: 2 }}>
                    {live && post.url ? (
                      <a href={post.url} target="_blank" rel="noopener noreferrer">{text}</a>
                    ) : (
                      text
                    )}
                  </div>
                  <div className="tiny muted" style={{ marginTop: 4 }}>
                    좋아요 {num(post.likes)} · 댓글 {num(post.comments)} · 공유 {num(post.shares)}
                  </div>
                </div>
                <div className="cmp-post-metric">
                  <strong>{compact(post.engagement)}</strong>
                  <span>참여</span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function CompetitorList({ competitors }: { competitors: Competitor[] }) {
  const action = useAction()
  const sorted = [...competitors].sort((a, b) => a.network.localeCompare(b.network) || a.id - b.id)
  const busyPath = action.isPending ? action.variables?.path : undefined

  const remove = async (competitor: Competitor) => {
    const ok = await confirmDialog({
      title: '경쟁사를 삭제할까요?',
      message: `@${competitor.handle}(${NETWORKS[competitor.network].label})의 수집 기록도 함께 지워집니다.`,
      confirmLabel: '삭제',
      danger: true,
    })
    if (ok) action.mutate({ method: 'DELETE', path: `/competitors/${competitor.id}`, done: '경쟁사를 삭제했습니다.' })
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title">추적 중인 경쟁사</h3>
          <p className="card-sub">경쟁사 {num(competitors.length)}개를 추적하고 있습니다</p>
        </div>
      </div>
      {sorted.length === 0 ? (
        <Empty title="추적 중인 경쟁사가 없습니다" />
      ) : (
        <div className="list">
          {sorted.map((competitor) => {
            const syncPath = `/competitors/${competitor.id}/sync`
            return (
              <div key={competitor.id} className="list-item">
                <Avatar
                  src={competitor.avatar_url}
                  name={competitor.display_name || competitor.handle}
                  network={competitor.network}
                  size={36}
                />
                <div className="grow">
                  <div className="row" style={{ gap: 6 }}>
                    <strong className="ellipsis">{competitor.display_name || competitor.handle}</strong>
                    {competitor.mode === 'demo' ? (
                      <DemoBadge />
                    ) : (
                      <span className="badge badge-good">
                        <Radio />
                        실제 데이터
                      </span>
                    )}
                  </div>
                  <div className="tiny muted">
                    @{competitor.handle} · {NETWORKS[competitor.network].label} ·{' '}
                    {competitor.last_synced_at ? `${relativeTime(competitor.last_synced_at)} 갱신` : '아직 갱신 전'}
                    {competitor.mode === 'live' && (
                      <>
                        {' · '}
                        <ExternalLink href={competitor.profile_url}>프로필</ExternalLink>
                      </>
                    )}
                  </div>
                  {competitor.status === 'error' && (
                    <div className="cmp-error tiny">
                      <AlertTriangle size={13} />
                      {competitor.status_message || '데이터를 가져오지 못했습니다.'}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-icon"
                  title="지금 갱신"
                  aria-label={`@${competitor.handle} 지금 갱신`}
                  disabled={action.isPending}
                  onClick={() => action.mutate({ method: 'POST', path: syncPath, done: `@${competitor.handle}의 데이터를 갱신했습니다.` })}
                >
                  {busyPath === syncPath ? <Spinner size={14} /> : <RefreshCw size={14} />}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-icon btn-ghost"
                  title="삭제"
                  aria-label={`@${competitor.handle} 삭제`}
                  disabled={action.isPending}
                  onClick={() => void remove(competitor)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function AddCompetitor({ defaultNetwork, onClose, onAdded }: {
  defaultNetwork: Network
  onClose: () => void
  onAdded: (competitor: Competitor) => void
}) {
  const { brand } = useBrand()
  const [network, setNetwork] = useState<Network>(defaultNetwork)
  const [handle, setHandle] = useState('')
  const action = useAction<Competitor>((created) => {
    onAdded(created)
    onClose()
  })
  const clean = handle.trim().replace(/^@+/, '')

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!clean || action.isPending) return
    action.mutate({
      method: 'POST',
      path: `/brands/${brand.id}/competitors`,
      body: { network, handle: clean },
      done: `경쟁사를 추가했습니다: @${clean}`,
    })
  }

  return (
    <Modal
      title="경쟁사 추가"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>취소</button>
          <button type="submit" form="cmp-add-form" className="btn btn-primary" disabled={!clean || action.isPending}>
            {action.isPending ? '추가하는 중…' : '추가'}
          </button>
        </>
      }
    >
      <form id="cmp-add-form" onSubmit={submit}>
        <Field label="네트워크" htmlFor="cmp-network" hint="네이버 블로그는 공개 지표를 가져올 공식 API가 없어 경쟁사 비교를 제공하지 않습니다.">
          <select
            id="cmp-network"
            className="select"
            value={network}
            onChange={(event) => setNetwork(event.target.value as Network)}
          >
            {COMPETITOR_NETWORK_IDS.map((item) => (
              <option key={item} value={item}>{NETWORKS[item].label}</option>
            ))}
          </select>
        </Field>
        <Field
          label="핸들"
          htmlFor="cmp-handle"
          hint={network === 'bluesky' ? '예: brand.bsky.social (앞의 @는 빼도 됩니다)' : '예: brandname (앞의 @는 빼도 됩니다)'}
        >
          <input
            id="cmp-handle"
            className="input"
            value={handle}
            autoComplete="off"
            placeholder={network === 'bluesky' ? 'brand.bsky.social' : 'brandname'}
            onChange={(event) => setHandle(event.target.value)}
          />
        </Field>
        {network === 'bluesky' ? (
          <div className="notice accent" style={{ marginTop: 14 }}>
            <Radio size={16} />
            <div>Bluesky 경쟁사는 공개 API로 실제 팔로워·게시물 데이터를 가져옵니다. 없는 핸들이면 추가하지 못합니다.</div>
          </div>
        ) : (
          <div className="notice warning" style={{ marginTop: 14 }}>
            <Info size={16} />
            <div>
              {NETWORKS[network].label}는 공식 API 연결 전이라 가상(데모) 데이터로 비교됩니다. 화면 구성과 비교 방법을 미리 볼 때 쓰세요.
            </div>
          </div>
        )}
      </form>
    </Modal>
  )
}
