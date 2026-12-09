// 소셜 로그인(Threads·Instagram·Facebook 페이지·LinkedIn) 화면 조각:
// 결과 알림, 로그인 시작, 계정 줄의 유지 기한·다시 연결, 연결 창 안내, 관리자용 개발자 앱 설정 카드
import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, ExternalLink, LogIn, ShieldCheck } from 'lucide-react'
import { SOCIAL_NETWORKS, isSocialNetwork } from '../server/networks.ts'
import type { SocialNetwork } from '../server/networks.ts'
import { zonedParts } from '../server/time.ts'
import type { AccountSummary, SocialAppStatus } from '../server/types.ts'
import { ApiError, NETWORKS, dayLabel, request, useAction, useApi, useBrand } from './lib.ts'
import { toast } from './toast.ts'
import { CopyButton, Field, NetworkIcon, confirmDialog } from './ui.tsx'

const DAY = 86_400_000

interface Guide {
  /** 계정 연결 창에 보일 받는 권한 설명 */
  permissions: string
  /** 계정 연결 창의 주의 문장 */
  caution: string
  /** 네트워크 카드 아래 한 줄 */
  note: string
  /** 토큰을 저절로 늘리는지(아니면 끝나기 전에 다시 연결) */
  autoRenew: boolean
  /** 관리자 카드의 개발자 앱 만드는 순서 */
  steps: ReactNode[]
  idPlaceholder: string
}

