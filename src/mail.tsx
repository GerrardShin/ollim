// 메일 보내기(SMTP) 설정 카드. 비밀번호를 잊었을 때 이 설정으로 임시 비밀번호를 보낸다.
// 설정 > 내 계정에 들어간다. SMTP 비밀번호는 서버가 암호화해 저장하고 다시 돌려주지 않는다.
// 저장하면 서버가 먼저 메일 서버에 로그인해 보고, 안 되면 저장하지 않고 이유를 폼 안에 보여 준다.

import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, ExternalLink, Mail, Save, Send } from 'lucide-react'
import type { MailSecurity, MailStatus } from '../server/types.ts'
import { ApiError, request, useAction, useApi, useBrand } from './lib.ts'
import { toast } from './toast.ts'
import { Field, confirmDialog } from './ui.tsx'

interface Preset {
  label: string
  host: string
  port: number
  security: MailSecurity
  guide: ReactNode
}

/** 자주 쓰는 메일 서비스. 누르면 서버 주소·포트·보안 방식을 채운다 */
const PRESETS: Preset[] = [
  {
    label: 'Gmail',
    host: 'smtp.gmail.com',
    port: 465,
    security: 'ssl',
    guide: (
      <>
        Google 계정에 2단계 인증을 켠 뒤{' '}
        <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">
          앱 비밀번호 <ExternalLink size={12} />
        </a>
        를 만들어 비밀번호 칸에 띄어쓰기 없이 넣습니다. 사용자 이름은 Gmail 주소입니다.
      </>
    ),
  },
  {
    label: '네이버',
    host: 'smtp.naver.com',
    port: 465,
    security: 'ssl',
    guide: (
      <>
        네이버 메일 환경설정의 POP3/IMAP 설정에서 SMTP를 쓸 수 있게 켭니다. 2단계 인증을 쓰면 애플리케이션 비밀번호를 넣습니다. 보내는 사람
        주소는 그 네이버 메일 주소여야 합니다.
      </>
    ),
  },
]

const SECURITY_LABEL: Record<MailSecurity, string> = { ssl: 'SSL/TLS', starttls: 'STARTTLS' }
const GMAIL_HOSTS = ['smtp.gmail.com', 'smtp.googlemail.com']
const DEFAULT_PORT: Record<MailSecurity, number> = { ssl: 465, starttls: 587 }

