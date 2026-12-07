// Threads 로그인(Meta OAuth) 화면 조각: 결과 알림, 로그인 시작, 계정 줄의 연결 상태·다시 연결, 관리자용 앱 설정 카드
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, ExternalLink, LogIn, ShieldCheck } from 'lucide-react'
import { zonedParts } from '../server/time.ts'
import type { AccountSummary, ThreadsStatus } from '../server/types.ts'
import { ApiError, dayLabel, request, useAction, useApi, useBrand } from './lib.ts'
import { toast } from './toast.ts'
import { CopyButton, Field, NetworkIcon, confirmDialog } from './ui.tsx'

const DAY = 86_400_000

const RESULTS: Record<string, string> = {
  connected: 'Threads 계정을 연결했습니다.',
  reconnected: 'Threads 계정을 다시 연결했습니다.',
}

/** 서버가 ?threads_error=코드 로 돌려보낸 이유(server/threads-oauth.ts의 ThreadsOAuthErrorCode) */
const ERRORS: Record<string, string> = {
  denied: 'Threads에서 허락하지 않아 연결하지 않았습니다.',
  expired: 'Threads 로그인 시간이 지났거나 다른 창에서 시작한 요청입니다. 다시 시도해 주세요.',
  mismatch: '다시 연결하려던 계정과 다른 Threads 계정으로 로그인했습니다. 그 계정으로 다시 로그인해 주세요.',
  duplicate: '이 브랜드에 같은 핸들의 다른 계정(데모 계정 등)이 있습니다. 그 계정을 먼저 지워 주세요.',
  session: '시작한 사람과 다른 로그인으로 돌아와 연결하지 않았습니다. 올림 공개 주소로 로그인한 상태에서, 받은 링크가 아니라 계정 연결 화면에서 직접 시작해 주세요.',
  not_configured: 'Threads 앱 설정이 없습니다. 관리자에게 설정 › 내 계정에서 Threads 앱을 등록해 달라고 해 주세요.',
  failed: 'Threads 연결을 마치지 못했습니다. 앱 ID·시크릿과 리디렉션 URI가 맞는지, 이 Threads 계정이 앱 테스터로 초대를 수락했는지 확인해 주세요.',
}

/** Threads에서 돌아온 결과(?threads=, ?threads_error=)를 알림으로 보여 주고 주소에서 지운다. */
export function useThreadsResult() {
  const [params, setParams] = useSearchParams()
  const done = params.get('threads')
  const error = params.get('threads_error')
  useEffect(() => {
    if (!done && !error) return
    if (done) toast(RESULTS[done] ?? RESULTS.connected)
    else toast(ERRORS[error ?? ''] ?? ERRORS.failed, 'error')
    const next = new URLSearchParams(params)
    next.delete('threads')
    next.delete('threads_error')
    setParams(next, { replace: true })
  }, [done, error, params, setParams])
}

/** Threads 로그인 화면으로 보낸다. accountId가 있으면 그 계정을 다시 연결한다. */
export function useThreadsLogin() {
  const start = useAction<{ url: string }>((data) => window.location.assign(data.url))
  return {
    pending: start.isPending,
    begin(input: { brand_id: number; account_id?: number }) {
      start.mutate({ method: 'POST', path: '/threads/oauth/start', body: input })
    },
  }
}

/** 실제 Threads 계정의 로그인 유지 기한 한 줄 */
export function ThreadsAuthLine({ account }: { account: AccountSummary }) {
  const { brand } = useBrand()
  if (account.network !== 'threads' || account.auth !== 'oauth') return null
  const left = account.auth_expires_at === null ? null : Math.ceil((account.auth_expires_at - Date.now()) / DAY)
  const until = account.auth_expires_at === null ? '' : dayLabel(zonedParts(account.auth_expires_at, brand.timezone).date)
  const warn = left === null || left <= 7
  return (
    <p className={`tiny cn-auth${warn ? ' cn-auth-warn' : ' muted'}`}>
      {warn ? <AlertTriangle size={13} /> : <ShieldCheck size={13} />} Threads 로그인으로 연결됨
      {left === null
        ? ' · 로그인 정보가 없습니다. 다시 연결해 주세요.'
        : left > 0
          ? ` · ${until}까지 유지(${left}일 남음, 올림이 켜져 있으면 저절로 늘어남)`
          : ' · 로그인 유지 기간이 끝났습니다. 다시 연결해 주세요.'}
    </p>
  )
}

/** 계정 줄의 '다시 연결' 버튼. 필요할 때(오류·곧 만료)만 그린다. */
export function ThreadsReconnectButton({ account, disabled }: { account: AccountSummary; disabled?: boolean }) {
  const { brand, state } = useBrand()
  const login = useThreadsLogin()
  if (account.network !== 'threads' || account.mode !== 'live' || !state.threads.enabled) return null
  const left = account.auth_expires_at === null ? null : (account.auth_expires_at - Date.now()) / DAY
  if (!(account.status === 'error' || left === null || left <= 7)) return null
  return (
    <button
      className="btn btn-sm"
      disabled={disabled || login.pending}
      onClick={() => login.begin({ brand_id: brand.id, account_id: account.id })}
      title="Threads에서 다시 로그인해 연결을 이어 갑니다"
    >
      <LogIn size={14} /> {login.pending ? '이동 중…' : '다시 연결'}
    </button>
  )
}

