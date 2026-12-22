import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, CheckCircle2, FileText, Lightbulb, Plus, Printer, Sparkles, Trash2 } from 'lucide-react'
import type { ID, Insight, ReportData, ReportInput, ReportSummary } from '../../server/types.ts'
import { BarChart, ChartCard, LineChart, StatTile } from '../charts.tsx'
import {
  NETWORKS, POST_KIND_LABELS, compact, dateTimeLabel, dayLabel, metricAccounts, num, pct, rangeLabel, relativeTime, signed, useAction, useApi, useBrand,
  useRange,
} from '../lib.ts'
import { AccountChip, AccountPicker, Empty, Field, Modal, NetworkIcon, PageHead, Pending, confirmDialog } from '../ui.tsx'
import './Reports.css'

// ───────────── 리포트 목록 ─────────────

export function ReportsPage() {
  const { brand } = useBrand()
  const { data: reports, error, refetch, isPlaceholderData } = useApi<ReportSummary[]>(`/brands/${brand.id}/reports`)
  const [creating, setCreating] = useState(false)
  const remove = useAction()

  const deleteReport = async (report: ReportSummary) => {
    const ok = await confirmDialog({
      title: `'${report.title}' 리포트를 삭제할까요?`,
      message: '리포트에 담긴 그 시점의 숫자도 함께 지워집니다. 지표 자체는 지워지지 않으므로 같은 기간으로 다시 만들 수 있습니다.',
      confirmLabel: '삭제',
      danger: true,
    })
    if (ok) remove.mutate({ method: 'DELETE', path: `/reports/${report.id}`, done: '리포트를 삭제했습니다.' })
  }

  return (
    <>
      <PageHead
        title="리포트"
        sub="기간을 정해 성과를 한 문서로 정리합니다. 인쇄하거나 PDF로 저장해 공유할 수 있습니다."
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)} disabled={metricAccounts(brand).length === 0}>
            <Plus size={16} /> 리포트 만들기
          </button>
        }
      />
      {!reports ? (
        <Pending error={error} retry={refetch} />
      ) : reports.length === 0 ? (
        <section className="card">
          <Empty
            icon={<FileText size={22} />}
            title="아직 만든 리포트가 없습니다"
            action={
              metricAccounts(brand).length > 0 ? (
                <button className="btn btn-primary" onClick={() => setCreating(true)}>
                  <Plus size={16} /> 첫 리포트 만들기
                </button>
              ) : (
                <Link className="btn" to="/connections">{brand.accounts.length > 0 ? '계정 연결 보기' : '계정부터 연결하기'}</Link>
              )
            }
          >
            {metricAccounts(brand).length === 0 && brand.accounts.length > 0
              ? '직접 게시 계정은 숫자를 모으지 않아 리포트를 만들 수 없습니다. 자동 게시로 연결한 계정이 있으면 만들 수 있습니다.'
              : '팔로워·참여·상위 게시물을 기간별로 묶어 문서로 남겨 보세요.'}
          </Empty>
        </section>
      ) : (
        <section className={`card flush${isPlaceholderData ? ' is-fetching' : ''}`}>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>제목</th>
                  <th>기간</th>
                  <th className="num">계정</th>
                  <th>AI 요약</th>
                  <th>만든 때</th>
                  <th>만든 사람</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {reports.map((report) => (
                  <tr key={report.id}>
                    <td>
                      <Link to={`/reports/${report.id}`} className="strong">{report.title}</Link>
                    </td>
                    <td className="rp-nowrap">{rangeLabel({ from: report.from, to: report.to })}</td>
                    <td className="num">{report.account_ids.length}개</td>
                    <td>
                      {report.has_ai ? (
                        <span className="badge badge-accent">
                          <Sparkles /> 있음
                        </span>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td className="rp-nowrap" title={dateTimeLabel(report.created_at, brand.timezone)}>{relativeTime(report.created_at)}</td>
                    <td>{report.created_by}</td>
                    <td className="num">
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        <Link className="btn btn-sm" to={`/reports/${report.id}`}>열기</Link>
                        <button
                          className="btn btn-ghost btn-icon btn-sm"
                          aria-label={`'${report.title}' 삭제`}
                          disabled={remove.isPending}
                          onClick={() => deleteReport(report)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {creating && <CreateReportModal onClose={() => setCreating(false)} />}
    </>
  )
}

function CreateReportModal({ onClose }: { onClose: () => void }) {
  const { brand, state } = useBrand()
  const { range } = useRange()
  const navigate = useNavigate()
  const [title, setTitle] = useState(`${Number(range.to.slice(5, 7))}월 성과 리포트`)
  const [from, setFrom] = useState(range.from)
  const [to, setTo] = useState(range.to)
  const [accountIds, setAccountIds] = useState<ID[]>(metricAccounts(brand).map((account) => account.id))
  const [ai, setAi] = useState(state.ai.available)
  const [error, setError] = useState('')
  const create = useAction<ReportSummary>((report) => {
    onClose()
    navigate(`/reports/${report.id}`)
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!title.trim()) return setError('리포트 제목을 적어 주세요.')
    if (!from || !to || from > to) return setError('기간을 다시 확인해 주세요. 시작일이 종료일보다 늦습니다.')
    if (accountIds.length === 0) return setError('리포트에 넣을 계정을 하나 이상 골라 주세요.')
    setError('')
    const body: ReportInput = { title: title.trim(), from, to, account_ids: accountIds, ai_summary: ai && state.ai.available }
    create.mutate({ method: 'POST', path: `/brands/${brand.id}/reports`, body, done: '리포트를 만들었습니다.' })
  }

  return (
    <Modal
      title="리포트 만들기"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" type="submit" form="rp-create" disabled={create.isPending}>
            {create.isPending ? (ai ? 'AI 요약까지 만드는 중…' : '만드는 중…') : '만들기'}
          </button>
        </>
      }
    >
      <form id="rp-create" onSubmit={submit}>
        <Field label="제목" htmlFor="rp-title">
          <input id="rp-title" className="input" value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <div className="field">
          <span className="label">기간</span>
          <div className="row wrap">
            <input type="date" className="input inline" aria-label="시작일" value={from} max={to} onChange={(event) => setFrom(event.target.value)} />
            <span className="muted">~</span>
            <input type="date" className="input inline" aria-label="종료일" value={to} min={from} onChange={(event) => setTo(event.target.value)} />
          </div>
          <span className="hint">같은 길이의 바로 앞 기간과 비교한 변화도 함께 담깁니다.</span>
        </div>
        <div className="field">
          <div className="row between">
            <span className="label">계정</span>
            <span className="row">
              <button type="button" className="link-btn small" onClick={() => setAccountIds(metricAccounts(brand).map((account) => account.id))}>
                모두 고르기
              </button>
              <button type="button" className="link-btn small" onClick={() => setAccountIds([])}>
                모두 빼기
              </button>
            </span>
          </div>
          <AccountPicker accounts={metricAccounts(brand)} selected={accountIds} onChange={setAccountIds} />
        </div>
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={ai && state.ai.available} disabled={!state.ai.available} onChange={(event) => setAi(event.target.checked)} />
            <span>
              <Sparkles size={14} style={{ verticalAlign: '-2px' }} /> AI 요약 넣기
            </span>
          </label>
          {state.ai.available ? (
            <span className="hint">AI({state.ai.model_label})가 숫자를 읽고 잘된 점·주의할 점·제안을 정리합니다. 몇 초 더 걸립니다.</span>
          ) : (
            <span className="hint">
              {state.ai.provider_label} API 키를 연결하면 쓸 수 있습니다. <Link to="/ai" onClick={onClose}>AI · MCP에서 연결하기</Link>
            </span>
          )}
        </div>
        {error && <p className="field-error" style={{ marginTop: 12 }} role="alert">{error}</p>}
      </form>
    </Modal>
  )
}

// ───────────── 리포트 보기(인쇄용 문서) ─────────────

const INSIGHT_STYLE: Record<Insight['kind'], { label: string; icon: ReactNode; className: string }> = {
  good: { label: '잘된 점', icon: <CheckCircle2 size={18} />, className: 'good' },
  warning: { label: '주의할 점', icon: <AlertTriangle size={18} />, className: 'warning' },
  idea: { label: '제안', icon: <Lightbulb size={18} />, className: 'idea' },
}

export function ReportViewPage() {
  const { id } = useParams()
  const { data, error, refetch } = useApi<ReportData>(id ? `/reports/${id}` : null)

  if (!data) {
    return (
      <>
        <div className="toolbar no-print">
          <Link to="/reports" className="btn btn-ghost btn-sm">
            <ArrowLeft size={16} /> 리포트 목록
          </Link>
        </div>
        <Pending error={error} retry={refetch} />
      </>
    )
  }

  const { report, brand, overview, accounts, top_posts: topPosts, ai_summary: aiSummary } = data
  const totals = overview.totals
  const tz = brand.timezone

  return (
    <article className="rp-doc">
      <div className="toolbar no-print">
        <Link to="/reports" className="btn btn-ghost btn-sm">
          <ArrowLeft size={16} /> 리포트 목록
        </Link>
        <span className="spacer" />
        <button className="btn btn-primary btn-sm" onClick={() => window.print()}>
          <Printer size={15} /> 인쇄 · PDF로 저장
        </button>
      </div>

      <header className="card rp-head">
        <div className="rp-band" style={{ background: brand.color }} />
        <div className="rp-brand">{brand.name}</div>
        <h1 className="rp-title">{report.title}</h1>
        <dl className="rp-meta">
          <div>
            <dt>기간</dt>
            <dd>{rangeLabel(overview.range)}</dd>
          </div>
          <div>
            <dt>비교 기간</dt>
            <dd>{rangeLabel(overview.previous)}</dd>
          </div>
          <div>
            <dt>계정</dt>
            <dd>{overview.accounts.length}개</dd>
          </div>
          <div>
            <dt>만든 때</dt>
            <dd>
              {dateTimeLabel(report.created_at, tz)} · {report.created_by}
            </dd>
          </div>
        </dl>
        <p className="tiny muted">이 리포트는 만든 순간의 숫자를 담고 있어 나중에 열어도 바뀌지 않습니다. 변화율은 바로 앞 같은 길이의 기간과 비교한 값입니다.</p>
      </header>

      <section className="card">
        <h2 className="rp-h2">한눈에 보기</h2>
        <div className="rp-stats">
          <StatTile
            label="팔로워"
            value={compact(totals.current.followers)}
            current={totals.current.followers}
            previous={totals.previous.followers}
            hint="이전 기간 대비"
          />
          <StatTile
            label="팔로워 순증"
            value={signed(totals.current.net_followers)}
            current={totals.current.net_followers}
            previous={totals.previous.net_followers}
            deltaMode="abs"
          />
          <StatTile
            label="노출"
            value={totals.current.impressions === null ? null : compact(totals.current.impressions)}
            current={totals.current.impressions}
            previous={totals.previous.impressions}
          />
          <StatTile label="참여" value={compact(totals.current.engagement)} current={totals.current.engagement} previous={totals.previous.engagement} />
          <StatTile
            label="참여율"
            value={pct(totals.current.engagement_rate)}
            current={totals.current.engagement_rate}
            previous={totals.previous.engagement_rate}
            deltaMode="pp"
          />
          <StatTile label="게시물" value={num(totals.current.posts)} current={totals.current.posts} previous={totals.previous.posts} deltaMode="abs" />
        </div>
      </section>

      {aiSummary && aiSummary.length > 0 && (
        <section className="card">
          <h2 className="rp-h2 row">
            <Sparkles size={18} /> AI 요약
          </h2>
          <div className="rp-insights">
            {aiSummary.map((insight, index) => {
              const style = INSIGHT_STYLE[insight.kind] ?? INSIGHT_STYLE.idea
              return (
                <div key={index} className={`rp-insight ${style.className}`}>
                  <span className="rp-insight-icon">{style.icon}</span>
                  <div>
                    <div className="rp-insight-kind">{style.label}</div>
                    <div className="strong">{insight.title}</div>
                    <p className="small muted">{insight.detail}</p>
                  </div>
                </div>
              )
            })}
          </div>
          <p className="tiny faint" style={{ marginTop: 8 }}>AI가 만든 요약입니다. 중요한 결정 전에는 숫자를 함께 확인해 주세요.</p>
        </section>
      )}

      <section className="card flush">
        <h2 className="rp-h2" style={{ padding: '20px 20px 0' }}>계정별 요약</h2>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>계정</th>
                <th className="num">팔로워</th>
                <th className="num">순증</th>
                <th className="num">노출</th>
                <th className="num">참여</th>
                <th className="num">참여율</th>
                <th className="num">게시물</th>
              </tr>
            </thead>
            <tbody>
              {overview.accounts.map(({ account, kpis }) => (
                <tr key={account.id}>
                  <td>
                    <AccountChip account={account} size={28} />
                  </td>
                  <td className="num">{num(kpis.current.followers)}</td>
                  <td className="num">{signed(kpis.current.net_followers)}</td>
                  <td className="num">{kpis.current.impressions === null ? '—' : num(kpis.current.impressions)}</td>
                  <td className="num">{num(kpis.current.engagement)}</td>
                  <td className="num">{pct(kpis.current.engagement_rate)}</td>
                  <td className="num">{num(kpis.current.posts)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <ChartCard
        title="날짜별 참여"
        sub="모든 계정의 좋아요·댓글·공유·저장 합계"
        table={{
          columns: ['날짜', '참여'],
          rows: overview.engagement.map((point) => [dayLabel(point.date), num(point.value)]),
          numeric: [1],
        }}
      >
        <BarChart
          ariaLabel="날짜별 브랜드 참여 합계"
          dateAxis
          data={overview.engagement.map((point) => ({ key: point.date, label: point.date, value: point.value }))}
        />
      </ChartCard>

      {accounts.length > 0 && (
        <div className="grid cols-2 rp-follower-grid">
          {accounts.map((analytics) => (
            <ChartCard
              key={analytics.account.id}
              title={
                <span className="row">
                  <NetworkIcon network={analytics.account.network} size={18} /> @{analytics.account.handle}
                </span>
              }
              sub={`팔로워 추이 · 순증 ${signed(analytics.kpis.current.net_followers)}`}
              table={{
                columns: ['날짜', '팔로워'],
                rows: analytics.series.followers.map((point) => [dayLabel(point.date), num(point.value)]),
                numeric: [1],
              }}
            >
              <LineChart
                ariaLabel={`@${analytics.account.handle} 팔로워 추이`}
                height={180}
                area
                series={[
                  {
                    id: String(analytics.account.id),
                    label: '팔로워',
                    color: 'var(--series-1)',
                    points: analytics.series.followers.map((point) => ({ date: point.date, value: point.value })),
                  },
                ]}
              />
            </ChartCard>
          ))}
        </div>
      )}

      <section className="card flush">
        <h2 className="rp-h2" style={{ padding: '20px 20px 0' }}>참여가 많았던 게시물</h2>
        {topPosts.length === 0 ? (
          <Empty title="기간 안에 올라간 게시물이 없습니다" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>게시일</th>
                  <th>계정</th>
                  <th>내용</th>
                  <th>유형</th>
                  <th className="num">참여</th>
                  <th className="num">참여율</th>
                  <th className="num">도달</th>
                </tr>
              </thead>
              <tbody>
                {topPosts.map((post) => (
                  <tr key={post.id}>
                    <td className="rp-nowrap">{dateTimeLabel(post.published_at, tz)}</td>
                    <td className="rp-nowrap">
                      <span className="row">
                        <NetworkIcon network={post.network} size={16} title={NETWORKS[post.network].label} />@{post.handle}
                      </span>
                    </td>
                    <td className="rp-post-text">
                      {/^https?:\/\//.test(post.url) ? (
                        <a href={post.url} target="_blank" rel="noopener noreferrer" className="clamp-2">
                          {post.text || '(내용 없음)'}
                        </a>
                      ) : (
                        <span className="clamp-2">{post.text || '(내용 없음)'}</span>
                      )}
                    </td>
                    <td className="rp-nowrap">{POST_KIND_LABELS[post.kind]}</td>
                    <td className="num">{num(post.engagement)}</td>
                    <td className="num">{pct(post.engagement_rate)}</td>
                    <td className="num">{post.reach === null ? '—' : num(post.reach)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="tiny faint rp-foot">올림 리포트 · {brand.name} · {rangeLabel(overview.range)}</p>
    </article>
  )
}
