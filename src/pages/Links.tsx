import { useState } from 'react'
import type { CSSProperties, FormEvent } from 'react'
import { ArrowDown, ArrowUp, Eye, EyeOff, Link2, MousePointerClick, Plus, Save, Trash2 } from 'lucide-react'
import type { LinkPage, LinkPageInput, LinkStats } from '../../server/types.ts'
import { ChartCard, LineChart, RankBars, StatTile } from '../charts.tsx'
import { dayLabel, num, pct, qs, seriesColor, useAction, useApi, useBrand, useRange } from '../lib.ts'
import { CopyButton, Empty, Field, PageHead, Pending, RangePicker, Segmented } from '../ui.tsx'
import './Links.css'

// 스마트 링크(링크 인 바이오): 소셜 프로필의 링크 하나로 여러 곳을 안내하는 공개 페이지.

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/
const URL_PATTERN = /^https?:\/\/\S+$/i

type Theme = LinkPageInput['theme']

interface DraftItem {
  /** 화면에서만 쓰는 고유 키(새 항목은 아직 id가 없다) */
  key: string
  id?: number
  label: string
  url: string
  active: boolean
}

interface Draft {
  slug: string
  title: string
  bio: string
  avatar_url: string
  theme: Theme
  items: DraftItem[]
}

let keySeq = 0
const newKey = () => `new-${++keySeq}`

function toDraft(page: LinkPage): Draft {
  return {
    slug: page.slug,
    title: page.title,
    bio: page.bio,
    avatar_url: page.avatar_url,
    theme: page.theme,
    items: [...page.items]
      .sort((a, b) => a.position - b.position)
      .map((item) => ({ key: `item-${item.id}`, id: item.id, label: item.label, url: item.url, active: item.active })),
  }
}

function toInput(draft: Draft): LinkPageInput {
  return {
    slug: draft.slug.trim(),
    title: draft.title.trim(),
    bio: draft.bio.trim(),
    avatar_url: draft.avatar_url.trim(),
    theme: draft.theme,
    items: draft.items.map((item) => ({
      ...(item.id !== undefined && { id: item.id }),
      label: item.label.trim(),
      url: item.url.trim(),
      active: item.active,
    })),
  }
}

function problemsOf(draft: Draft): string[] {
  const problems: string[] = []
  if (!SLUG_PATTERN.test(draft.slug.trim())) problems.push('주소는 영문 소문자·숫자·하이픈(-)으로 2~40자여야 하고, 하이픈으로 시작하거나 끝날 수 없습니다.')
  if (!draft.title.trim()) problems.push('페이지 제목을 적어 주세요.')
  if (draft.avatar_url.trim() && !URL_PATTERN.test(draft.avatar_url.trim())) problems.push('프로필 사진 주소는 http:// 또는 https://로 시작해야 합니다.')
  draft.items.forEach((item, index) => {
    if (!item.label.trim()) problems.push(`${index + 1}번째 링크의 이름을 적어 주세요.`)
    if (!URL_PATTERN.test(item.url.trim())) problems.push(`${index + 1}번째 링크 주소는 http:// 또는 https://로 시작해야 합니다.`)
  })
  return problems
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
}

/** 배경색 위에서 읽히는 글자색(밝은 색이면 어두운 글자) */
function readableInk(hex: string): '#141414' | '#ffffff' {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!match) return '#ffffff'
  const value = parseInt(match[1], 16)
  const channel = (shift: number) => {
    const c = ((value >> shift) & 255) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0)
  return luminance > 0.45 ? '#141414' : '#ffffff'
}

export function LinksPage() {
  const { brand } = useBrand()
  const { data: page, error, refetch, isPlaceholderData } = useApi<LinkPage | null>(`/brands/${brand.id}/link-page`)

  if (page === undefined || isPlaceholderData) {
    return (
      <>
        <PageHead title="스마트 링크" />
        <Pending error={error} retry={refetch} />
      </>
    )
  }

  if (page === null) return <CreateLinkPage />

  return (
    <>
      <PageHead
        title="스마트 링크"
        sub="소셜 프로필에 링크 하나만 걸어 두면, 이 페이지에서 여러 곳으로 안내할 수 있습니다."
        actions={
          <>
            <span className="mono small lk-url">{page.public_url}</span>
            <CopyButton text={page.public_url} label="주소 복사" />
            <a className="btn btn-sm" href={page.public_url} target="_blank" rel="noopener noreferrer">
              새 창에서 열기
            </a>
          </>
        }
      />
      <Editor key={`${brand.id}-${page.id}`} page={page} />
      <StatsSection />
    </>
  )
}

