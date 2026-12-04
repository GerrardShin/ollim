import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Building2, Check, Database, Info, KeyRound, Plus, Save, Sparkles, Trash2, UserRound } from 'lucide-react'
import { offsetLabel } from '../../server/time.ts'
import type { Brand, BrandInput } from '../../server/types.ts'
import { useAction, useBrand } from '../lib.ts'
import { Field, Modal, PageHead, Tabs, confirmDialog } from '../ui.tsx'
import './Settings.css'

// ───────────── 브랜드 입력 도구(첫 브랜드 화면에서도 쓴다) ─────────────

/** 브랜드를 구분하는 색. 메뉴와 리포트 머리에만 쓰고 차트 색으로는 쓰지 않는다. */
export const BRAND_COLORS = ['#5b4be0', '#257de0', '#0f9d76', '#2f9e44', '#f08c00', '#e8590c', '#e03131', '#d6336c', '#7048e8', '#495057']

export const TIME_ZONES: { id: string; label: string }[] = [
  { id: 'Asia/Seoul', label: '서울' },
  { id: 'Asia/Tokyo', label: '도쿄' },
  { id: 'Asia/Singapore', label: '싱가포르' },
  { id: 'America/New_York', label: '뉴욕' },
  { id: 'America/Los_Angeles', label: '로스앤젤레스' },
  { id: 'Europe/London', label: '런던' },
  { id: 'Europe/Berlin', label: '베를린' },
  { id: 'UTC', label: '협정 세계시' },
]

export function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const current = value.toLowerCase()
  return (
    <div className="st-colors" role="radiogroup" aria-label="브랜드 색">
      {BRAND_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={current === color}
          aria-label={`색 ${color}`}
          className="st-swatch"
          style={{ background: color }}
          onClick={() => onChange(color)}
        >
          {current === color && <Check size={14} />}
        </button>
      ))}
      <label className="st-custom" title="색 직접 고르기">
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#5b4be0'} onChange={(event) => onChange(event.target.value)} aria-label="색 직접 고르기" />
      </label>
    </div>
  )
}

export function TimeZoneSelect({ id, value, onChange }: { id?: string; value: string; onChange: (timeZone: string) => void }) {
  const known = TIME_ZONES.some((zone) => zone.id === value)
  return (
    <select id={id} className="select" value={value} onChange={(event) => onChange(event.target.value)}>
      {!known && <option value={value}>{value}</option>}
      {TIME_ZONES.map((zone) => (
        <option key={zone.id} value={zone.id}>
          {zone.label} ({offsetLabel(zone.id)})
        </option>
      ))}
    </select>
  )
}

function brandInputOf(brand: Brand): BrandInput {
  return { name: brand.name, color: brand.color, timezone: brand.timezone, description: brand.description, voice: brand.voice }
}

function BrandFields({ value, onChange, idPrefix }: { value: BrandInput; onChange: (next: BrandInput) => void; idPrefix: string }) {
  const set = <K extends keyof BrandInput>(key: K, next: BrandInput[K]) => onChange({ ...value, [key]: next })
  return (
    <>
      <Field label="브랜드 이름" htmlFor={`${idPrefix}-name`}>
        <input
          id={`${idPrefix}-name`}
          className="input"
          value={value.name}
          maxLength={60}
          placeholder="예: 카페 모카모카"
          onChange={(event) => set('name', event.target.value)}
        />
      </Field>
      <Field label="브랜드 색" hint="메뉴의 브랜드 표시와 리포트 머리에 쓰입니다.">
        <ColorPicker value={value.color} onChange={(color) => set('color', color)} />
      </Field>
      <Field label="시간대" htmlFor={`${idPrefix}-tz`} hint="예약 시각, 날짜별 집계, 최적 게시 시간이 이 시간대를 기준으로 계산됩니다.">
        <TimeZoneSelect id={`${idPrefix}-tz`} value={value.timezone} onChange={(timeZone) => set('timezone', timeZone)} />
      </Field>
      <Field label="설명" htmlFor={`${idPrefix}-desc`} hint="무엇을 하는 브랜드인지 적어 두면 AI가 글을 쓸 때 참고합니다.">
        <textarea
          id={`${idPrefix}-desc`}
          className="textarea st-short"
          value={value.description}
          maxLength={500}
          placeholder="예: 성수동의 스페셜티 커피 전문점. 시즌 디저트와 원두 구독을 운영합니다."
          onChange={(event) => set('description', event.target.value)}
        />
      </Field>
      <Field label="브랜드 보이스" htmlFor={`${idPrefix}-voice`} hint="AI가 문구·답장을 쓸 때 지키는 말투와 금칙어입니다.">
        <textarea
          id={`${idPrefix}-voice`}
          className="textarea st-short"
          value={value.voice}
          maxLength={1500}
          placeholder={"예: 친근한 존댓말을 씁니다. 이모지는 한두 개만 씁니다.\n'최저가', '무조건' 같은 과장 표현은 쓰지 않습니다."}
          onChange={(event) => set('voice', event.target.value)}
        />
      </Field>
    </>
  )
}

