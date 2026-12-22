// 관리자 화면(설정 > 사용자): 가입 설정과 사용자 목록.
// 관리자도 다른 사용자의 브랜드 안(게시물·지표·인박스 등)은 보지 않는다. 목록에는 이름·이메일·가입일·브랜드 수·용량만 있다.

import { useState } from 'react'
import type { FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, ExternalLink, Save, UserCheck, UserRoundX, Users } from 'lucide-react'
import type { AdminUser, SignupSettings } from '../server/types.ts'
import { ApiError, request, useAction, useApi, useBrand } from './lib.ts'
import { toast } from './toast.ts'
import { Field, Pending, confirmDialog } from './ui.tsx'

const dateOf = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString('ko-KR') : '없음')
const sizeOf = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`)

export function UsersTab() {
  return (
    <div className="st-layout">
      <SignupCard />
      <UsersCard />
    </div>
  )
}

function SignupCard() {
  const { data, error, refetch } = useApi<SignupSettings>('/admin/signup')
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <Users size={17} /> 가입 설정
          </h3>
          <p className="card-sub">처음 보는 Google 계정이 이용약관, 개인정보처리방침, 만 14세 이상에 동의하고 가입합니다. 가입을 받는 동안 첫 주소에는 소개 페이지가 보입니다. 가입한 사람은 자기 브랜드만 만들고 봅니다.</p>
        </div>
        {data &&
          (data.active ? (
            <span className="badge badge-good">
              <Check /> 가입 받는 중
            </span>
          ) : (
            <span className="badge">가입 받지 않음</span>
          ))}
      </div>
      {!data ? <Pending error={error} retry={refetch} /> : <SignupForm key={JSON.stringify(data)} settings={data} />}
    </section>
  )
}

function SignupForm({ settings }: { settings: SignupSettings }) {
  const client = useQueryClient()
  const [form, setForm] = useState({
    open: settings.open,
    operator_name: settings.operator_name,
    operator_email: settings.operator_email,
    brand_limit: String(settings.brand_limit),
    storage_mb: String(settings.storage_mb),
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      await request('PUT', '/admin/signup', {
        open: form.open,
        operator_name: form.operator_name.trim(),
        operator_email: form.operator_email.trim(),
        brand_limit: Number(form.brand_limit),
        storage_mb: Number(form.storage_mb),
      })
      toast('가입 설정을 저장했습니다.')
      await client.invalidateQueries()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="mail-form" onSubmit={submit}>
      {settings.missing.length > 0 && (
        <div className="notice">
          <AlertTriangle size={16} />
          <span>
            {settings.open ? '가입 받기를 켰지만 아직 받지 않습니다. ' : '가입을 받으려면: '}
            {settings.missing.join(' ')}
          </span>
        </div>
      )}
      <label className="check signup-check">
        <input type="checkbox" checked={form.open} onChange={(event) => setForm({ ...form, open: event.target.checked })} />
        <span>처음 보는 Google 계정의 가입 받기</span>
      </label>
      <Field label="운영자(개인정보 보호책임자) 이름" htmlFor="op-name" hint="개인정보처리방침에 적힙니다. 사람 이름이나 서비스 운영 이름을 씁니다.">
        <input id="op-name" className="input" maxLength={60} value={form.operator_name} onChange={(event) => setForm({ ...form, operator_name: event.target.value })} />
      </Field>
      <Field label="문의 이메일" htmlFor="op-email" hint="개인정보처리방침에 공개됩니다. 개인 메일 대신 운영용 메일을 권합니다.">
        <input
          id="op-email"
          className="input"
          type="email"
          maxLength={120}
          value={form.operator_email}
          onChange={(event) => setForm({ ...form, operator_email: event.target.value })}
        />
      </Field>
      <div className="mail-pair">
        <Field label="한 사람의 브랜드 수" htmlFor="limit-brand">
          <input
            id="limit-brand"
            className="input mono"
            inputMode="numeric"
            value={form.brand_limit}
            onChange={(event) => setForm({ ...form, brand_limit: event.target.value.replace(/\D/g, '').slice(0, 2) })}
          />
        </Field>
        <Field label="한 사람의 사진·영상 용량(MB)" htmlFor="limit-storage">
          <input
            id="limit-storage"
            className="input mono"
            inputMode="numeric"
            value={form.storage_mb}
            onChange={(event) => setForm({ ...form, storage_mb: event.target.value.replace(/\D/g, '').slice(0, 6) })}
          />
        </Field>
      </div>
      <p className="mail-guide">
        이용약관과 개인정보처리방침은 올림의 실제 동작을 바탕으로 만든 기본 문서입니다. 백업이나 네트워크 제공자, 요금처럼 운영 방식에 따라 다른 부분이 있는지 확인해 주세요.{' '}
        <a href="/terms" target="_blank" rel="noopener noreferrer">
          이용약관 보기 <ExternalLink size={12} />
        </a>{' '}
        <a href="/privacy" target="_blank" rel="noopener noreferrer">
          개인정보처리방침 보기 <ExternalLink size={12} />
        </a>
      </p>
      {error && <p className="field-error mail-error" role="alert">{error}</p>}
      <div className="mail-actions">
        <button className="btn btn-primary" disabled={busy}>
          <Save size={16} /> {busy ? '저장 중…' : '가입 설정 저장'}
        </button>
      </div>
    </form>
  )
}

function UsersCard() {
  const { state } = useBrand()
  const { data, error, refetch } = useApi<AdminUser[]>('/admin/users')
  const action = useAction()
  const me = state.user?.id

  const toggle = async (user: AdminUser) => {
    const disable = !user.disabled_at
    const ok = await confirmDialog({
      title: disable ? `${user.name}님의 이용을 멈출까요?` : `${user.name}님의 이용을 다시 켤까요?`,
      message: disable
        ? '바로 로그아웃되고 다시 로그인할 수 없습니다. API 키(MCP)도 막히고 예약한 글은 올라가지 않습니다. 데이터는 지우지 않습니다.'
        : '다시 로그인할 수 있고, 멈춘 동안 예약 시각이 지난 글은 곧바로 올라갑니다.',
      confirmLabel: disable ? '이용 멈추기' : '다시 켜기',
      danger: disable,
    })
    if (ok) action.mutate({ method: 'POST', path: `/admin/users/${user.id}/${disable ? 'disable' : 'enable'}`, done: disable ? '이용을 멈췄습니다.' : '다시 켰습니다.' })
  }

  const remove = async (user: AdminUser) => {
    const ok = await confirmDialog({
      title: `${user.name}님의 계정을 지울까요?`,
      message: `${user.email} 계정과 그 사람의 브랜드, 연결한 소셜 계정, 글·사진, 리포트, API 키를 모두 지웁니다. 되돌릴 수 없습니다.`,
      confirmLabel: '계정 지우기',
      danger: true,
    })
    if (ok) action.mutate({ method: 'DELETE', path: `/admin/users/${user.id}`, done: '계정을 지웠습니다.' })
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <UserCheck size={17} /> 사용자 {data ? `(${data.length}명)` : ''}
          </h3>
          <p className="card-sub">이름·이메일·가입일·브랜드 수·용량만 보입니다. 다른 사용자의 브랜드 안은 관리자도 볼 수 없습니다.</p>
        </div>
      </div>
      {!data ? (
        <Pending error={error} retry={refetch} />
      ) : (
        <ul className="admin-users">
          {data.map((user) => (
            <li key={user.id} className={`admin-user${user.disabled_at ? ' off' : ''}`}>
              <div className="grow">
                <div className="row wrap">
                  <strong className="small">{user.name}</strong>
                  {user.role === 'admin' && <span className="badge badge-accent">관리자</span>}
                  {user.disabled_at && <span className="badge badge-warning">이용 멈춤</span>}
                  {user.id === me && <span className="badge">나</span>}
                </div>
                <div className="small muted ellipsis">{user.email}</div>
                <div className="tiny muted">
                  가입 {dateOf(user.created_at)} · 최근 로그인 {dateOf(user.last_login_at)} · 브랜드 {user.brands}개 · 파일 {sizeOf(user.storage_bytes)}
                  {user.google ? ' · Google' : ''}
                </div>
              </div>
              {user.role === 'member' && (
                <div className="row">
                  <button type="button" className="btn btn-sm" onClick={() => void toggle(user)} disabled={action.isPending}>
                    {user.disabled_at ? '다시 켜기' : '이용 멈추기'}
                  </button>
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => void remove(user)} disabled={action.isPending} aria-label={`${user.name} 계정 지우기`}>
                    <UserRoundX size={14} />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