function CreateLinkPage() {
  const { brand } = useBrand()
  const suggested = slugify(brand.name)
  const [slug, setSlug] = useState(suggested.length >= 2 ? suggested : `brand-${brand.id}`)
  const [title, setTitle] = useState(brand.name)
  const [error, setError] = useState('')
  const create = useAction<LinkPage>()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!SLUG_PATTERN.test(slug.trim())) return setError('주소는 영문 소문자·숫자·하이픈(-)으로 2~40자로 정해 주세요.')
    if (!title.trim()) return setError('페이지 제목을 적어 주세요.')
    setError('')
    const body: LinkPageInput = { slug: slug.trim(), title: title.trim(), bio: '', avatar_url: '', theme: 'brand', items: [] }
    create.mutate({ method: 'PUT', path: `/brands/${brand.id}/link-page`, body, done: '스마트 링크 페이지를 만들었습니다.' })
  }

  return (
    <>
      <PageHead title="스마트 링크" sub="소셜 프로필에 링크 하나만 걸어 두면, 이 페이지에서 여러 곳으로 안내할 수 있습니다." />
      <section className="card lk-create">
        <Empty icon={<Link2 size={22} />} title="아직 스마트 링크 페이지가 없습니다">
          인스타그램·틱톡 프로필의 링크 칸에 넣을 페이지를 만들어 보세요. 링크마다 클릭 수를 셀 수 있습니다.
        </Empty>
        <form onSubmit={submit} className="lk-create-form">
          <Field label="페이지 주소" htmlFor="lk-new-slug" hint={`공개 주소 끝에 붙습니다: …/l/${slug || '주소'}`}>
            <input
              id="lk-new-slug"
              className="input mono"
              value={slug}
              maxLength={40}
              onChange={(event) => setSlug(event.target.value.toLowerCase())}
            />
          </Field>
          <Field label="페이지 제목" htmlFor="lk-new-title">
            <input id="lk-new-title" className="input" value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          {error && <p className="field-error" role="alert">{error}</p>}
          <button className="btn btn-primary" style={{ marginTop: 16 }} disabled={create.isPending}>
            <Plus size={16} /> {create.isPending ? '만드는 중…' : '페이지 만들기'}
          </button>
        </form>
      </section>
    </>
  )
}