const GUIDES: Record<SocialNetwork, Guide> = {
  threads: {
    permissions: '프로필 읽기·글 올리기·지표 읽기',
    caution: 'Meta 앱 심사를 받기 전에는 앱에 \'Threads 테스터\'로 초대돼 수락한 계정만 연결할 수 있습니다. 사진은 JPG·PNG, 동영상은 MP4·MOV만 됩니다.',
    note: 'Threads 로그인으로 연결합니다. 글·사진·동영상 게시와 지표를 지원합니다.',
    autoRenew: true,
    idPlaceholder: '1234567890123456',
    steps: [
      <><a href="https://developers.facebook.com/apps/creation/" target="_blank" rel="noreferrer">Meta 개발자 앱 만들기 <ExternalLink size={12} /></a>에서 사용 사례 'Threads API 액세스'로 앱을 만듭니다.</>,
      'Threads 사용 사례 › 권한에서 threads_basic·threads_content_publish·threads_manage_insights를 추가합니다.',
      'Threads 사용 사례 › 설정에 위 주소 세 개를 넣고, 같은 화면의 Threads 앱 ID와 Threads 앱 시크릿을 아래에 붙여 넣습니다.',
      '앱 역할 › 역할에서 연결할 Threads 계정을 \'Threads 테스터\'로 추가하고, 그 계정의 Threads 설정 › 계정 › 웹사이트 권한에서 초대를 수락합니다.',
    ],
  },
  instagram: {
    permissions: '프로필 읽기·글 올리기·지표 읽기',
    caution: 'Instagram 비즈니스·크리에이터(프로페셔널) 계정만 연결됩니다. 앱 심사 전에는 앱 역할이 있거나 테스터로 추가된 계정만 됩니다. 게시물에는 사진(JPG)이나 동영상(릴스)이 꼭 있어야 합니다.',
    note: 'Meta 통합 로그인(또는 Instagram 로그인)으로 프로페셔널 계정을 연결합니다. 사진·릴스·캐러셀 게시와 지표를 지원합니다.',
    autoRenew: true,
    idPlaceholder: '1234567890123456',
    steps: [
      'Instagram 앱에서 설정 › 계정 유형 및 도구 › 프로페셔널 계정으로 전환합니다(비즈니스 또는 크리에이터, 무료). 계정은 공개여야 합니다.',
      <><a href="https://developers.facebook.com/apps/creation/" target="_blank" rel="noreferrer">Meta 개발자 앱</a>의 이용 사례 › Instagram API › 맞춤 설정 › 'API setup with Unified login'에서 구성을 만듭니다. 자산은 Instagram 계정, 권한에는 instagram_basic·instagram_content_publish·instagram_manage_insights를 넣고, 만들어진 구성 ID를 적어 둡니다(앱이 비즈니스 포트폴리오에 연결돼 있어야 이 메뉴가 보입니다).</>,
      "비즈니스용 Facebook 로그인 › 설정의 '유효한 OAuth 리디렉션 URI'에 위 리디렉션 URI를 넣고(붙여 넣은 뒤 Enter로 확정), 앱 설정의 연결 해제 콜백·데이터 삭제 요청 URL에 나머지 두 주소를 넣습니다.",
      "앱 설정 › 기본 설정의 앱 ID·앱 시크릿 코드와 위 구성 ID를 아래에 넣습니다. (예전 'Instagram 로그인' 화면이 있는 앱이면 Instagram 앱 ID·시크릿을 넣고 구성 ID는 비워 둡니다.)",
    ],
  },
  facebook: {
    permissions: '내가 관리하는 페이지 목록 보기·페이지 글 올리기·페이지 반응 읽기',
    caution: 'Facebook 개인 프로필에는 올릴 수 없고, 내가 관리하는 페이지에만 올립니다. Facebook 화면에서 고른 페이지마다 계정이 하나씩 연결됩니다. 앱 심사 전에는 앱 역할이 있는 사람만 연결할 수 있습니다.',
    note: 'Facebook 로그인으로 내가 관리하는 페이지를 연결합니다. 글·링크·사진 게시와 반응 지표를 지원합니다.',
    autoRenew: true,
    idPlaceholder: '1234567890123456',
    steps: [
      <><a href="https://developers.facebook.com/apps/creation/" target="_blank" rel="noreferrer">Meta 개발자 앱 만들기 <ExternalLink size={12} /></a>에서 페이지를 관리하는 사용 사례로 앱을 만들고, 권한에 pages_show_list·pages_read_engagement·pages_manage_posts를 추가합니다.</>,
      "Facebook 로그인 › 설정의 '유효한 OAuth 리디렉션 URI'에 위 리디렉션 URI를, 앱 설정의 연결 해제 콜백·데이터 삭제 요청 URL에 나머지 두 주소를 넣습니다.",
      '앱 설정 › 기본 설정의 앱 ID와 앱 시크릿 코드를 아래에 붙여 넣습니다.',
      '앱 심사 전에는 앱 역할(관리자·개발자·테스터)이 있는 사람이 관리하는 페이지만 연결할 수 있습니다.',
    ],
  },
  linkedin: {
    permissions: '이름·사진 보기·내 이름으로 글 올리기',
    caution: 'LinkedIn 개인 프로필에 올립니다(회사 페이지는 LinkedIn의 별도 승인이 필요해 아직 안 됩니다). LinkedIn은 로그인을 60일만 유지하고 저절로 늘려 주지 않아, 끝나기 전에 다시 연결해야 합니다. 지표는 LinkedIn이 일반 앱에 주지 않아 가져오지 않습니다.',
    note: 'LinkedIn 로그인으로 개인 프로필에 글·링크·사진을 올립니다. 지표는 제공되지 않습니다.',
    autoRenew: false,
    idPlaceholder: '86abcdef123456',
    steps: [
      <><a href="https://www.linkedin.com/developers/apps/new" target="_blank" rel="noreferrer">LinkedIn 개발자 앱 만들기 <ExternalLink size={12} /></a>에서 앱을 만듭니다. 앱에 연결할 LinkedIn 회사 페이지가 하나 필요합니다(없으면 무료로 만들 수 있습니다).</>,
      "앱의 Products 탭에서 'Sign In with LinkedIn using OpenID Connect'와 'Share on LinkedIn'을 추가합니다.",
      "Auth 탭의 'Authorized redirect URLs for your app'에 위 리디렉션 URI를 넣고, 같은 탭의 Client ID와 Primary Client Secret을 아래에 붙여 넣습니다.",
    ],
  },
}

const RESULTS: Record<string, string> = {
  connected: '계정을 연결했습니다.',
  reconnected: '계정을 다시 연결했습니다.',
}