// ───────────── 설정 화면 ─────────────

type Tab = 'brand' | 'account' | 'about'

export function SettingsPage() {
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<Tab>('brand')
  const [creating, setCreating] = useState(params.get('new') === 'brand')

  // 메뉴의 '새 브랜드'는 ?new=brand로 이 화면을 연다.
  useEffect(() => {
    if (params.get('new') === 'brand') {
      setTab('brand')
      setCreating(true)
    }
  }, [params])

  const closeCreate = () => {
    setCreating(false)
    if (params.has('new')) setParams({}, { replace: true })
  }

  return (
    <>
      <PageHead title="설정" sub="브랜드 정보, 내 계정, 올림 정보를 관리합니다." />
      <Tabs<Tab>
        items={[
          { id: 'brand', label: '브랜드' },
          { id: 'account', label: '내 계정' },
          { id: 'about', label: '정보' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'brand' && <BrandTab onCreate={() => setCreating(true)} />}
      {tab === 'account' && <AccountTab />}
      {tab === 'about' && <AboutTab />}
      {creating && <CreateBrandModal onClose={closeCreate} />}
    </>
  )
}

function BrandTab({ onCreate }: { onCreate: () => void }) {
  const { brand, brands, setBrandId } = useBrand()
  const remove = useAction(() => {
    const other = brands.find((item) => item.id !== brand.id)
    if (other) setBrandId(other.id)
  })

  const deleteBrand = async () => {
    const ok = await confirmDialog({
      title: `'${brand.name}' 브랜드를 삭제할까요?`,
      message: '이 브랜드의 모든 계정·게시물·지표·경쟁사·리포트가 함께 지워지며 되돌릴 수 없습니다. 실제 소셜 계정에 올라간 글은 지워지지 않습니다.',
      confirmLabel: '브랜드 삭제',
      danger: true,
    })
    if (ok) remove.mutate({ method: 'DELETE', path: `/brands/${brand.id}`, done: '브랜드를 삭제했습니다.' })
  }

  return (
    <div className="st-layout">
      <BrandEditor key={brand.id} brand={brand} />
      <div className="stack lg">
        <section className="card">
          <div className="card-head">
            <div>
              <h3 className="card-title">브랜드 목록</h3>
              <p className="card-sub">브랜드마다 계정·게시물·지표가 따로 관리됩니다.</p>
            </div>
          </div>
          <div className="list">
            {brands.map((item) => (
              <div className="list-item" key={item.id}>
                <span className="brand-dot" style={{ background: item.color }} />
                <div className="grow">
                  <div className="strong ellipsis">{item.name}</div>
                  <div className="tiny muted">계정 {item.accounts.length}개</div>
                </div>
                {item.id === brand.id ? (
                  <span className="badge badge-accent">
                    <Check /> 보는 중
                  </span>
                ) : (
                  <button className="btn btn-sm" onClick={() => setBrandId(item.id)}>
                    전환
                  </button>
                )}
              </div>
            ))}
          </div>
          <button className="btn btn-block" style={{ marginTop: 12 }} onClick={onCreate}>
            <Plus size={16} /> 새 브랜드
          </button>
        </section>
        {brands.length > 1 && (
          <section className="card st-danger">
            <h3 className="card-title">브랜드 삭제</h3>
            <p className="card-sub" style={{ margin: '4px 0 12px' }}>
              '{brand.name}'와 그 안의 모든 데이터를 지웁니다. 되돌릴 수 없습니다.
            </p>
            <button className="btn btn-danger" onClick={deleteBrand} disabled={remove.isPending}>
              <Trash2 size={16} /> 이 브랜드 삭제
            </button>
          </section>
        )}
      </div>
    </div>
  )
}

function BrandEditor({ brand }: { brand: Brand }) {
  const [form, setForm] = useState<BrandInput>(() => brandInputOf(brand))
  const [error, setError] = useState('')
  const save = useAction<Brand>()
  const dirty = JSON.stringify(form) !== JSON.stringify(brandInputOf(brand))

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!form.name.trim()) return setError('브랜드 이름을 적어 주세요.')
    setError('')
    save.mutate({ method: 'PATCH', path: `/brands/${brand.id}`, body: { ...form, name: form.name.trim() }, done: '브랜드 정보를 저장했습니다.' })
  }

  return (
    <form className="card" onSubmit={submit}>
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <Building2 size={17} /> 브랜드 정보
          </h3>
          <p className="card-sub">지금 보고 있는 '{brand.name}' 브랜드의 정보입니다.</p>
        </div>
      </div>
      <BrandFields value={form} onChange={setForm} idPrefix="st-brand" />
      {error && <p className="field-error" style={{ marginTop: 12 }} role="alert">{error}</p>}
      <div className="row" style={{ marginTop: 18 }}>
        <button className="btn btn-primary" disabled={!dirty || save.isPending}>
          <Save size={16} /> {save.isPending ? '저장 중…' : '저장'}
        </button>
        {dirty && (
          <button type="button" className="btn btn-ghost" onClick={() => setForm(brandInputOf(brand))}>
            되돌리기
          </button>
        )}
        {dirty && <span className="tiny muted">저장하지 않은 변경이 있습니다.</span>}
      </div>
    </form>
  )
}

