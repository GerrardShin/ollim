// Google 로그인 화면 도구: 'Google로 …' 버튼, 돌아온 결과 알림, 클라이언트 설정 입력칸.
// 로그인 화면·첫 설정 화면·설정 > 내 계정에서 함께 쓴다.

import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { ExternalLink } from 'lucide-react'
import { ApiError, request } from './lib.ts'
import { CopyButton, Field } from './ui.tsx'

/** 서버가 ?google_error=코드 로 돌려보낸 이유(server/google.ts의 GoogleErrorCode) */
const GOOGLE_ERRORS: Record<string, string> = {
  not_configured: 'Google 로그인이 아직 설정되지 않았습니다.',
  expired: '로그인 시간이 지났거나 다른 창에서 시작한 요청입니다. 다시 시도해 주세요.',
  cancelled: 'Google 로그인을 취소했습니다.',
  google: 'Google에서 로그인을 마치지 못했습니다. 다시 시도해 주세요.',
  network: 'Google 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.',
  token: 'Google에서 로그인 정보를 받지 못했습니다. 클라이언트 ID·보안 비밀번호와 리디렉션 URI가 맞는지 확인해 주세요.',
  unverified: 'Google에서 이메일 확인을 마치지 않은 계정입니다.',
  no_user: '가입하지 않은 Google 계정입니다. 지금은 새로 가입을 받지 않습니다. 이미 올림 계정이 있다면 그 계정과 같은 이메일의 Google 계정으로 로그인해 주세요.',
  disabled: '이용이 멈춘 계정입니다. 올림 운영자에게 문의해 주세요.',
  mismatch: '이 이메일의 올림 계정은 다른 Google 계정과 연결돼 있습니다.',
  taken: '이 Google 계정은 이미 다른 올림 사용자와 연결돼 있습니다.',
  setup_done: '이미 관리자 계정이 있습니다. 로그인해 주세요.',
  session: '로그인이 풀렸습니다. 다시 로그인한 뒤 연결해 주세요.',
}

/**
 * Google에서 돌아온 결과(?google_error=코드, ?google=linked)를 한 번 읽고 주소창에서 지운다.
 * 새로고침해도 같은 알림이 다시 뜨지 않게 하려는 것이다.
 */
export function useGoogleResult(): { error: string | null; linked: boolean } {
  const [params, setParams] = useSearchParams()
  const [result] = useState(() => {
    const code = params.get('google_error')
    return { error: code ? GOOGLE_ERRORS[code] ?? 'Google 로그인을 마치지 못했습니다.' : null, linked: params.get('google') === 'linked' }
  })
  useEffect(() => {
    if (!params.has('google_error') && !params.has('google')) return
    const next = new URLSearchParams(params)
    next.delete('google_error')
    next.delete('google')
    setParams(next, { replace: true })
  }, [params, setParams])
  return result
}

/** Google 브랜드 가이드의 네 색 'G' 표시 */
export function GoogleMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#FFC107" d="M43.611,20.083H42V20H24v8h11.303c-1.649,4.657-6.08,8-11.303,8c-6.627,0-12-5.373-12-12c0-6.627,5.373-12,12-12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C12.955,4,4,12.955,4,24c0,11.045,8.955,20,20,20c11.045,0,20-8.955,20-20C44,22.659,43.862,21.35,43.611,20.083z" />
      <path fill="#FF3D00" d="M6.306,14.691l6.571,4.819C14.655,15.108,18.961,12,24,12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C16.318,4,9.656,8.337,6.306,14.691z" />
      <path fill="#4CAF50" d="M24,44c5.166,0,9.86-1.977,13.409-5.192l-6.19-5.238C29.211,35.091,26.715,36,24,36c-5.202,0-9.619-3.317-11.283-7.946l-6.522,5.025C9.505,39.556,16.227,44,24,44z" />
      <path fill="#1976D2" d="M43.611,20.083H42V20H24v8h11.303c-0.792,2.237-2.231,4.166-4.087,5.571c0.001-0.001,0.002-0.001,0.003-0.002l6.19,5.238C36.971,39.205,44,34,44,24C44,22.659,43.862,21.35,43.611,20.083z" />
    </svg>
  )
}

/** 서버의 Google 로그인 시작 주소로 이동하는 버튼. 화면 안 이동이 아니라 브라우저가 Google로 넘어간다. */
export function GoogleButton({ purpose, children, className = '' }: { purpose: 'login' | 'setup' | 'link'; children: ReactNode; className?: string }) {
  return (
    <a className={`btn google-btn ${className}`} href={`/api/auth/google/start?purpose=${purpose}`}>
      <GoogleMark /> {children}
    </a>
  )
}

/** Google Cloud에서 받은 클라이언트 ID·보안 비밀번호를 저장한다. path는 첫 설정이면 /setup/google, 로그인 뒤면 /google */
export function GoogleConfigForm({ redirectUri, path }: { redirectUri: string; path: '/setup/google' | '/google' }) {
  const client = useQueryClient()
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!clientId.trim() || !secret.trim()) return setError('클라이언트 ID와 보안 비밀번호를 모두 넣어 주세요.')
    setBusy(true)
    setError('')
    try {
      await request('PUT', path, { client_id: clientId.trim(), client_secret: secret.trim() })
      setSecret('')
      await client.invalidateQueries()
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="google-config" onSubmit={submit}>
      <ol className="google-steps">
        <li>
          <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">
            Google Cloud 콘솔 <ExternalLink size={12} />
          </a>
          에서 프로젝트를 만들고 Google 인증 플랫폼을 시작합니다. 대상은 '외부'로 하고, 테스트 사용자에 로그인할 Google 계정을 넣습니다.
        </li>
        <li>클라이언트 만들기 → 유형 '웹 애플리케이션' → 승인된 리디렉션 URI에 아래 주소를 그대로 넣습니다.</li>
        <li>만들어진 클라이언트 ID와 클라이언트 보안 비밀번호를 아래에 붙여 넣습니다.</li>
      </ol>
      <div className="google-redirect">
        <code className="mono">{redirectUri}</code>
        <CopyButton text={redirectUri} />
      </div>
      <Field label="클라이언트 ID" htmlFor={`${path}-client-id`}>
        <input
          id={`${path}-client-id`}
          className="input mono"
          autoComplete="off"
          spellCheck={false}
          placeholder="1234…apps.googleusercontent.com"
          value={clientId}
          onChange={(event) => setClientId(event.target.value)}
        />
      </Field>
      <Field label="클라이언트 보안 비밀번호" htmlFor={`${path}-client-secret`} hint="암호화해서 저장하고 화면에 다시 보여 주지 않습니다.">
        <input
          id={`${path}-client-secret`}
          className="input mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
        />
      </Field>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>
        {busy ? '저장 중…' : 'Google 로그인 설정 저장'}
      </button>
    </form>
  )
}