/** 서버가 ?{네트워크}_error=코드 로 돌려보낸 이유(server/social-oauth.ts의 SocialOAuthErrorCode) */
const ERRORS: Record<string, (label: string) => string> = {
  denied: (label) => `${label}에서 허락하지 않아 연결하지 않았습니다.`,
  expired: (label) => `${label} 로그인 시간이 지났거나 다른 창에서 시작한 요청입니다. 다시 시도해 주세요.`,
  mismatch: (label) => `다시 연결하려던 계정과 다른 ${label} 계정으로 로그인했습니다. 그 계정으로 다시 로그인해 주세요.`,
  duplicate: () => '이 브랜드에 같은 이름의 다른 계정(데모 계정 등)이 있습니다. 그 계정을 먼저 지워 주세요.',
  session: () => '시작한 사람과 다른 로그인으로 돌아와 연결하지 않았습니다. 올림 공개 주소로 로그인한 상태에서, 받은 링크가 아니라 계정 연결 화면에서 직접 시작해 주세요.',
  empty: (label) => `${label}에서 연결할 계정을 받지 못했습니다. ${label} 화면에서 계정(페이지)을 골랐는지 확인해 주세요.`,
  not_configured: (label) => `${label} 앱 설정이 없습니다. 관리자에게 설정 › 내 계정에서 ${label} 앱을 등록해 달라고 해 주세요.`,
  failed: (label) => `${label} 연결을 마치지 못했습니다. 앱 ID·시크릿과 리디렉션 URI가 맞는지, 이 계정이 앱 테스터로 초대를 수락했는지 확인해 주세요.`,
}

export const socialGuide = (network: SocialNetwork) => GUIDES[network]

/** 지금 이 올림에서 그 네트워크의 소셜 로그인을 쓸 수 있는지 */
export function useSocialEnabled() {
  const { state } = useBrand()
  // 서버가 이 정보를 보내지 않는 예전 버전이어도(화면만 먼저 바뀐 경우) 멈추지 않게 없으면 꺼진 것으로 본다.
  return (network: string) => isSocialNetwork(network) && !!state.social_login?.[network]?.enabled
}

/** 소셜 로그인에서 돌아온 결과(?{네트워크}=, ?{네트워크}_error=)를 알림으로 보여 주고 주소에서 지운다. */
export function useSocialResult() {
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    const next = new URLSearchParams(params)
    let changed = false
    for (const network of SOCIAL_NETWORKS) {
      const label = NETWORKS[network].label
      const done = params.get(network)
      const error = params.get(`${network}_error`)
      if (done) toast(`${label} ${RESULTS[done] ?? RESULTS.connected}`)
      else if (error) toast((ERRORS[error] ?? ERRORS.failed)(label), 'error')
      if (done || error) {
        next.delete(network)
        next.delete(`${network}_error`)
        changed = true
      }
    }
    if (changed) setParams(next, { replace: true })
  }, [params, setParams])
}

/** 그 네트워크의 로그인 화면으로 보낸다. accountId가 있으면 그 계정을 다시 연결한다. */
export function useSocialLogin(network: string) {
  const start = useAction<{ url: string }>((data) => window.location.assign(data.url))
  return {
    pending: start.isPending,
    begin(input: { brand_id: number; account_id?: number }) {
      start.mutate({ method: 'POST', path: `/${network}/oauth/start`, body: input })
    },
  }
}