function CreateBrandModal({ onClose }: { onClose: () => void }) {
  const { brand, setBrandId } = useBrand()
  const [form, setForm] = useState<BrandInput>({ name: '', color: BRAND_COLORS[1], timezone: brand.timezone, description: '', voice: '' })
  const [error, setError] = useState('')
  const create = useAction<Brand>((created) => {
    setBrandId(created.id)
    onClose()
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!form.name.trim()) return setError('브랜드 이름을 적어 주세요.')
    setError('')
    create.mutate({ method: 'POST', path: '/brands', body: { ...form, name: form.name.trim() }, done: '새 브랜드를 만들었습니다.' })
  }

  return (
    <Modal
      title="새 브랜드"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" type="submit" form="st-create-brand" disabled={create.isPending}>
            <Plus size={16} /> {create.isPending ? '만드는 중…' : '브랜드 만들기'}
          </button>
        </>
      }
    >
      <form id="st-create-brand" onSubmit={submit}>
        <p className="small muted" style={{ marginBottom: 14 }}>
          고객사나 사업별로 브랜드를 나누면 계정·게시물·지표를 따로 관리할 수 있습니다.
        </p>
        <BrandFields value={form} onChange={setForm} idPrefix="st-new" />
        {error && <p className="field-error" style={{ marginTop: 12 }} role="alert">{error}</p>}
      </form>
    </Modal>
  )
}