/** 설정 › 내 계정(관리자): Threads 앱 ID·시크릿 등록과 Meta 앱 대시보드에 넣을 주소 */
export function ThreadsCard() {
  const status = useApi<ThreadsStatus>('/threads').data
  const action = useAction()

  const remove = async () => {
    const ok = await confirmDialog({
      title: 'Threads 앱 설정을 지울까요?',
      message: '새 Threads 계정을 연결할 수 없게 됩니다. 이미 연결한 계정은 토큰이 끝날 때까지 쓸 수 있지만 갱신은 계속됩니다.',
      confirmLabel: '설정 지우기',
      danger: true,
    })
    if (ok) action.mutate({ method: 'DELETE', path: '/threads', done: 'Threads 앱 설정을 지웠습니다.' })
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <NetworkIcon network="threads" size={17} /> Threads 연결
          </h3>
          <p className="card-sub">
            Meta 개발자 앱(Threads API)을 등록하면 사용자들이 계정 연결 화면에서 Threads 로그인으로 실제 계정을 연결하고 글을 올릴 수 있습니다.
          </p>
        </div>
      </div>
      {status && (
        <>
          <dl className="st-facts st-gap">
            <dt>상태</dt>
            <dd className="small">{status.enabled ? '사용 중' : status.reason}</dd>
            {status.configured && (
              <>
                <dt>Threads 앱 ID</dt>
                <dd className="mono ellipsis">{status.app_id}</dd>
                <dt>설정 위치</dt>
                <dd className="small">{status.source === 'env' ? '환경 변수(THREADS_APP_ID·THREADS_APP_SECRET)' : '이 화면(앱 시크릿은 암호화해 저장)'}</dd>
              </>
            )}
          </dl>
          <ThreadsUrls status={status} />
          {!status.configured && <ThreadsConfigForm />}
          {status.configured && status.source === 'settings' && (
            <button type="button" className="btn btn-sm btn-danger" onClick={remove} disabled={action.isPending}>
              설정 지우기
            </button>
          )}
        </>
      )}
    </section>
  )
}

function ThreadsUrls({ status }: { status: ThreadsStatus }) {
  const rows: [string, string][] = [
    ['올바른 OAuth 리디렉션 URI', status.redirect_uri],
    ['연결 해제 콜백 URL', status.deauthorize_url],
    ['데이터 삭제 요청 URL', status.data_deletion_url],
  ]
  return (
    <div className="st-gap">
      <p className="small muted">Meta 앱 대시보드 › Threads 사용 사례 › 설정에 아래 주소를 그대로 넣습니다.</p>
      {rows.map(([label, url]) => (
        <div key={label} style={{ marginTop: 8 }}>
          <div className="tiny muted">{label}</div>
          <div className="google-redirect">
            <code className="mono">{url}</code>
            <CopyButton text={url} />
          </div>
        </div>
      ))}
    </div>
  )
}

function ThreadsConfigForm() {
  const client = useQueryClient()
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!appId.trim() || !secret.trim()) return setError('Threads 앱 ID와 앱 시크릿을 모두 넣어 주세요.')
    setBusy(true)
    setError('')
    try {
      await request('PUT', '/threads', { app_id: appId.trim(), app_secret: secret.trim() })
      setSecret('')
      toast('Threads 앱 설정을 저장했습니다.')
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
          <a href="https://developers.facebook.com/apps/creation/" target="_blank" rel="noreferrer">
            Meta 개발자 앱 만들기 <ExternalLink size={12} />
          </a>
          에서 사용 사례로 'Threads API 액세스'를 골라 앱을 만듭니다.
        </li>
        <li>Threads 사용 사례 › 권한에서 threads_basic·threads_content_publish·threads_manage_insights를 추가합니다.</li>
        <li>Threads 사용 사례 › 설정에 위 주소 세 개를 넣고, 같은 화면의 Threads 앱 ID와 Threads 앱 시크릿을 아래에 붙여 넣습니다.</li>
        <li>
          앱 역할 › 역할에서 연결할 Threads 계정을 'Threads 테스터'로 추가하고, 그 계정의 Threads 설정 › 계정 › 웹사이트 권한에서 초대를 수락합니다. 앱 심사를
          받기 전에는 테스터 계정만 연결할 수 있습니다.
        </li>
      </ol>
      <Field label="Threads 앱 ID" htmlFor="threads-app-id">
        <input
          id="threads-app-id"
          className="input mono"
          autoComplete="off"
          spellCheck={false}
          inputMode="numeric"
          placeholder="1234567890123456"
          value={appId}
          onChange={(event) => setAppId(event.target.value)}
        />
      </Field>
      <Field label="Threads 앱 시크릿" htmlFor="threads-app-secret" hint="암호화해서 저장하고 화면에 다시 보여 주지 않습니다.">
        <input
          id="threads-app-secret"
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
        {busy ? '저장 중…' : 'Threads 앱 설정 저장'}
      </button>
    </form>
  )
}
