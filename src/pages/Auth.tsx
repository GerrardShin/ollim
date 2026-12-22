import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { KeyRound, LogIn, LogOut, Mail, Plus, Sparkles, UserPlus } from 'lucide-react'
import type { AppState, Brand, BrandInput } from '../../server/types.ts'
import { GoogleButton, GoogleConfigForm, useGoogleResult } from '../google.tsx'
import { ApiError, request, saveBrandId } from '../lib.ts'
import { Field } from '../ui.tsx'
import { BRAND_COLORS, ColorPicker, TimeZoneSelect } from './Settings.tsx'
import './Auth.css'

// 로그인 전 화면(로그인, Google 가입 동의, 비밀번호 초기화, 임시 비밀번호 뒤 새 비밀번호, 첫 관리자 만들기, 첫 브랜드 만들기).
// 브랜드를 고르기 전에 쓰이므로 useBrand()를 쓰지 않는다.

function AuthCard({ title, sub, children, foot }: { title: string; sub: ReactNode; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className="gate auth-gate">
      <div className="card auth-card">
        <div className="auth-logo">
          <img src="/favicon.svg" width={30} height={30} alt="" />
          올림
        </div>
        <h1 className="auth-title">{title}</h1>
        <p className="auth-sub">{sub}</p>
        {children}
      </div>
      {foot && <div className="auth-foot">{foot}</div>}
    </div>
  )
}

/** 요청을 보내고, 성공하면 앱 상태를 새로 불러온다. 실패하면 이유를 폼 안에 보여 준다. */
function useSubmit() {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (task: () => Promise<unknown>, fallback: string) => {
    setBusy(true)
    setError('')
    try {
      await task()
      await client.invalidateQueries()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : fallback)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}

export function Login({ state }: { state: AppState }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [forgot, setForgot] = useState(false)
  const { busy, error, run } = useSubmit()
  const google = useGoogleResult()
  const demo = state.demoLogin

  if (forgot) return <ForgotPassword state={state} initialEmail={email} onBack={() => setForgot(false)} />

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(() => request('POST', '/login', { email: email.trim(), password }), '로그인하지 못했습니다.')
  }

  return (
    <AuthCard title="로그인" sub="여러 소셜 계정의 예약·분석·인박스를 한곳에서 관리합니다.">
      {demo && (
        <div className="auth-demo">
          <div className="row strong">
            <Sparkles size={16} /> 체험 모드입니다
          </div>
          <p className="small">가상 데이터로 모든 기능을 둘러볼 수 있습니다. 아래 체험 계정으로 로그인해 보세요.</p>
          <dl className="auth-cred">
            <dt>이메일</dt>
            <dd className="mono">{demo.email}</dd>
            <dt>비밀번호</dt>
            <dd className="mono">{demo.password}</dd>
          </dl>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setEmail(demo.email)
              setPassword(demo.password)
            }}
          >
            체험 계정으로 채우기
          </button>
        </div>
      )}
      <form className="auth-form" onSubmit={submit}>
        <Field label="이메일" htmlFor="auth-email">
          <input
            id="auth-email"
            className="input"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Field label="비밀번호" htmlFor="auth-password">
          <input
            id="auth-password"
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        {(error || google.error) && <p className="field-error auth-error" role="alert">{error || google.error}</p>}
        <button className="btn btn-primary auth-submit" disabled={busy}>
          <LogIn size={16} /> {busy ? '확인 중…' : '로그인'}
        </button>
      </form>
      {state.password_reset.enabled && (
        <button type="button" className="auth-link" onClick={() => setForgot(true)}>
          비밀번호를 잊으셨나요?
        </button>
      )}
      {state.google.enabled && (
        <>
          <div className="auth-or">또는</div>
          <GoogleButton purpose="login" className="auth-google">
            {state.signup.open ? 'Google로 시작하기' : 'Google로 로그인'}
          </GoogleButton>
          {state.signup.open && <p className="auth-note">처음이면 동의 화면을 거쳐 바로 가입됩니다.</p>}
        </>
      )}
      {state.signup.open && (
        <p className="auth-links">
          <a href="/guide">사용 방법</a>
          <a href="/terms">이용약관</a>
          <a href="/privacy">개인정보처리방침</a>
        </p>
      )}
    </AuthCard>
  )
}