/** 소셜 로그인으로 연결한 계정의 유지 기한 한 줄 */
export function SocialAuthLine({ account }: { account: AccountSummary }) {
  const { brand } = useBrand()
  if (!isSocialNetwork(account.network) || account.mode !== 'live') return null
  const label = NETWORKS[account.network].label
  const guide = GUIDES[account.network]
  // 끝나지 않는 토큰(Facebook 페이지, Instagram 통합 로그인). Instagram 로그인 방식 토큰은 60일 기한이 있어,
  // 기한이 없는 Instagram 계정은 Meta 통합 로그인(비즈니스용 Facebook 로그인 구성)으로 연결한 것이다.
  if (account.auth_expires_at === null && account.status !== 'error') {
    const how = account.network === 'instagram' ? 'Meta 통합 로그인(비즈니스용 Facebook 로그인)' : `${label} 로그인`
    return (
      <p className="tiny cn-auth muted">
        <ShieldCheck size={13} /> {how}으로 연결됨 · 만료 없음
      </p>
    )
  }
  const left = account.auth_expires_at === null ? null : Math.ceil((account.auth_expires_at - Date.now()) / DAY)
  const until = account.auth_expires_at === null ? '' : dayLabel(zonedParts(account.auth_expires_at, brand.timezone).date)
  const warn = left === null || left <= (guide.autoRenew ? 7 : 10)
  return (
    <p className={`tiny cn-auth${warn ? ' cn-auth-warn' : ' muted'}`}>
      {warn ? <AlertTriangle size={13} /> : <ShieldCheck size={13} />} {label} 로그인으로 연결됨
      {left === null
        ? ' · 로그인 정보가 없습니다. 다시 연결해 주세요.'
        : left > 0
          ? ` · ${until}까지 유지(${left}일 남음${guide.autoRenew ? ', 올림이 켜져 있으면 저절로 늘어남' : ', 끝나기 전에 다시 연결해 주세요'})`
          : ' · 로그인 유지 기간이 끝났습니다. 다시 연결해 주세요.'}
    </p>
  )
}

/** 계정 줄의 '다시 연결' 버튼. 필요할 때(오류·곧 만료)만 그린다. */
export function SocialReconnectButton({ account, disabled }: { account: AccountSummary; disabled?: boolean }) {
  const { brand } = useBrand()
  const enabled = useSocialEnabled()
  const login = useSocialLogin(account.network)
  if (!isSocialNetwork(account.network) || account.mode !== 'live' || !enabled(account.network)) return null
  const guide = GUIDES[account.network]
  const left = account.auth_expires_at === null ? null : (account.auth_expires_at - Date.now()) / DAY
  const expiring = left !== null && left <= (guide.autoRenew ? 7 : 10)
  if (!(account.status === 'error' || expiring)) return null
  return (
    <button
      className="btn btn-sm"
      disabled={disabled || login.pending}
      onClick={() => login.begin({ brand_id: brand.id, account_id: account.id })}
      title={`${NETWORKS[account.network].label}에서 다시 로그인해 연결을 이어 갑니다`}
    >
      <LogIn size={14} /> {login.pending ? '이동 중…' : '다시 연결'}
    </button>
  )
}

/** 계정 추가 창에서 '실제 연결'을 골랐을 때의 안내 */
export function SocialConnectNotice({ network }: { network: SocialNetwork }) {
  const guide = GUIDES[network]
  const label = NETWORKS[network].label
  return (
    <div className="stack">
      <div className="notice">
        <ShieldCheck size={16} />
        <span>
          {label} 화면으로 넘어가 로그인하고 허락하면 이 화면으로 돌아옵니다. 올림은 비밀번호를 받지 않고 <strong>{guide.permissions}</strong> 권한만 받습니다.
        </span>
      </div>
      <div className="notice warning">
        <AlertTriangle size={16} />
        <span>{guide.caution}</span>
      </div>
    </div>
  )
}

/** 설정 › 내 계정(관리자): 네트워크별 개발자 앱 등록 카드 */
export function SocialAppCards() {
  return (
    <>
      {SOCIAL_NETWORKS.map((network) => (
        <SocialAppCard key={network} network={network} />
      ))}
    </>
  )
}