function Editor({ page }: { page: LinkPage }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(page))
  const [saved, setSaved] = useState<Draft>(() => toDraft(page))
  const [showProblems, setShowProblems] = useState(false)
  const save = useAction<LinkPage>((next) => {
    const fresh = toDraft(next)
    setDraft(fresh)
    setSaved(fresh)
    setShowProblems(false)
  })

  const dirty = JSON.stringify(toInput(draft)) !== JSON.stringify(toInput(saved))
  const problems = problemsOf(draft)
  const clicksOf = (id?: number) => (id === undefined ? null : (page.items.find((item) => item.id === id)?.clicks ?? 0))
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft({ ...draft, [key]: value })
  const setItem = (key: string, patch: Partial<DraftItem>) =>
    setDraft({ ...draft, items: draft.items.map((item) => (item.key === key ? { ...item, ...patch } : item)) })
  const move = (index: number, by: -1 | 1) => {
    const items = [...draft.items]
    const target = index + by
    if (target < 0 || target >= items.length) return
    ;[items[index], items[target]] = [items[target], items[index]]
    setDraft({ ...draft, items })
  }

  // 테마 선택(공용 Segmented)이 폼 제출 버튼처럼 동작하지 않도록 편집기는 <form>을 쓰지 않는다.
  const submit = () => {
    if (problems.length > 0) {
      setShowProblems(true)
      return
    }
    save.mutate({ method: 'PUT', path: `/brands/${page.brand_id}/link-page`, body: toInput(draft), done: '스마트 링크를 저장했습니다.' })
  }

  return (
    <div className="lk-layout">
      <div className="stack lg">
        <section className="card">
          <div className="card-head">
            <div>
              <h3 className="card-title">페이지 정보</h3>
              <p className="card-sub">방문자가 처음 보는 머리 부분입니다.</p>
            </div>
          </div>
          <div className="grid cols-2">
            <Field
              label="페이지 주소"
              htmlFor="lk-slug"
              hint={draft.slug.trim() !== saved.slug ? '저장하면 공개 주소가 바뀝니다. 프로필에 건 링크도 바꿔 주세요.' : '영문 소문자·숫자·하이픈(-)'}
            >
              <input id="lk-slug" className="input mono" value={draft.slug} maxLength={40} onChange={(event) => set('slug', event.target.value.toLowerCase())} />
            </Field>
            <Field label="제목" htmlFor="lk-title">
              <input id="lk-title" className="input" value={draft.title} maxLength={80} onChange={(event) => set('title', event.target.value)} />
            </Field>
          </div>
          <Field label="소개" htmlFor="lk-bio" hint="한두 줄이면 충분합니다.">
            <textarea id="lk-bio" className="textarea" style={{ minHeight: 72 }} value={draft.bio} maxLength={300} onChange={(event) => set('bio', event.target.value)} />
          </Field>
          <Field label="프로필 사진 주소 (선택)" htmlFor="lk-avatar" hint="비워 두면 제목의 첫 글자를 보여 줍니다.">
            <input
              id="lk-avatar"
              className="input"
              placeholder="https://…"
              value={draft.avatar_url}
              onChange={(event) => set('avatar_url', event.target.value)}
            />
          </Field>
          <div className="field" style={{ marginTop: 14 }}>
            <span className="label">테마</span>
            <Segmented<Theme>
              label="테마"
              items={[
                { id: 'brand', label: '브랜드 색' },
                { id: 'light', label: '밝게' },
                { id: 'dark', label: '어둡게' },
              ]}
              value={draft.theme}
              onChange={(theme) => set('theme', theme)}
            />
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h3 className="card-title">링크</h3>
              <p className="card-sub">위에 있을수록 먼저 보입니다. 꺼 둔 링크는 페이지에 보이지 않습니다.</p>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setDraft({ ...draft, items: [...draft.items, { key: newKey(), label: '', url: 'https://', active: true }] })}
            >
              <Plus size={14} /> 링크 추가
            </button>
          </div>
          {draft.items.length === 0 ? (
            <Empty title="링크가 없습니다">‘링크 추가’를 눌러 첫 링크를 넣어 보세요.</Empty>
          ) : (
            <div className="lk-items">
              {draft.items.map((item, index) => {
                const clicks = clicksOf(item.id)
                return (
                  <div key={item.key} className={`lk-item${item.active ? '' : ' off'}`}>
                    <div className="lk-move">
                      <button type="button" className="btn btn-ghost btn-icon btn-sm" disabled={index === 0} onClick={() => move(index, -1)} aria-label="위로">
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        disabled={index === draft.items.length - 1}
                        onClick={() => move(index, 1)}
                        aria-label="아래로"
                      >
                        <ArrowDown size={14} />
                      </button>
                    </div>
                    <input
                      className="input"
                      aria-label={`${index + 1}번째 링크 이름`}
                      placeholder="이름 (예: 온라인 주문)"
                      value={item.label}
                      maxLength={60}
                      onChange={(event) => setItem(item.key, { label: event.target.value })}
                    />
                    <input
                      className="input"
                      aria-label={`${index + 1}번째 링크 주소`}
                      placeholder="https://"
                      value={item.url}
                      onChange={(event) => setItem(item.key, { url: event.target.value })}
                    />
                    <div className="lk-item-tools">
                      <span className="tiny muted lk-clicks" title="지금까지 받은 클릭 수">
                        <MousePointerClick size={13} /> {clicks === null ? '새 링크' : num(clicks)}
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => setItem(item.key, { active: !item.active })}
                        aria-pressed={item.active}
                        title={item.active ? '페이지에 보이는 중 (눌러서 끄기)' : '꺼 둔 링크 (눌러서 켜기)'}
                      >
                        {item.active ? <Eye size={15} /> : <EyeOff size={15} />}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        onClick={() => setDraft({ ...draft, items: draft.items.filter((other) => other.key !== item.key) })}
                        aria-label={`${index + 1}번째 링크 삭제`}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {showProblems && problems.length > 0 && (
          <div className="error-box" role="alert">
            <ul className="lk-problems">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="row">
          <button type="button" className="btn btn-primary" disabled={!dirty || save.isPending} onClick={submit}>
            <Save size={16} /> {save.isPending ? '저장 중…' : '저장'}
          </button>
          {dirty && (
            <button type="button" className="btn btn-ghost" onClick={() => setDraft(saved)}>
              되돌리기
            </button>
          )}
          {dirty && <span className="tiny muted">저장하지 않은 변경이 있습니다. 미리보기는 저장 전 모습입니다.</span>}
        </div>
      </div>

      <Preview draft={draft} />
    </div>
  )
}

function Preview({ draft }: { draft: Draft }) {
  const { brand } = useBrand()
  const ink = readableInk(brand.color)
  const style: CSSProperties | undefined = draft.theme === 'brand' ? { background: brand.color, color: ink } : undefined
  const visible = draft.items.filter((item) => item.active && item.label.trim())
  const initial = draft.title.trim().slice(0, 1) || '?'

  return (
    <aside className="lk-preview" aria-label="휴대폰 미리보기">
      <div className="tiny muted" style={{ textAlign: 'center', marginBottom: 8 }}>미리보기</div>
      <div className="lk-phone">
        <div className={`lk-screen ${draft.theme}${draft.theme === 'brand' && ink === '#141414' ? ' light-ink' : ''}`} style={style}>
          {draft.avatar_url.trim() && URL_PATTERN.test(draft.avatar_url.trim()) ? (
            <img className="lk-avatar" src={draft.avatar_url.trim()} alt="" referrerPolicy="no-referrer" />
          ) : (
            <span className="lk-avatar lk-initial">{initial}</span>
          )}
          <strong className="lk-title">{draft.title || '제목'}</strong>
          {draft.bio && <p className="lk-bio">{draft.bio}</p>}
          <div className="lk-buttons">
            {visible.length === 0 ? (
              <p className="lk-bio" style={{ opacity: 0.7 }}>보이는 링크가 없습니다</p>
            ) : (
              visible.map((item) => (
                <span key={item.key} className="lk-btn">
                  {item.label}
                </span>
              ))
            )}
          </div>
          <span className="lk-made">올림으로 만든 페이지</span>
        </div>
      </div>
    </aside>
  )
}

function StatsSection() {
  const { brand } = useBrand()
  const { range } = useRange()
  const { data: stats, error, refetch, isPlaceholderData } = useApi<LinkStats>(
    `/brands/${brand.id}/link-page/stats${qs({ from: range.from, to: range.to })}`,
  )

  return (
    <section className="lk-stats">
      <h2 className="lk-section-title">방문 통계</h2>
      <div className="toolbar">
        <RangePicker />
      </div>
      {!stats ? (
        <Pending error={error} retry={refetch} />
      ) : (
        <div className={isPlaceholderData ? 'is-fetching' : undefined}>
          <div className="grid cols-3">
            <div className="card">
              <StatTile label="페이지 조회" value={num(stats.total_views)} hint="기간 합계" />
            </div>
            <div className="card">
              <StatTile label="링크 클릭" value={num(stats.total_clicks)} hint="기간 합계" />
            </div>
            <div className="card">
              <StatTile label="클릭률" value={pct(stats.ctr)} hint="클릭 ÷ 조회" />
            </div>
          </div>
          <div className="grid cols-3">
            <ChartCard
              className="span-2"
              title="날짜별 조회와 클릭"
              sub="같은 단위(횟수)라 한 축에 함께 보여 줍니다."
              table={{
                columns: ['날짜', '조회', '클릭'],
                rows: stats.views.map((point, index) => [dayLabel(point.date), num(point.value), num(stats.clicks[index]?.value ?? 0)]),
                numeric: [1, 2],
              }}
            >
              <LineChart
                ariaLabel="날짜별 페이지 조회와 링크 클릭"
                zero
                series={[
                  { id: 'views', label: '조회', color: seriesColor(0), points: stats.views.map((p) => ({ date: p.date, value: p.value })) },
                  { id: 'clicks', label: '클릭', color: seriesColor(1), points: stats.clicks.map((p) => ({ date: p.date, value: p.value })) },
                ]}
              />
            </ChartCard>
            <ChartCard
              title="링크별 클릭"
              sub="기간 동안 받은 클릭 수"
              table={{
                columns: ['링크', '클릭'],
                rows: [...stats.items].sort((a, b) => b.clicks - a.clicks).map((item) => [item.label, num(item.clicks)]),
                numeric: [1],
              }}
            >
              <RankBars
                data={[...stats.items]
                  .sort((a, b) => b.clicks - a.clicks)
                  .map((item) => ({ key: String(item.id), label: item.label, value: item.clicks }))}
              />
            </ChartCard>
          </div>
        </div>
      )}
      <p className="tiny muted" style={{ marginTop: 10 }}>
        공개 페이지는 로그인 없이 누구나 볼 수 있습니다. 소셜 프로필의 링크 칸에 위 공개 주소를 넣어 주세요.
      </p>
    </section>
  )
}