/** Google로 처음 들어온 사람이 개인정보 수집·이용과 만 14세 이상에 동의하고 가입을 마치는 화면 */
export function SignUp({ state }: { state: AppState }) {
  const pending = state.pending_signup!
  const [name, setName] = useState(pending.name)
  const [agreeTerms, setAgreeTerms] = useState(false)
  const [agreePrivacy, setAgreePrivacy] = useState(false)
  const [agreeAge, setAgreeAge] = useState(false)
  const { busy, error, setError, run } = useSubmit()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim()) return setError('이름을 적어 주세요.')
    if (!agreeTerms || !agreePrivacy || !agreeAge) return setError('필수 항목에 모두 동의해야 가입할 수 있습니다.')
    void run(() => request('POST', '/signup', { name: name.trim(), agree_terms: true, agree_privacy: true, agree_age: true }), '가입하지 못했습니다.')
  }

  return (
    <AuthCard
      title="올림 가입"
      sub={`${pending.email} Google 계정으로 가입합니다.`}
      foot={
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void run(() => request('POST', '/signup/cancel'), '취소하지 못했습니다.')}>
          가입하지 않고 돌아가기
        </button>
      }
    >
      <form className="auth-form" onSubmit={submit}>
        <Field label="이름" htmlFor="signup-name" hint="화면과 활동 기록에 보이는 이름입니다.">
          <input
            id="signup-name"
            className="input"
            autoComplete="name"
            required
            maxLength={40}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="signup-consent">
          <strong className="small">개인정보 수집·이용 안내</strong>
          <dl className="signup-facts">
            <dt>수집 항목</dt>
            <dd>Google 계정의 이메일·이름·고유 번호, 이용하며 넣는 정보(브랜드, 연결한 소셜 계정, 글·사진, AI API 키)</dd>
            <dt>목적</dt>
            <dd>회원 확인과 로그인, 소셜 계정 예약·게시·분석 기능 제공</dd>
            <dt>보관 기간</dt>
            <dd>탈퇴할 때까지. 탈퇴하면 바로 지웁니다.</dd>
          </dl>
          <p className="tiny muted">
            동의하지 않을 수 있지만, 동의하지 않으면 가입할 수 없습니다. 자세한 내용은{' '}
            <a href="/privacy" target="_blank" rel="noopener noreferrer">
              개인정보처리방침
            </a>
            에 있습니다.
          </p>
        </div>
        <label className="check signup-check">
          <input type="checkbox" checked={agreeTerms} onChange={(event) => setAgreeTerms(event.target.checked)} />
          <span>
            <strong>[필수]</strong>{' '}
            <a href="/terms" target="_blank" rel="noopener noreferrer">
              이용약관
            </a>
            에 동의합니다.
          </span>
        </label>
        <label className="check signup-check">
          <input type="checkbox" checked={agreePrivacy} onChange={(event) => setAgreePrivacy(event.target.checked)} />
          <span>
            <strong>[필수]</strong> 개인정보 수집·이용에 동의합니다.
          </span>
        </label>
        <label className="check signup-check">
          <input type="checkbox" checked={agreeAge} onChange={(event) => setAgreeAge(event.target.checked)} />
          <span>
            <strong>[필수]</strong> 만 14세 이상입니다.
          </span>
        </label>
        {error && <p className="field-error auth-error" role="alert">{error}</p>}
        <button className="btn btn-primary auth-submit" disabled={busy || !agreeTerms || !agreePrivacy || !agreeAge}>
          <UserPlus size={16} /> {busy ? '가입하는 중…' : '동의하고 가입하기'}
        </button>
      </form>
    </AuthCard>
  )
}

/** 이용약관이 생기기 전에 가입한 사람이 처음 들어왔을 때 약관 동의를 받는 화면 */
export function AgreeTerms({ state }: { state: AppState }) {
  const [agree, setAgree] = useState(false)
  const { busy, error, run } = useSubmit()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(() => request('POST', '/me/terms'), '저장하지 못했습니다.')
  }

  return (
    <AuthCard
      title="이용약관이 생겼습니다"
      sub={`${state.user?.name}님, 계속 쓰시려면 약관을 읽고 동의해 주세요. 동의하지 않으려면 로그아웃하거나 운영자에게 탈퇴를 요청할 수 있습니다.`}
      foot={
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void request('POST', '/logout').finally(() => window.location.assign('/'))}>
          <LogOut size={14} /> 로그아웃
        </button>
      }
    >
      <form className="auth-form" onSubmit={submit}>
        <label className="check signup-check">
          <input type="checkbox" checked={agree} onChange={(event) => setAgree(event.target.checked)} />
          <span>
            <strong>[필수]</strong>{' '}
            <a href="/terms" target="_blank" rel="noopener noreferrer">
              이용약관
            </a>
            에 동의합니다.
          </span>
        </label>
        {error && <p className="field-error auth-error" role="alert">{error}</p>}
        <button className="btn btn-primary auth-submit" disabled={busy || !agree}>
          {busy ? '저장하는 중…' : '동의하고 계속하기'}
        </button>
      </form>
    </AuthCard>
  )
}