function SocialAppCard({ network }: { network: SocialNetwork }) {
  const status = useApi<SocialAppStatus>(`/${network}`).data
  const action = useAction()
  const label = NETWORKS[network].label

  const remove = async () => {
    const ok = await confirmDialog({
      title: `${label} 앱 설정을 지울까요?`,
      message: `새 ${label} 계정을 연결할 수 없게 됩니다. 이미 연결한 계정은 토큰이 끝날 때까지 쓸 수 있습니다.`,
      confirmLabel: '설정 지우기',
      danger: true,
    })
    if (ok) action.mutate({ method: 'DELETE', path: `/${network}`, done: `${label} 앱 설정을 지웠습니다.` })
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <NetworkIcon network={network} size={17} /> {label} 연결
          </h3>
          <p className="card-sub">{label} 개발자 앱을 등록하면 사용자들이 계정 연결 화면에서 {label} 로그인으로 실제 계정을 연결하고 글을 올릴 수 있습니다.</p>
        </div>
      </div>
      {status && (
        <details className="st-gap">
          <summary className="small">{status.enabled ? '사용 중' : status.reason}</summary>
          <dl className="st-facts st-gap">
            {status.configured && (
              <>
                <dt>앱 ID</dt>
                <dd className="mono ellipsis">{status.app_id}</dd>
                {status.config_field && (
                  <>
                    <dt>{status.config_field.label}</dt>
                    <dd className="small">{status.config_id ? <span className="mono">{status.config_id}</span> : '없음'}</dd>
                  </>
                )}
                <dt>설정 위치</dt>
                <dd className="small">{status.source === 'env' ? '환경 변수' : '이 화면(시크릿은 암호화해 저장)'}</dd>
              </>
            )}
            <dt>{status.config_id ? '받는 권한(구성에서 정함)' : '받는 권한'}</dt>
            <dd className="mono small">{status.scope.join(', ')}</dd>
          </dl>
          <SocialUrls status={status} />
          {!status.configured && <SocialConfigForm network={network} configField={status.config_field} />}
          {status.configured && status.source === 'settings' && (
            <button type="button" className="btn btn-sm btn-danger" onClick={remove} disabled={action.isPending}>
              설정 지우기
            </button>
          )}
        </details>
      )}
    </section>
  )
}

function SocialUrls({ status }: { status: SocialAppStatus }) {
  const rows: [string, string | null][] = [
    ['리디렉션 URI', status.redirect_uri],
    ['연결 해제 콜백 URL', status.deauthorize_url],
    ['데이터 삭제 요청 URL', status.data_deletion_url],
  ]
  return (
    <div className="st-gap">
      <p className="small muted">개발자 앱 설정에 아래 주소를 그대로 넣습니다.</p>
      {rows
        .filter((row): row is [string, string] => !!row[1])
        .map(([label, url]) => (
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

function SocialConfigForm({ network, configField }: { network: SocialNetwork; configField: SocialAppStatus['config_field'] }) {
  const client = useQueryClient()
  const guide = GUIDES[network]
  const label = NETWORKS[network].label
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')
  const [configId, setConfigId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!appId.trim() || !secret.trim()) return setError('앱 ID와 시크릿을 모두 넣어 주세요.')
    setBusy(true)
    setError('')
    try {
      await request('PUT', `/${network}`, { app_id: appId.trim(), app_secret: secret.trim(), ...(configId.trim() && { config_id: configId.trim() }) })
      setSecret('')
      toast(`${label} 앱 설정을 저장했습니다.`)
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
        {guide.steps.map((step, index) => (
          <li key={index}>{step}</li>
        ))}
      </ol>
      <Field label={`${label} 앱 ID`} htmlFor={`${network}-app-id`}>
        <input
          id={`${network}-app-id`}
          className="input mono"
          autoComplete="off"
          spellCheck={false}
          placeholder={guide.idPlaceholder}
          value={appId}
          onChange={(event) => setAppId(event.target.value)}
        />
      </Field>
      <Field label={`${label} 앱 시크릿`} htmlFor={`${network}-app-secret`} hint="암호화해서 저장하고 화면에 다시 보여 주지 않습니다.">
        <input
          id={`${network}-app-secret`}
          className="input mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
        />
      </Field>
      {configField && (
        <Field label={`${configField.label} (선택)`} htmlFor={`${network}-config-id`} hint={configField.hint}>
          <input
            id={`${network}-config-id`}
            className="input mono"
            autoComplete="off"
            spellCheck={false}
            inputMode="numeric"
            value={configId}
            onChange={(event) => setConfigId(event.target.value)}
          />
        </Field>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>
        {busy ? '저장 중…' : `${label} 앱 설정 저장`}
      </button>
    </form>
  )
}