export function MailCard() {
  const { state } = useBrand()
  const { data: status } = useApi<MailStatus>(state.demo ? null : '/mail')
  const remover = useAction()
  const client = useQueryClient()
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const email = state.user?.email ?? ''

  const remove = async () => {
    const ok = await confirmDialog({
      title: '메일 보내기 설정을 지울까요?',
      message: "로그인 화면의 '비밀번호를 잊으셨나요?'가 사라집니다. 저장한 SMTP 비밀번호도 함께 지웁니다.",
      confirmLabel: '설정 지우기',
      danger: true,
    })
    if (!ok) return
    setTest(null)
    remover.mutate({ method: 'DELETE', path: '/mail', done: '메일 보내기 설정을 지웠습니다.' })
  }

  const sendTest = async () => {
    setTesting(true)
    setTest(null)
    try {
      await request('POST', '/mail/test')
      setTest({ ok: true, text: `${email}로 시험 메일을 보냈습니다. 받은편지함(안 보이면 스팸함)을 확인해 주세요.` })
    } catch (caught) {
      setTest({ ok: false, text: caught instanceof ApiError ? caught.message : '시험 메일을 보내지 못했습니다.' })
    } finally {
      setTesting(false)
      // 보내면 서버가 실패 기록을 지우거나 새로 남기므로 상태를 다시 읽는다.
      void client.invalidateQueries({ queryKey: ['/mail'] })
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <Mail size={17} /> 메일 보내기
          </h3>
          <p className="card-sub">
            비밀번호를 잊었을 때 가입한 이메일로 임시 비밀번호를 보냅니다. 설정하면 로그인 화면에 '비밀번호를 잊으셨나요?'가 나타납니다.
          </p>
        </div>
      </div>
      {state.demo ? (
        <p className="small muted">체험 모드에서는 메일을 보내지 않습니다.</p>
      ) : (
        status && (
          <>
            <dl className="st-facts st-gap">
              <dt>상태</dt>
              <dd>
                {status.enabled ? (
                  <span className="badge badge-good">
                    <Check /> 켜짐
                  </span>
                ) : (
                  <span className="badge badge-warning">꺼짐</span>
                )}
              </dd>
              {status.host && (
                <>
                  <dt>메일 서버</dt>
                  <dd className="mono ellipsis">
                    {status.host}:{status.port} · {SECURITY_LABEL[status.security ?? 'ssl']}
                  </dd>
                </>
              )}
              {status.from && (
                <>
                  <dt>보내는 주소</dt>
                  <dd className="ellipsis">{status.from}</dd>
                </>
              )}
              {status.source && (
                <>
                  <dt>설정 위치</dt>
                  <dd className="small">{status.source === 'env' ? '환경 변수(SMTP_HOST 등)' : '이 화면(비밀번호는 암호화해 저장)'}</dd>
                </>
              )}
            </dl>
            {status.password_unreadable && (
              <p className="field-error st-gap" role="alert">
                저장해 둔 SMTP 비밀번호를 풀 수 없습니다(암호화 열쇠가 바뀌었습니다). 아래에서 비밀번호를 다시 넣어 주세요.
              </p>
            )}
            {/* 방금 시험 메일이 실패해 그 이유를 아래에 보여 주는 중이면 같은 내용을 겹쳐 보이지 않는다. */}
            {status.last_error && !(test && !test.ok) && (
              <div className="mail-failed st-gap" role="alert">
                <strong>{new Date(status.last_error.at).toLocaleString('ko-KR')}에 메일을 보내지 못했습니다.</strong>
                <span>{status.last_error.message}</span>
              </div>
            )}
            {status.enabled && (
              <div className="st-gap">
                <button type="button" className="btn btn-sm" onClick={sendTest} disabled={testing}>
                  <Send size={14} /> {testing ? '보내는 중…' : `내 메일(${email})로 시험 메일 보내기`}
                </button>
              </div>
            )}
            {test && (
              <p className={test.ok ? 'st-ok' : 'field-error st-gap'} role={test.ok ? 'status' : 'alert'}>
                {test.text}
              </p>
            )}
            {status.source === 'env' ? (
              <p className="small muted">환경 변수로 정해 둔 설정이라 여기서 바꿀 수 없습니다. 바꾸려면 .env를 고친 뒤 올림을 다시 시작하세요.</p>
            ) : (
              <MailForm
                key={JSON.stringify(status)}
                status={status}
                onSaved={() => setTest(null)}
                onRemove={status.source === 'settings' ? remove : undefined}
                removing={remover.isPending}
              />
            )}
          </>
        )
      )}
    </section>
  )
}

/** 설정 입력 폼. 저장한 값이 바뀌면 key가 바뀌어 새 값으로 다시 채워진다(비밀번호 칸은 늘 비어 있다). */
function MailForm({ status, onSaved, onRemove, removing }: {
  status: MailStatus
  onSaved: () => void
  onRemove?: () => void
  removing: boolean
}) {
  const [form, setForm] = useState({
    host: status.host ?? '',
    port: String(status.port ?? DEFAULT_PORT.ssl),
    security: status.security ?? ('ssl' as MailSecurity),
    user: status.user ?? '',
    password: '',
    from: status.from && status.from !== status.user ? status.from : '',
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const client = useQueryClient()
  const preset = PRESETS.find((item) => item.host === form.host.trim().toLowerCase())
  // Gmail 앱 비밀번호는 영어 소문자 16자리다. 대문자·숫자·기호가 섞였으면 Google 계정 비밀번호를 넣은 것이다.
  const typed = form.password.replace(/\s+/g, '')
  const notAppPassword = GMAIL_HOSTS.includes(form.host.trim().toLowerCase()) && (/[^a-z]/.test(typed) || typed.length > 16)

  const pick = (item: Preset) => setForm({ ...form, host: item.host, port: String(item.port), security: item.security })

  // 보안 방식을 바꿀 때 포트가 기본값이면 그 방식의 기본 포트로 따라 바꾼다.
  const setSecurity = (security: MailSecurity) => {
    const port = Object.values(DEFAULT_PORT).map(String).includes(form.port) ? String(DEFAULT_PORT[security]) : form.port
    setForm({ ...form, security, port })
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const port = Number(form.port)
    if (!form.host.trim()) return setError('SMTP 서버 주소를 넣어 주세요.')
    if (!Number.isInteger(port) || port < 1 || port > 65535) return setError('포트는 1~65535 사이 숫자로 넣어 주세요.')
    setError('')
    setBusy(true)
    try {
      await request('PUT', '/mail', {
        host: form.host.trim(),
        port,
        security: form.security,
        user: form.user.trim(),
        password: form.password || undefined,
        from: form.from.trim() || undefined,
      })
      toast('메일 서버 로그인을 확인하고 저장했습니다. 시험 메일로 받는지도 확인해 보세요.')
      onSaved()
      await client.invalidateQueries()
    } catch (caught) {
      // 메일 서버가 거절한 이유는 길어서 알림 대신 폼 안에 남긴다.
      setError(caught instanceof ApiError ? caught.message : '저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="mail-form" onSubmit={submit}>
      <div className="mail-presets" role="group" aria-label="자주 쓰는 메일 서비스">
        <span className="small muted">빠르게 채우기</span>
        {PRESETS.map((item) => (
          <button key={item.host} type="button" className="btn btn-sm" aria-pressed={preset === item} onClick={() => pick(item)}>
            {item.label}
          </button>
        ))}
      </div>
      {preset && <p className="mail-guide">{preset.guide}</p>}
      <Field label="SMTP 서버" htmlFor="mail-host">
        <input
          id="mail-host"
          className="input mono"
          autoComplete="off"
          spellCheck={false}
          placeholder="smtp.gmail.com"
          required
          value={form.host}
          onChange={(event) => setForm({ ...form, host: event.target.value })}
        />
      </Field>
      <div className="mail-pair">
        <Field label="포트" htmlFor="mail-port">
          <input
            id="mail-port"
            className="input mono"
            inputMode="numeric"
            autoComplete="off"
            required
            value={form.port}
            onChange={(event) => setForm({ ...form, port: event.target.value.replace(/\D/g, '').slice(0, 5) })}
          />
        </Field>
        <Field label="보안 방식" htmlFor="mail-security">
          <select id="mail-security" className="select" value={form.security} onChange={(event) => setSecurity(event.target.value as MailSecurity)}>
            <option value="ssl">SSL/TLS (보통 465)</option>
            <option value="starttls">STARTTLS (보통 587)</option>
          </select>
        </Field>
      </div>
      <Field label="사용자 이름" htmlFor="mail-user" hint="보통 메일 주소 전체입니다.">
        <input
          id="mail-user"
          className="input"
          autoComplete="off"
          spellCheck={false}
          value={form.user}
          onChange={(event) => setForm({ ...form, user: event.target.value })}
        />
      </Field>
      <Field
        label="비밀번호"
        htmlFor="mail-password"
        error={notAppPassword ? 'Gmail 앱 비밀번호는 영어 소문자 16자리입니다. Google 계정 비밀번호로는 보낼 수 없습니다.' : undefined}
        hint={
          status.password_set && !status.password_unreadable
            ? '비워 두면 저장해 둔 비밀번호를 그대로 씁니다.'
            : '메일 서비스의 앱 비밀번호를 넣습니다. 암호화해서 저장하고 화면에 다시 보여 주지 않습니다.'
        }
      >
        <input
          id="mail-password"
          className="input mono"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          placeholder={status.password_set && !status.password_unreadable ? '••••••••(저장됨)' : ''}
          value={form.password}
          onChange={(event) => setForm({ ...form, password: event.target.value })}
        />
      </Field>
      <Field label="보내는 사람 주소 (선택)" htmlFor="mail-from" hint="비워 두면 사용자 이름을 씁니다.">
        <input
          id="mail-from"
          className="input"
          type="email"
          autoComplete="off"
          spellCheck={false}
          value={form.from}
          onChange={(event) => setForm({ ...form, from: event.target.value })}
        />
      </Field>
      {error && <p className="field-error mail-error" role="alert">{error}</p>}
      <div className="mail-actions">
        <button className="btn btn-primary" disabled={busy}>
          <Save size={16} /> {busy ? '메일 서버에 로그인해 보는 중…' : '메일 보내기 설정 저장'}
        </button>
        {onRemove && (
          <button type="button" className="btn btn-sm btn-danger" onClick={onRemove} disabled={removing}>
            설정 지우기
          </button>
        )}
      </div>
    </form>
  )
}