/** 가입한 이메일로 임시 비밀번호 받기. 가입 여부와 상관없이 같은 안내를 보여 준다. */
function ForgotPassword({ state, initialEmail, onBack }: { state: AppState; initialEmail: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail)
  const [sent, setSent] = useState(false)
  const { busy, error, run } = useSubmit()
  const minutes = state.password_reset.minutes

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await request('POST', '/password-reset', { email: email.trim() })
      setSent(true)
    }, '요청하지 못했습니다.')
  }

  return (
    <AuthCard title="비밀번호 초기화" sub="가입한 이메일로 임시 비밀번호를 보내 드립니다.">
      {sent ? (
        <div className="auth-sent" role="status">
          <p>
            가입된 이메일이면 임시 비밀번호를 보냈습니다. {minutes}분 안에 그 비밀번호로 로그인하면 새 비밀번호를 정하게 됩니다.
          </p>
          <p className="small muted">
            메일이 오지 않으면 스팸함을 확인해 주세요. 지금 비밀번호는 임시 비밀번호로 로그인하기 전까지 그대로입니다.
          </p>
        </div>
      ) : (
        <form className="auth-form" onSubmit={submit}>
          <Field label="가입한 이메일" htmlFor="reset-email">
            <input
              id="reset-email"
              className="input"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          {error && <p className="field-error auth-error" role="alert">{error}</p>}
          <button className="btn btn-primary auth-submit" disabled={busy}>
            <Mail size={16} /> {busy ? '보내는 중…' : '임시 비밀번호 보내기'}
          </button>
        </form>
      )}
      <button type="button" className="auth-link" onClick={onBack}>
        로그인으로 돌아가기
      </button>
    </AuthCard>
  )
}

/** 임시 비밀번호로 로그인한 뒤: 새 비밀번호를 정해야 다른 화면으로 갈 수 있다. */
export function ChangePassword({ state }: { state: AppState }) {
  const [form, setForm] = useState({ next: '', confirm: '' })
  const { busy, error, setError, run } = useSubmit()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (form.next.length < 8) return setError('새 비밀번호는 8자 이상으로 정해 주세요.')
    if (form.next !== form.confirm) return setError('새 비밀번호 확인이 일치하지 않습니다.')
    void run(() => request('POST', '/me/password', { current: '', next: form.next }), '비밀번호를 바꾸지 못했습니다.')
  }

  return (
    <AuthCard
      title="새 비밀번호 정하기"
      sub={`임시 비밀번호로 로그인했습니다. 계속하려면 ${state.user?.email ?? ''} 계정의 새 비밀번호를 정해 주세요.`}
      foot={
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void run(() => request('POST', '/logout'), '로그아웃하지 못했습니다.')}>
          <LogOut size={14} /> 로그아웃
        </button>
      }
    >
      <form className="auth-form" onSubmit={submit}>
        <Field label="새 비밀번호" htmlFor="change-next" hint="8자 이상으로 정해 주세요.">
          <input
            id="change-next"
            className="input"
            type="password"
            autoComplete="new-password"
            required
            value={form.next}
            onChange={(event) => setForm({ ...form, next: event.target.value })}
          />
        </Field>
        <Field label="새 비밀번호 확인" htmlFor="change-confirm">
          <input
            id="change-confirm"
            className="input"
            type="password"
            autoComplete="new-password"
            required
            value={form.confirm}
            onChange={(event) => setForm({ ...form, confirm: event.target.value })}
          />
        </Field>
        {error && <p className="field-error auth-error" role="alert">{error}</p>}
        <button className="btn btn-primary auth-submit" disabled={busy}>
          <KeyRound size={16} /> {busy ? '저장 중…' : '새 비밀번호로 시작하기'}
        </button>
      </form>
    </AuthCard>
  )
}

