import { useState } from 'react'
import type { FormEvent } from 'react'
import { AlertTriangle, CheckCircle2, Hand, Info, Pause, Play, Plug, RefreshCw, ShieldCheck, Trash2, XCircle } from 'lucide-react'
import type { AccountInput, AccountMode, AccountStatus, AccountSummary } from '../../server/types.ts'
import { BlueskyAuthLine, BlueskyReconnectButton, useBlueskyLogin, useBlueskyResult } from '../bluesky.tsx'
import { SocialAuthLine, SocialConnectNotice, SocialReconnectButton, SocialUpgradeButton, socialGuide, useAutoOpen, useSocialEnabled, useSocialLogin, useSocialResult } from '../social.tsx'
import { canPublishManually, isManualNetwork, isSocialNetwork, normalizeManualHandle } from '../../server/networks.ts'
import { NETWORKS, NETWORK_IDS, dateTimeLabel, normalizeNaverBlogId, num, relativeTime, useAction, useBrand } from '../lib.ts'
import type { Network } from '../lib.ts'
import { AccountChip, Empty, ExternalLink, Field, Modal, NetworkIcon, PageHead, Segmented, confirmDialog } from '../ui.tsx'
import './Connections.css'

/** 지금 이 올림에서 자동 게시로 연결할 수 있는지. 소셜 로그인 네트워크는 관리자가 개발자 앱을 등록하고 https일 때만 된다. */
function useLiveAvailable() {
  const social = useSocialEnabled()
  return (network: Network) => NETWORKS[network].live === 'available' || social(network)
}

/** 직접 게시로 한 번에 올릴 수 있는 것(글자 수, 사진·영상 수) 한 줄 */
function limitsOf(network: Network): string {
  const { maxChars, maxMedia, mediaRequired, kinds } = NETWORKS[network]
  // Facebook처럼 상한이 아주 크면 숫자를 적어도 도움이 되지 않는다. X는 한글을 두 글자로 센다.
  const text = maxChars > 10_000 ? '글' : `글 ${num(maxChars)}자${network === 'x' ? `(한글은 ${num(maxChars / 2)}자)` : ''}`
  const media = mediaRequired === 'video' ? `영상 ${maxMedia}개` : mediaRequired === 'image' || !kinds.includes('video') ? `사진 ${maxMedia}장` : `사진·영상 ${maxMedia}개`
  const required = { none: '', any: ' 사진이나 영상이 꼭 있어야 합니다.', image: ' 사진이 꼭 있어야 합니다.', video: ' 영상이 꼭 있어야 합니다.' }[mediaRequired]
  return `${text}, ${media}까지 올립니다.${required}`
}