function AccountTab() {
  const { state } = useBrand()
  const [form, setForm] = useState({ current: '', next: '', confirm: '' })
  const [error, setError] = useState('')
  const change = useAction(() => setForm({ current: '', next: '', confirm: '' }))

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (form.next.length < 8) return setError('새 비밀번호는 8자 이상으로 정해 주세요.')
    if (form.next !== form.confirm) return setError('새 비밀번호 확인이 일치하지 않습니다.')
    if (form.next === form.current) return setError('지금 쓰는 비밀번호와 다른 비밀번호로 정해 주세요.')
    setError('')
    change.mutate({ method: 'POST', path: '/me/password', body: { current: form.current, next: form.next }, done: '비밀번호를 바꿨습니다.' })
  }

  return (
    <div className="st-layout">
      <form className="card" onSubmit={submit}>
        <div className="card-head">
          <div>
            <h3 className="card-title row">
              <KeyRound size={17} /> 비밀번호 바꾸기
            </h3>
            <p className="card-sub">바꾼 뒤에도 지금 로그인은 그대로 유지됩니다.</p>
          </div>
        </div>
        <Field label="지금 비밀번호" htmlFor="st-pw-current">
          <input
            id="st-pw-current"
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={form.current}
            onChange={(event) => setForm({ ...form, current: event.target.value })}
          />
        </Field>
        <Field label="새 비밀번호" htmlFor="st-pw-next" hint="8자 이상으로 정해 주세요.">
          <input
            id="st-pw-next"
            className="input"
            type="password"
            autoComplete="new-password"
            required
            value={form.next}
            onChange={(event) => setForm({ ...form, next: event.target.value })}
          />
        </Field>
        <Field label="새 비밀번호 확인" htmlFor="st-pw-confirm">
          <input
            id="st-pw-confirm"
            className="input"
            type="password"
            autoComplete="new-password"
            required
            value={form.confirm}
            onChange={(event) => setForm({ ...form, confirm: event.target.value })}
          />
        </Field>
        {error && <p className="field-error" style={{ marginTop: 12 }} role="alert">{error}</p>}
        <button className="btn btn-primary" style={{ marginTop: 18 }} disabled={change.isPending}>
          {change.isPending ? '바꾸는 중…' : '비밀번호 바꾸기'}
        </button>
      </form>
      <section className="card">
        <div className="card-head">
          <div>
            <h3 className="card-title row">
              <UserRound size={17} /> 내 정보
            </h3>
          </div>
        </div>
        <dl className="st-facts">
          <dt>이름</dt>
          <dd>{state.user?.name}</dd>
          <dt>이메일</dt>
          <dd>{state.user?.email}</dd>
        </dl>
      </section>
    </div>
  )
}

function AboutTab() {
  const { state } = useBrand()
  return (
    <div className="st-layout">
      <section className="card">
        <div className="card-head">
          <div>
            <h3 className="card-title row">
              <Info size={17} /> 올림 정보
            </h3>
          </div>
        </div>
        <dl className="st-facts">
          <dt>버전</dt>
          <dd>{state.version}</dd>
          <dt>실행 모드</dt>
          <dd>
            {state.demo ? (
              <span className="badge badge-demo" style={{ height: 22, fontSize: 12 }}>체험 모드</span>
            ) : (
              <span className="badge badge-good">
                <Check /> 일반 모드
              </span>
            )}
            <span className="small muted" style={{ marginLeft: 8 }}>
              {state.demo ? '가상 데이터로 둘러보는 중입니다.' : '실제 데이터를 저장하고 있습니다.'}
            </span>
          </dd>
          <dt>Claude AI</dt>
          <dd>
            {state.ai.available ? (
              <span className="badge badge-good">
                <Sparkles /> 연결됨
              </span>
            ) : (
              <span className="badge badge-warning">
                <Sparkles /> 연결 안 됨
              </span>
            )}
            <Link to="/ai" className="small" style={{ marginLeft: 8 }}>AI · MCP 설정</Link>
          </dd>
        </dl>
      </section>
      <section className="card">
        <div className="card-head">
          <div>
            <h3 className="card-title row">
              <Database size={17} /> 데이터 저장 위치
            </h3>
          </div>
        </div>
        <p className="small" style={{ lineHeight: 1.7 }}>
          모든 데이터는 이 PC의 올림 폴더 안 <code className="mono">data</code> 폴더에 SQLite 파일(
          <code className="mono">{state.demo ? 'demo.db' : 'app.db'}</code>)로 저장됩니다. 외부 서버로 보내지 않습니다.
        </p>
        <div className="notice" style={{ marginTop: 12 }}>
          <Info size={16} />
          <span>
            백업하려면 올림 서버를 끈 뒤 <code className="mono">data</code> 폴더를 통째로 복사해 두세요. 연결한 계정의 앱 비밀번호와 API 키는 이 폴더 안에 암호화되어 저장됩니다.
          </span>
        </div>
      </section>
    </div>
  )
}