export function Setup({ state }: { state: AppState }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' })
  const { busy, error, setError, run } = useSubmit()
  const google = useGoogleResult()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!form.name.trim()) return setError('이름을 적어 주세요.')
    if (form.password.length < 8) return setError('비밀번호는 8자 이상으로 정해 주세요.')
    if (form.password !== form.confirm) return setError('비밀번호 확인이 일치하지 않습니다.')
    void run(
      () => request('POST', '/setup', { name: form.name.trim(), email: form.email.trim(), password: form.password }),
      '계정을 만들지 못했습니다.',
    )
  }

  return (
    <AuthCard title="처음 오셨군요" sub="올림을 관리할 첫 관리자 계정을 만들어 주세요. 이 계정으로 로그인하게 됩니다.">
      {google.error && <p className="field-error auth-error auth-google-error" role="alert">{google.error}</p>}
      {state.google.enabled && (
        <>
          <GoogleButton purpose="setup" className="auth-google">
            Google 계정으로 관리자 만들기
          </GoogleButton>
          <div className="auth-or">또는 이메일과 비밀번호로 만들기</div>
        </>
      )}
      <form className="auth-form" onSubmit={submit}>
        <Field label="이름" htmlFor="setup-name">
          <input
            id="setup-name"
            className="input"
            autoComplete="name"
            required
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </Field>
        <Field label="이메일" htmlFor="setup-email" hint="로그인할 때 씁니다.">
          <input
            id="setup-email"
            className="input"
            type="email"
            autoComplete="username"
            required
            value={form.email}
            onChange={(event) => setForm({ ...form, email: event.target.value })}
          />
        </Field>
        <Field label="비밀번호" htmlFor="setup-password" hint="8자 이상으로 정해 주세요.">
          <input
            id="setup-password"
            className="input"
            type="password"
            autoComplete="new-password"
            required
            value={form.password}
            onChange={(event) => setForm({ ...form, password: event.target.value })}
          />
        </Field>
        <Field label="비밀번호 확인" htmlFor="setup-confirm">
          <input
            id="setup-confirm"
            className="input"
            type="password"
            autoComplete="new-password"
            required
            value={form.confirm}
            onChange={(event) => setForm({ ...form, confirm: event.target.value })}
          />
        </Field>
        {error && <p className="field-error auth-error" role="alert">{error}</p>}
        <button className="btn btn-primary auth-submit" disabled={busy}>
          <UserPlus size={16} /> {busy ? '만드는 중…' : '관리자 계정 만들기'}
        </button>
      </form>
      {!state.google.enabled && (
        <details className="auth-google-setup">
          <summary>Google 계정으로 시작하고 싶다면</summary>
          <p className="small muted">Google Cloud에서 OAuth 클라이언트를 만들어 아래에 넣으면, 비밀번호 없이 Google 계정으로 관리자를 만들 수 있습니다.</p>
          <GoogleConfigForm path="/setup/google" redirectUri={state.google.redirect_uri} />
        </details>
      )}
    </AuthCard>
  )
}

export function FirstBrand() {
  const [form, setForm] = useState<BrandInput>({ name: '', color: BRAND_COLORS[0], timezone: 'Asia/Seoul', description: '', voice: '' })
  const { busy, error, setError, run } = useSubmit()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!form.name.trim()) return setError('브랜드 이름을 적어 주세요.')
    void run(async () => {
      const brand = await request<Brand>('POST', '/brands', { ...form, name: form.name.trim() })
      saveBrandId(brand.id)
    }, '브랜드를 만들지 못했습니다.')
  }

  const logout = async () => {
    await request('POST', '/logout').catch(() => null)
    window.location.href = '/'
  }

  return (
    <AuthCard
      title="첫 브랜드 만들기"
      sub="브랜드는 소셜 계정을 묶는 단위입니다. 가게·회사·고객사마다 하나씩 만들면 지표와 게시물을 따로 관리할 수 있습니다."
      foot={
        <button className="btn btn-ghost btn-sm" onClick={logout}>
          <LogOut size={14} /> 로그아웃
        </button>
      }
    >
      <form className="auth-form" onSubmit={submit}>
        <Field label="브랜드 이름" htmlFor="brand-name">
          <input
            id="brand-name"
            className="input"
            required
            maxLength={60}
            placeholder="예: 카페 모카모카"
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </Field>
        <Field label="브랜드 색" hint="메뉴와 리포트에서 브랜드를 구분하는 색입니다.">
          <ColorPicker value={form.color} onChange={(color) => setForm({ ...form, color })} />
        </Field>
        <Field label="시간대" htmlFor="brand-tz" hint="예약 시각과 날짜별 집계의 기준입니다.">
          <TimeZoneSelect id="brand-tz" value={form.timezone} onChange={(timezone) => setForm({ ...form, timezone })} />
        </Field>
        <Field label="설명 (선택)" htmlFor="brand-desc" hint="AI가 글을 쓸 때 참고합니다.">
          <textarea
            id="brand-desc"
            className="textarea"
            style={{ minHeight: 80 }}
            maxLength={500}
            placeholder="예: 성수동의 스페셜티 커피 전문점"
            value={form.description}
            onChange={(event) => setForm({ ...form, description: event.target.value })}
          />
        </Field>
        {error && <p className="field-error auth-error" role="alert">{error}</p>}
        <button className="btn btn-primary auth-submit" disabled={busy}>
          <Plus size={16} /> {busy ? '만드는 중…' : '브랜드 만들고 시작하기'}
        </button>
      </form>
    </AuthCard>
  )
}