export function ConnectionsPage() {
  const { brand } = useBrand()
  const [adding, setAdding] = useState<Network | null>(null)
  const accounts = [...brand.accounts].sort((a, b) => a.id - b.id)
  const autoOpen = useAutoOpen()
  useBlueskyResult()
  useSocialResult()
  const countOf = (network: Network) => accounts.filter((account) => account.network === network).length

  return (
    <>
      <PageHead
        title="계정 연결"
        sub={`'${brand.name}' 브랜드에 소셜 계정을 연결합니다. 연결한 계정은 플래너·분석·인박스에서 함께 다룹니다.`}
      />

      <section className="card">
        <div className="card-head">
          <div>
            <h3 className="card-title">연결된 계정</h3>
            <p className="card-sub">계정 {accounts.length}개</p>
          </div>
        </div>
        {accounts.length === 0 ? (
          <Empty icon={<Plug size={22} />} title="아직 연결한 계정이 없습니다">
            아래에서 네트워크를 골라 첫 계정을 연결해 보세요.
          </Empty>
        ) : (
          <div className="cn-list">
            {accounts.map((account) => (
              <AccountRow key={account.id} account={account} />
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h3 className="card-title">계정 추가</h3>
            <p className="card-sub">연결할 네트워크를 골라 주세요.</p>
          </div>
        </div>
        <div className="cn-networks">
          {NETWORK_IDS.map((network) => {
            const info = NETWORKS[network]
            const count = countOf(network)
            return (
              <button key={network} type="button" className="cn-net" onClick={() => setAdding(network)}>
                <span className="row between">
                  <span className="row">
                    <NetworkIcon network={network} size={32} />
                    <span className="strong">{info.label}</span>
                  </span>
                  {autoOpen(network) ? (
                    <span className="badge badge-good">
                      <CheckCircle2 /> 자동 게시
                    </span>
                  ) : canPublishManually(network) ? (
                    <span className="badge badge-accent">
                      <Hand /> 직접 게시
                    </span>
                  ) : (
                    <span className="badge">데모로 체험</span>
                  )}
                </span>
                <span className="tiny muted cn-note">
                  {autoOpen(network)
                    ? isSocialNetwork(network) ? socialGuide(network).note : info.liveNote
                    : isManualNetwork(network)
                      ? info.liveNote
                      : limitsOf(network)}
                </span>
                {count > 0 && <span className="tiny cn-count">이 브랜드에 {count}개 연결됨</span>}
              </button>
            )
          })}
        </div>
        <div className="notice" style={{ marginTop: 16 }}>
          <Info size={16} />
          <span>
            <strong>자동 게시</strong>는 한 번 로그인해 두면 예약한 시간에 올림이 올립니다. 준비가 끝난 SNS부터 차례로 엽니다.{' '}
            <a href="/guide" target="_blank" rel="noopener noreferrer">
              사용 방법 보기
            </a>
          </span>
        </div>
        <div className="notice" style={{ marginTop: 8 }}>
          <Hand size={16} />
          <span>
            <strong>직접 게시</strong>는 아이디만 적어 두면 됩니다. 예약한 시간이 되면 플래너에 '직접 게시 대기'로 뜨니, 글을 복사하고 사진을 받아 직접 올린 뒤 '게시
            완료'를 눌러 주세요. 올림이 그 SNS에 접속하지 않아 지표와 댓글은 모아 보지 못합니다. <strong>데모 계정</strong>은 연습용이라 실제로 올라가지 않습니다.
          </span>
        </div>
      </section>

      {adding &&
        (isManualNetwork(adding) ? (
          <ManualAccountModal network={adding} onClose={() => setAdding(null)} />
        ) : (
          <AddAccountModal network={adding} onClose={() => setAdding(null)} />
        ))}
    </>
  )
}

function AccountStatusBadge({ status }: { status: AccountStatus }) {
  if (status === 'ok') {
    return (
      <span className="badge badge-good">
        <CheckCircle2 /> 정상
      </span>
    )
  }
  if (status === 'error') {
    return (
      <span className="badge badge-critical">
        <XCircle /> 오류
      </span>
    )
  }
  return (
    <span className="badge">
      <Pause /> 일시정지
    </span>
  )
}

function AccountRow({ account }: { account: AccountSummary }) {
  const { brand } = useBrand()
  const sync = useAction<AccountSummary>()
  const toggle = useAction<AccountSummary>()
  const remove = useAction()
  const busy = sync.isPending || toggle.isPending || remove.isPending
  const info = NETWORKS[account.network]
  const manual = account.mode === 'manual'

  const disconnect = async () => {
    const ok = await confirmDialog({
      title: `@${account.handle} 연결을 해제할까요?`,
      message: '지난 지표와 게시 기록도 함께 지워집니다. 실제 소셜 계정에 이미 올라간 글은 지워지지 않습니다.',
      confirmLabel: '연결 해제',
      danger: true,
    })
    if (ok) remove.mutate({ method: 'DELETE', path: `/accounts/${account.id}`, done: '연결을 해제했습니다.' })
  }

  return (
    <div className="cn-row">
      <div className="cn-who">
        <AccountChip
          account={account}
          sub={account.network === 'naver_blog' ? `blog.naver.com/${account.handle}` : `@${account.handle} · ${info.label}${account.mode === 'live' ? ' · 자동 게시' : ''}`}
        />
        <BlueskyAuthLine account={account} />
        <SocialAuthLine account={account} />
        {account.status === 'error' && account.status_message && (
          <p className="cn-error">
            <AlertTriangle size={14} /> {account.status_message}
          </p>
        )}
        {account.status === 'paused' && (
          <p className="tiny muted">일시정지 중에는 예약 게시{manual ? '를' : '와 지표 수집을'} 하지 않습니다.</p>
        )}
      </div>
      {/* 직접 게시 계정은 지표를 모으지 않아 보여 줄 숫자가 없다. */}
      {!manual && (
        <div className="cn-meta">
          <div>
            <div className="tiny muted">팔로워</div>
            <div className="strong num" style={{ textAlign: 'left' }}>{num(account.followers)}</div>
          </div>
          <div>
            <div className="tiny muted">상태</div>
            <AccountStatusBadge status={account.status} />
          </div>
          <div>
            <div className="tiny muted">마지막 동기화</div>
            <div className="small" title={account.last_synced_at ? dateTimeLabel(account.last_synced_at, brand.timezone) : undefined}>
              {account.last_synced_at ? relativeTime(account.last_synced_at) : '아직 없음'}
            </div>
          </div>
        </div>
      )}
      <div className="cn-actions">
        {(account.mode === 'live' || manual) && (
          <ExternalLink href={account.profile_url} className="small">
            {account.network === 'naver_blog' ? '블로그' : '프로필'}
          </ExternalLink>
        )}
        <BlueskyReconnectButton account={account} disabled={busy} />
        <SocialReconnectButton account={account} disabled={busy} />
        <SocialUpgradeButton account={account} disabled={busy} />
        {!manual && (
          <button
            className="btn btn-sm"
            disabled={busy || account.status === 'paused'}
            onClick={() => sync.mutate({ method: 'POST', path: `/accounts/${account.id}/sync`, done: '지표를 새로 가져왔습니다.' })}
            title="지금 팔로워·게시물 지표를 가져옵니다"
          >
            <RefreshCw size={14} className={sync.isPending ? 'cn-spin' : undefined} /> {sync.isPending ? '가져오는 중…' : '동기화'}
          </button>
        )}
        {account.status === 'paused' ? (
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => toggle.mutate({ method: 'PATCH', path: `/accounts/${account.id}`, body: { status: 'ok' }, done: '다시 시작했습니다.' })}
          >
            <Play size={14} /> 재개
          </button>
        ) : (
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => toggle.mutate({ method: 'PATCH', path: `/accounts/${account.id}`, body: { status: 'paused' }, done: '일시정지했습니다.' })}
          >
            <Pause size={14} /> 일시정지
          </button>
        )}
        <button className="btn btn-sm btn-ghost cn-remove" disabled={busy} onClick={disconnect} title="연결 해제" aria-label={`@${account.handle} 연결 해제`}>
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  )
}

/** 직접 게시 계정(네이버 블로그) 추가: 블로그 아이디만 받는다. 비밀번호 같은 로그인 정보는 받지 않는다. */
function ManualAccountModal({ network, onClose }: { network: Network; onClose: () => void }) {
  const { brand } = useBrand()
  const info = NETWORKS[network]
  const [blogId, setBlogId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState('')
  const add = useAction<AccountSummary>(() => onClose())
  const cleaned = normalizeNaverBlogId(blogId)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!blogId.trim()) return setError('블로그 아이디를 적어 주세요.')
    if (!cleaned) return setError('blog.naver.com/ 뒤의 글자(영문·숫자·_·-)만 적어 주세요.')
    setError('')
    const body: AccountInput = { network, mode: 'manual', handle: cleaned, ...(displayName.trim() && { display_name: displayName.trim() }) }
    add.mutate({ method: 'POST', path: `/brands/${brand.id}/accounts`, body, done: `${info.label}를 추가했습니다.` })
  }

  return (
    <Modal
      title={
        <span className="row">
          <NetworkIcon network={network} size={24} /> {info.label} 추가
        </span>
      }
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" type="submit" form="cn-manual-form" disabled={add.isPending}>
            {add.isPending ? '추가 중…' : '블로그 추가'}
          </button>
        </>
      }
    >
      <form id="cn-manual-form" onSubmit={submit} className="stack lg">
        <div className="notice">
          <Hand size={16} />
          <span>
            네이버 블로그는 <strong>공식 글쓰기 API가 없어</strong> 올림이 네이버에 접속하거나 로그인하지 않습니다. 올림은 글을 예약·정리해 두고, 시각이 되면
            '직접 게시 대기'로 알려 드립니다. 복사 화면에서 제목·본문을 복사해 네이버에 붙여넣고 직접 발행해 주세요.
          </span>
        </div>
        <Field
          label="블로그 아이디"
          htmlFor="cn-naver-id"
          hint={cleaned ? `블로그 주소: blog.naver.com/${cleaned}` : 'blog.naver.com/ 뒤의 글자입니다. 블로그 주소를 그대로 붙여넣어도 됩니다.'}
        >
          <input
            id="cn-naver-id"
            className="input"
            autoComplete="off"
            spellCheck={false}
            placeholder="my_blog"
            value={blogId}
            aria-invalid={!!error}
            onChange={(event) => setBlogId(event.target.value)}
          />
        </Field>
        <Field label="표시 이름 (선택)" htmlFor="cn-naver-name">
          <input id="cn-naver-name" className="input" placeholder={brand.name} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
        </Field>
        <div className="notice warning">
          <AlertTriangle size={16} />
          <span>네이버 비밀번호는 필요하지 않고 넣을 곳도 없습니다. 지표·인박스·경쟁사 비교는 네이버 블로그에서 제공하지 않습니다.</span>
        </div>
        {error && <p className="field-error" role="alert">{error}</p>}
      </form>
    </Modal>
  )
}

function AddAccountModal({ network, onClose }: { network: Network; onClose: () => void }) {
  const { brand, state } = useBrand()
  const info = NETWORKS[network]
  const liveAvailable = useLiveAvailable()(network)
  const autoOpen = useAutoOpen()(network)
  const manualOk = canPublishManually(network)
  const oauth = state.bluesky_oauth
  // 자동 게시가 열린 곳은 자동을, 아직이면 누구나 쓸 수 있는 직접 게시를 먼저 권한다.
  const [mode, setMode] = useState<AccountMode>(autoOpen ? 'live' : manualOk ? 'manual' : liveAvailable ? 'live' : 'demo')
  // Bluesky 실제 연결은 Bluesky 로그인(OAuth)을 먼저 권한다. 쓸 수 없는 주소면 앱 비밀번호만 보인다.
  const [method, setMethod] = useState<'oauth' | 'password'>(network === 'bluesky' && oauth.available ? 'oauth' : 'password')
  const login = useBlueskyLogin()
  const socialLogin = useSocialLogin(network)
  const viaSocial = mode === 'live' && isSocialNetwork(network)
  const viaOAuth = mode === 'live' && method === 'oauth' && !viaSocial
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [appPassword, setAppPassword] = useState('')
  const [service, setService] = useState('https://bsky.social')
  const [error, setError] = useState('')
  const add = useAction<AccountSummary>(() => onClose())

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (viaSocial) {
      setError('')
      return socialLogin.begin({ brand_id: brand.id })
    }
    if (mode === 'manual') {
      const id = normalizeManualHandle(network, handle)
      if (!id) return setError(`${info.label} 아이디나 프로필 주소를 적어 주세요.`)
      setError('')
      const body: AccountInput = { network, mode, handle: id, ...(displayName.trim() && { display_name: displayName.trim() }) }
      return add.mutate({ method: 'POST', path: `/brands/${brand.id}/accounts`, body, done: `${info.label} 계정을 직접 게시로 추가했습니다.` })
    }
    let cleaned = handle.trim().replace(/^@+/, '')
    // Bluesky는 'name'만 적어도 기본 주소(name.bsky.social)로 알아듣게 한다.
    if (network === 'bluesky' && cleaned && !cleaned.includes('.') && !cleaned.startsWith('did:')) cleaned = `${cleaned}.bsky.social`
    if (viaOAuth) {
      // 핸들은 비워도 된다(Bluesky 화면에서 고른다). 서버가 로그인 화면 주소를 주면 그리로 넘어간다.
      setError('')
      return login.begin({ brand_id: brand.id, ...(cleaned && { handle: cleaned }) })
    }
    if (!cleaned) return setError('핸들을 적어 주세요.')
    if (mode === 'live' && !appPassword.trim()) return setError('앱 비밀번호를 적어 주세요.')
    setError('')
    const body: AccountInput =
      mode === 'live'
        ? { network, mode, handle: cleaned, credentials: { appPassword: appPassword.trim(), service: service.trim() || 'https://bsky.social' } }
        : { network, mode, handle: cleaned, ...(displayName.trim() && { display_name: displayName.trim() }) }
    add.mutate({
      method: 'POST',
      path: `/brands/${brand.id}/accounts`,
      body,
      done: mode === 'live' ? `${info.label} 계정을 연결했습니다.` : '데모 계정을 추가했습니다.',
    })
  }

  return (
    <Modal
      title={
        <span className="row">
          <NetworkIcon network={network} size={24} /> {info.label} 계정 추가
        </span>
      }
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" type="submit" form="cn-add-form" disabled={add.isPending || login.pending || socialLogin.pending}>
            {viaSocial
              ? socialLogin.pending ? `${info.label}로 이동 중…` : `${info.label}에서 로그인`
              : viaOAuth
              ? login.pending ? 'Bluesky로 이동 중…' : 'Bluesky에서 로그인'
              : add.isPending ? (mode === 'live' ? '연결 확인 중…' : '추가 중…') : mode === 'live' ? '연결하기' : mode === 'manual' ? '계정 추가' : '데모 계정 추가'}
          </button>
        </>
      }
    >
      <div className="stack lg">
        <Segmented<AccountMode>
          label="연결 방식"
          items={[
            ...(liveAvailable ? [{ id: 'live' as const, label: '자동 게시' }] : []),
            ...(manualOk ? [{ id: 'manual' as const, label: '직접 게시' }] : []),
            { id: 'demo' as const, label: '데모 계정' },
          ]}
          value={mode}
          onChange={(next) => {
            setMode(next)
            setError('')
          }}
        />

        {mode === 'live' && network === 'bluesky' && (
          oauth.available ? (
            <Segmented<'oauth' | 'password'>
              label="로그인 방식"
              items={[
                { id: 'oauth', label: 'Bluesky 로그인 (권장)' },
                { id: 'password', label: '앱 비밀번호' },
              ]}
              value={method}
              onChange={(next) => {
                setMethod(next)
                setError('')
              }}
            />
          ) : (
            <div className="notice">
              <Info size={16} />
              <span>{oauth.reason}</span>
            </div>
          )
        )}

        {/* 공용 Segmented 버튼은 type이 없어 폼 안에 두면 제출된다. 그래서 입력 칸만 폼으로 감싼다. */}
        <form id="cn-add-form" onSubmit={submit}>
        {viaSocial && isSocialNetwork(network) ? (
          <SocialConnectNotice network={network} />
        ) : mode === 'manual' ? (
          <div>
            <Field
              label={`${info.label} 아이디`}
              htmlFor="cn-manual-handle"
              hint={
                handle.trim() && normalizeManualHandle(network, handle)
                  ? `이 계정으로 추가합니다: @${normalizeManualHandle(network, handle)}`
                  : '프로필 주소를 그대로 붙여 넣어도 됩니다.'
              }
            >
              <input
                id="cn-manual-handle"
                className="input"
                autoComplete="off"
                spellCheck={false}
                placeholder="my_brand"
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
              />
            </Field>
            <Field label="표시 이름 (선택)" htmlFor="cn-manual-name">
              <input id="cn-manual-name" className="input" placeholder={brand.name} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
            </Field>
            <div className="notice" style={{ marginTop: 12 }}>
              <Hand size={16} />
              <span>
                예약한 시간이 되면 플래너에 '직접 게시 대기'로 뜹니다. 글을 복사하고 사진을 받아 {info.label}에서 직접 올려 주세요. 비밀번호는 필요하지 않습니다.
              </span>
            </div>
            {!autoOpen && (
              <p className="tiny muted" style={{ marginTop: 10 }}>
                {network === 'x'
                  ? info.liveNote
                  : state.user?.role === 'admin' && isSocialNetwork(network) && state.social_login?.[network]?.reason
                    ? `자동 게시를 쓰려면: ${state.social_login[network].reason}`
                    : '자동 게시는 준비하고 있습니다. 열리면 이 계정을 로그인 한 번으로 바꿀 수 있고, 예약해 둔 글도 이어집니다.'}
              </p>
            )}
          </div>
        ) : viaOAuth ? (
          <div>
            <Field label="핸들 (선택)" htmlFor="cn-handle" hint="적으면 Bluesky 로그인 화면에 미리 채워집니다. 비워 두면 Bluesky 화면에서 계정을 고릅니다.">
              <input
                id="cn-handle"
                className="input"
                autoComplete="off"
                placeholder="name.bsky.social"
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
              />
            </Field>
            <div className="notice" style={{ marginTop: 12 }}>
              <ShieldCheck size={16} />
              <span>
                Bluesky 화면으로 넘어가 로그인하고 허락하면 이 화면으로 돌아옵니다. 올림은 비밀번호를 받지 않고{' '}
                <strong>글 올리기·사진 올리기·알림 읽기</strong> 권한만 받습니다. 글 지우기·팔로우·프로필 바꾸기·DM은 할 수 없습니다.
              </span>
            </div>
            {oauth.mode === 'loopback' && (
              <div className="notice warning" style={{ marginTop: 8 }}>
                <AlertTriangle size={16} />
                <span>
                  이 PC에서 연 올림이라 Bluesky가 로그인을 최대 {oauth.session_days}일만 유지합니다. 끝나기 전에 계정 줄의 '다시 연결'을 눌러 주세요(예약한 글과
                  지표는 그대로 남습니다). 연결은 올림을 켠 이 PC의 브라우저에서 해야 합니다.
                </span>
              </div>
            )}
          </div>
        ) : mode === 'live' ? (
          <div>
            <Field label="핸들" htmlFor="cn-handle" hint="예: name.bsky.social 또는 직접 연결한 도메인 핸들">
              <input
                id="cn-handle"
                className="input"
                autoComplete="off"
                placeholder="name.bsky.social"
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
              />
            </Field>
            <Field
              label="앱 비밀번호"
              htmlFor="cn-app-password"
              hint={
                <>
                  Bluesky 설정 › 개인정보 및 보안 › 앱 비밀번호에서 만들 수 있습니다.{' '}
                  <ExternalLink href="https://bsky.app/settings/app-passwords">앱 비밀번호 만들기</ExternalLink>
                </>
              }
            >
              <input
                id="cn-app-password"
                className="input mono"
                type="password"
                autoComplete="off"
                placeholder="xxxx-xxxx-xxxx-xxxx"
                value={appPassword}
                onChange={(event) => setAppPassword(event.target.value)}
              />
            </Field>
            <div className="notice warning" style={{ marginTop: 12 }}>
              <AlertTriangle size={16} />
              <span>
                로그인 비밀번호를 넣지 마세요. 앱 비밀번호는 언제든 Bluesky에서 폐기할 수 있어 더 안전합니다. 입력한 값은 이 PC의 올림 데이터에 암호화해 저장합니다.
              </span>
            </div>
            <details className="cn-advanced">
              <summary>고급 설정</summary>
              <Field label="서비스 주소" htmlFor="cn-service" hint="직접 운영하는 PDS를 쓰는 경우에만 바꿉니다.">
                <input id="cn-service" className="input" value={service} onChange={(event) => setService(event.target.value)} />
              </Field>
            </details>
          </div>
        ) : (
          <div>
            <Field label="핸들" htmlFor="cn-demo-handle" hint="화면에 보일 계정 이름입니다. 실제로 있는 계정일 필요는 없습니다.">
              <input
                id="cn-demo-handle"
                className="input"
                autoComplete="off"
                placeholder={network === 'bluesky' ? 'name.bsky.social' : 'my_brand'}
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
              />
            </Field>
            <Field label="표시 이름 (선택)" htmlFor="cn-demo-name">
              <input
                id="cn-demo-name"
                className="input"
                placeholder={brand.name}
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </Field>
            <div className="notice" style={{ marginTop: 12 }}>
              <Info size={16} />
              <span>데모 계정에는 가상의 지표가 매일 쌓이고, 예약한 게시물은 실제로 올라가지 않고 올라간 것처럼 기록됩니다.</span>
            </div>
          </div>
        )}
        {error && <p className="field-error" style={{ marginTop: 12 }} role="alert">{error}</p>}
        </form>
      </div>
    </Modal>
  )
}
