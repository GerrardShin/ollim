// Bluesky 로그인(OAuth) 화면 조각: 결과 알림, 로그인 방식 표시, 로그인 시작 버튼
import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, KeyRound, LogIn, ShieldCheck } from 'lucide-react'
import { zonedParts } from '../server/time.ts'
import type { AccountSummary } from '../server/types.ts'
import { dayLabel, useAction, useBrand } from './lib.ts'
import { toast } from './toast.ts'

const DAY = 86_400_000

const RESULTS: Record<string, string> = {
  connected: 'Bluesky 계정을 연결했습니다.',
  reconnected: 'Bluesky 계정을 다시 연결했습니다.',
  upgraded: 'Bluesky 로그인으로 바꿨습니다. 올림에 넣었던 앱 비밀번호는 지웠으니, Bluesky 설정에서 그 앱 비밀번호도 폐기해 주세요.',
}

const ERRORS: Record<string, string> = {
  denied: 'Bluesky에서 허락하지 않아 연결하지 않았습니다.',
  expired: 'Bluesky 로그인 시간이 지났습니다. 다시 시도해 주세요.',
  mismatch: '다시 연결하려던 계정과 다른 Bluesky 계정으로 로그인했습니다. 그 계정으로 다시 로그인해 주세요.',
  duplicate: '이 브랜드에 같은 핸들의 다른 계정(데모 계정 등)이 있습니다. 그 계정을 먼저 지워 주세요.',
  session: '시작한 사람과 다른 로그인으로 돌아와 연결하지 않았습니다. 올림에 로그인한 상태에서 계정 연결 화면에서 직접 시작해 주세요.',
  failed: 'Bluesky 연결을 마치지 못했습니다. 잠시 뒤에 다시 시도해 주세요.',
}

/** Bluesky에서 돌아온 결과(?bluesky=, ?bluesky_error=)를 알림으로 보여 주고 주소에서 지운다. */
export function useBlueskyResult() {
  const [params, setParams] = useSearchParams()
  const done = params.get('bluesky')
  const error = params.get('bluesky_error')
  useEffect(() => {
    if (!done && !error) return
    if (done) toast(RESULTS[done] ?? RESULTS.connected)
    else toast(ERRORS[error ?? ''] ?? ERRORS.failed, 'error')
    const next = new URLSearchParams(params)
    next.delete('bluesky')
    next.delete('bluesky_error')
    setParams(next, { replace: true })
  }, [done, error, params, setParams])
}

/** Bluesky 로그인 화면으로 보낸다. accountId가 있으면 그 계정을 다시 연결하거나 앱 비밀번호에서 바꾼다. */
export function useBlueskyLogin() {
  const start = useAction<{ url: string }>((data) => window.location.assign(data.url))
  return {
    pending: start.isPending,
    begin(input: { brand_id: number; handle?: string; account_id?: number }) {
      start.mutate({ method: 'POST', path: '/bluesky/oauth/start', body: input })
    },
  }
}

/** 실제 Bluesky 계정의 로그인 방식과 유지 기한 한 줄 */
export function BlueskyAuthLine({ account }: { account: AccountSummary }) {
  const { brand } = useBrand()
  if (account.network !== 'bluesky' || account.auth === null) return null
  if (account.auth === 'password') {
    return (
      <p className="tiny muted cn-auth">
        <KeyRound size={13} /> 앱 비밀번호로 연결됨 · Bluesky 로그인으로 바꾸면 비밀번호를 저장하지 않고 필요한 권한만 줍니다.
      </p>
    )
  }
  const left = account.auth_expires_at === null ? null : Math.ceil((account.auth_expires_at - Date.now()) / DAY)
  const until = account.auth_expires_at === null ? '' : dayLabel(zonedParts(account.auth_expires_at, brand.timezone).date)
  const warn = left !== null && left <= 3
  return (
    <p className={`tiny cn-auth${warn ? ' cn-auth-warn' : ' muted'}`}>
      {warn ? <AlertTriangle size={13} /> : <ShieldCheck size={13} />} Bluesky 로그인으로 연결됨
      {left === null ? '' : left > 0 ? ` · ${until}까지 유지(${left}일 남음)` : ' · 로그인 유지 기간이 끝났습니다. 다시 연결해 주세요.'}
    </p>
  )
}

/** 계정 줄의 'Bluesky 로그인으로 바꾸기'·'다시 연결' 버튼. 쓸 수 없으면 그리지 않는다. */
export function BlueskyReconnectButton({ account, disabled }: { account: AccountSummary; disabled?: boolean }) {
  const { brand, state } = useBrand()
  const login = useBlueskyLogin()
  if (account.network !== 'bluesky' || account.auth === null || !state.bluesky_oauth.available) return null
  const left = account.auth_expires_at === null ? null : (account.auth_expires_at - Date.now()) / DAY
  const needed = account.auth === 'password' || account.status === 'error' || (left !== null && left <= 3)
  if (!needed) return null
  return (
    <button
      className="btn btn-sm"
      disabled={disabled || login.pending}
      onClick={() => login.begin({ brand_id: brand.id, account_id: account.id })}
      title={account.auth === 'password' ? '앱 비밀번호 대신 Bluesky 로그인으로 연결합니다' : 'Bluesky에서 다시 로그인해 연결을 이어 갑니다'}
    >
      <LogIn size={14} /> {login.pending ? '이동 중…' : account.auth === 'password' ? 'Bluesky 로그인으로 바꾸기' : '다시 연결'}
    </button>
  )
}
