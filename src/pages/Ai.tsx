import { useState } from 'react'
import type { FormEvent } from 'react'
import { AlertTriangle, Bot, CheckCircle2, KeyRound, MessageSquareText, Plus, ShieldCheck, Sparkles, Trash2 } from 'lucide-react'
import type { ActivityRow, AiProvider, AiProviderStatus, AiStatus, ApiKeyRow, McpInfo } from '../../server/types.ts'
import { dateTimeLabel, relativeTime, useAction, useApi, useBrand } from '../lib.ts'
import { CopyButton, Empty, Field, Modal, PageHead, Pending, Tabs, confirmDialog } from '../ui.tsx'
import './Ai.css'

const KEY_PLACEHOLDER = '<발급한 키>'

function claudeCodeCommand(httpUrl: string, key: string): string {
  return `claude mcp add --transport http ollim ${httpUrl} --header "Authorization: Bearer ${key}"`
}

function desktopConfig(info: McpInfo): string {
  return JSON.stringify({ mcpServers: { ollim: { command: info.stdio_command, args: info.stdio_args } } }, null, 2)
}

const EXAMPLES = [
  '지난 30일 인스타그램 성과를 요약하고, 잘된 게시물의 공통점을 알려 줘',
  '다음 주 화요일과 목요일 오후 7시에 신메뉴 홍보 글을 초안으로 만들어 줘',
  '답장 안 한 질문 댓글만 모아서 답장 초안을 보여 줘',
  '경쟁사보다 우리 참여율이 낮은 네트워크가 어디인지 비교해 줘',
  '이번 달 리포트를 만들고 핵심만 세 줄로 정리해 줘',
]

export function AiPage() {
  return (
    <>
      <PageHead
        title="AI · MCP"
        sub="Claude나 Grok으로 글쓰기와 분석을 돕고, MCP로 AI 비서가 올림을 직접 다루게 합니다."
      />
      <div className="ai-layout">
        <AiModelCard />
        <McpCard />
      </div>
      <KeysCard />
      <div className="grid cols-2">
        <ExamplesCard />
        <ActivityCard />
      </div>
    </>
  )
}

// ───────────── 앱 안의 AI: Claude·Grok 고르기와 API 키 ─────────────

function AiModelCard() {
  const { data: status, error, refetch } = useApi<AiStatus>('/ai/status')
  const choose = useAction<AiStatus>()

  const pick = (provider: AiProvider, model?: string) => {
    choose.mutate({
      method: 'PUT',
      path: '/ai/settings',
      body: model ? { provider, model } : { provider },
      done: model ? '모델을 바꿨습니다.' : '쓸 AI를 바꿨습니다.',
    })
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <Sparkles size={17} /> 앱 안의 AI
          </h3>
          <p className="card-sub">올림 화면 안에서 쓰는 AI 기능입니다. 내 API 키를 넣어야 쓸 수 있고, Claude와 Grok 중에서 고릅니다. 쓴 만큼 그 AI 회사에서 내게 요금이 청구됩니다.</p>
        </div>
        {status &&
          (status.available ? (
            <span className="badge badge-good">
              <CheckCircle2 /> {status.model_label}
            </span>
          ) : (
            <span className="badge badge-warning">
              <AlertTriangle /> 키 없음
            </span>
          ))}
      </div>
      {!status ? (
        <Pending error={error} retry={refetch} />
      ) : (
        <div className="stack lg">
          <ul className="ai-uses">
            <li><strong>플래너</strong> 주제만 적으면 계정별 글자 수에 맞춘 문구 초안, 다듬기, 해시태그</li>
            <li><strong>대시보드</strong> 기간 성과를 읽고 잘된 점·주의할 점·제안 정리</li>
            <li><strong>인박스</strong> 댓글·멘션에 브랜드 말투로 답장 초안</li>
            <li><strong>리포트</strong> 리포트 맨 앞에 붙는 요약</li>
          </ul>
          <div role="radiogroup" aria-label="쓸 AI">
            {status.providers.map((provider) => {
              const on = provider.id === status.provider
              return (
                <label key={provider.id} className={`ai-scope${on ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="ai-provider"
                    checked={on}
                    disabled={choose.isPending || (status.provider_locked && !on)}
                    onChange={() => pick(provider.id)}
                  />
                  <span>
                    <strong className="small">
                      {provider.label} <span className="muted">· {provider.vendor}</span>
                    </strong>
                    <span className="tiny muted">
                      {provider.available
                        ? `키 연결됨 · ${provider.model_label}`
                        : provider.key_unreadable
                          ? '저장한 키를 풀 수 없습니다. 키를 다시 넣어 주세요.'
                          : '키 없음'}
                    </span>
                  </span>
                </label>
              )
            })}
            {status.provider_locked && (
              <p className="tiny muted" style={{ marginTop: 8 }}>환경 변수 OLLIM_AI_PROVIDER로 정해 두어 화면에서 바꿀 수 없습니다.</p>
            )}
          </div>
          <ProviderSettings
            key={status.provider}
            provider={status.providers.find((p) => p.id === status.provider)!}
            busy={choose.isPending}
            onModel={(model) => pick(status.provider, model)}
          />
        </div>
      )}
    </section>
  )
}

/** 고른 제공자의 모델과 API 키 */
function ProviderSettings({ provider, busy, onModel }: { provider: AiProviderStatus; busy: boolean; onModel: (model: string) => void }) {
  const [apiKey, setApiKey] = useState('')
  const [formError, setFormError] = useState('')
  const save = useAction(() => setApiKey(''))
  const remove = useAction()
  const canPickModel = provider.models.length > 1 && !provider.model_locked

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const key = apiKey.trim()
    if (!key) return setFormError('API 키를 붙여 넣어 주세요.')
    if (/\s/.test(key)) return setFormError('키 안에 빈칸이 있습니다. 다시 복사해 붙여 넣어 주세요.')
    if (provider.id === 'claude' && !key.startsWith('sk-ant-')) return setFormError('Claude API 키는 보통 sk-ant- 로 시작합니다. 다시 확인해 주세요.')
    setFormError('')
    save.mutate({ method: 'PUT', path: '/ai/key', body: { provider: provider.id, apiKey: key }, done: `${provider.label} API 키를 저장했습니다.` })
  }

  const deleteKey = async () => {
    const ok = await confirmDialog({
      title: `저장한 ${provider.label} API 키를 지울까요?`,
      message: '지우면 이 AI로 문구 초안, 인사이트, 답장 초안, 리포트 요약을 쓸 수 없습니다. MCP 연결은 그대로 쓸 수 있습니다.',
      confirmLabel: '키 지우기',
      danger: true,
    })
    if (ok) remove.mutate({ method: 'DELETE', path: `/ai/key?provider=${provider.id}`, done: `${provider.label} API 키를 지웠습니다.` })
  }

  return (
    <>
      <dl className="ai-facts">
        <dt>모델</dt>
        <dd>
          {canPickModel ? (
            <select className="select" value={provider.model} disabled={busy} aria-label={`${provider.label} 모델`} onChange={(event) => onModel(event.target.value)}>
              {provider.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label} — {model.note}
                </option>
              ))}
            </select>
          ) : (
            <span className="mono">{provider.model}</span>
          )}
          {provider.model_locked && <span className="tiny muted"> (환경 변수로 정함)</span>}
        </dd>
        <dt>키 위치</dt>
        <dd>
          {provider.source === 'env'
            ? `환경 변수 ${provider.key_env} 사용 중`
            : provider.source === 'settings'
              ? provider.key_unreadable
                ? '저장한 키를 풀 수 없습니다'
                : '이 화면에서 저장한 키 사용 중'
              : '아직 키가 없습니다'}
        </dd>
      </dl>
      {provider.source === 'env' ? (
        <div className="notice">
          <ShieldCheck size={16} />
          <span>서버를 실행한 환경의 {provider.key_env}를 쓰고 있습니다. 다른 키로 바꾸려면 환경 변수를 바꾼 뒤 올림을 다시 실행해 주세요.</span>
        </div>
      ) : provider.source === 'settings' && !provider.key_unreadable ? (
        <div className="row wrap">
          <span className="small muted grow">내 키가 암호화되어 저장되어 있습니다. 내 계정의 AI 기능에만 쓰입니다.</span>
          <button className="btn btn-danger btn-sm" onClick={deleteKey} disabled={remove.isPending}>
            <Trash2 size={14} /> 키 지우기
          </button>
        </div>
      ) : (
        <form onSubmit={submit}>
          <Field
            label={`${provider.label} API 키`}
            htmlFor="ai-key"
            error={formError || undefined}
            hint={
              <>
                <a href={provider.console_url} target="_blank" rel="noopener noreferrer">
                  {provider.vendor} 콘솔
                </a>
                에서 만들 수 있습니다. 쓴 만큼 {provider.vendor}에서 요금이 청구됩니다.
              </>
            }
          >
            <div className="row">
              <input
                id="ai-key"
                className="input mono grow"
                type="password"
                autoComplete="off"
                placeholder={provider.key_example}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
              <button className="btn btn-primary" disabled={save.isPending}>
                {save.isPending ? '저장 중…' : '저장'}
              </button>
            </div>
          </Field>
          <p className="tiny muted" style={{ marginTop: 8 }}>키는 내 계정의 AI 기능에만 쓰입니다. 암호화해 저장하고, 화면에 다시 보여 주지 않습니다.</p>
        </form>
      )}
    </>
  )
}

// ───────────── MCP 연결 안내 ─────────────

type ClientTab = 'code' | 'desktop' | 'other'

function McpCard() {
  const { data: info, error, refetch } = useApi<McpInfo>('/mcp-info')
  const [tab, setTab] = useState<ClientTab>('code')
  const local = info ? /\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(info.http_url) : false

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <Bot size={17} /> MCP로 AI 비서 연결
          </h3>
          <p className="card-sub">
            MCP(Model Context Protocol)를 지원하는 AI 비서가 올림의 분석을 읽고, 게시물 초안·예약과 답장을 할 수 있습니다.
          </p>
        </div>
      </div>
      {!info ? (
        <Pending error={error} retry={refetch} />
      ) : (
        <>
          <Tabs<ClientTab>
            items={[
              { id: 'code', label: 'Claude Code' },
              // stdio(Claude Desktop 설정)는 이 PC에서만 쓰는 방식이라 관리자에게만 보인다.
              ...(info.stdio_command ? [{ id: 'desktop' as const, label: 'Claude Desktop' }] : []),
              { id: 'other', label: '다른 MCP 클라이언트' },
            ]}
            value={tab}
            onChange={setTab}
          />
          {tab === 'code' && (
            <div className="stack">
              <p className="small">
                터미널에서 아래 명령을 실행합니다. <strong>{KEY_PLACEHOLDER}</strong> 자리에는 아래 ‘API 키’에서 만든 키를 넣어 주세요.
              </p>
              <pre className="code-block">{claudeCodeCommand(info.http_url, KEY_PLACEHOLDER)}</pre>
              <div>
                <CopyButton text={claudeCodeCommand(info.http_url, KEY_PLACEHOLDER)} label="명령 복사" />
              </div>
              <p className="tiny muted">키를 새로 만들면 키가 들어간 명령을 바로 복사할 수 있습니다.</p>
            </div>
          )}
          {tab === 'desktop' && info.stdio_command && (
            <div className="stack">
              <p className="small">
                Claude Desktop의 설정 › 개발자 › 설정 편집을 눌러 <code className="mono">claude_desktop_config.json</code>에 아래 내용을 넣고 Claude Desktop을 다시
                시작합니다. (Windows 위치: <code className="mono">%APPDATA%\Claude\claude_desktop_config.json</code>)
              </p>
              <pre className="code-block">{desktopConfig(info)}</pre>
              <div>
                <CopyButton text={desktopConfig(info)} label="설정 복사" />
              </div>
              <div className="notice">
                <ShieldCheck size={16} />
                <span>
                  이 방식(stdio)은 이 PC에서 올림 데이터베이스를 직접 열기 때문에 API 키가 필요 없습니다. 이미 다른 MCP 서버가 있다면 <code className="mono">mcpServers</code> 안에{' '}
                  <code className="mono">ollim</code> 항목만 추가해 주세요.
                  {info.demo && ' 지금은 체험 모드라 체험용 데이터를 엽니다.'}
                </span>
              </div>
            </div>
          )}
          {tab === 'other' && (
            <div className="stack">
              <p className="small">Streamable HTTP 방식을 지원하는 MCP 클라이언트에 아래 주소와 헤더를 넣습니다.</p>
              <div className="ai-pair">
                <span className="tiny muted">서버 주소</span>
                <div className="row">
                  <code className="code-block grow">{info.http_url}</code>
                  <CopyButton text={info.http_url} />
                </div>
              </div>
              <div className="ai-pair">
                <span className="tiny muted">헤더</span>
                <div className="row">
                  <code className="code-block grow">Authorization: Bearer {KEY_PLACEHOLDER}</code>
                  <CopyButton text={`Authorization: Bearer ${KEY_PLACEHOLDER}`} />
                </div>
              </div>
            </div>
          )}
          {local && (
            <p className="tiny muted" style={{ marginTop: 10 }}>
              주소가 이 PC(localhost)를 가리키므로 같은 PC에서 실행한 AI 비서만 연결할 수 있습니다.
            </p>
          )}
          <div className="divider" />
          <div className="card-title" style={{ marginBottom: 8 }}>AI 비서가 쓸 수 있는 도구 ({info.tools.length}개)</div>
          <div className="ai-tools">
            {info.tools.map((tool) => (
              <div key={tool.name} className="ai-tool">
                <div className="grow">
                  <div className="small strong">{tool.title}</div>
                  <div className="mono tiny muted">{tool.name}</div>
                </div>
                {tool.scope === 'write' ? <span className="badge badge-accent">쓰기</span> : <span className="badge">읽기</span>}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

// ───────────── API 키 ─────────────

function KeysCard() {
  const { brand } = useBrand()
  const { data: keys, error, refetch, isPlaceholderData } = useApi<ApiKeyRow[]>('/keys')
  const { data: info } = useApi<McpInfo>('/mcp-info')
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<(ApiKeyRow & { key: string }) | null>(null)
  const revoke = useAction()

  const revokeKey = async (key: ApiKeyRow) => {
    const ok = await confirmDialog({
      title: `'${key.name}' 키를 폐기할까요?`,
      message: '이 키를 쓰는 AI 비서와 프로그램은 바로 연결이 끊깁니다. 되돌릴 수 없습니다.',
      confirmLabel: '폐기',
      danger: true,
    })
    if (ok) revoke.mutate({ method: 'DELETE', path: `/keys/${key.id}`, done: '키를 폐기했습니다.' })
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <KeyRound size={17} /> API 키
          </h3>
          <p className="card-sub">HTTP 방식으로 MCP에 연결할 때 씁니다. 키마다 권한을 따로 정할 수 있습니다.</p>
        </div>
        <button className="btn btn-sm btn-primary" onClick={() => setCreating(true)}>
          <Plus size={14} /> 키 만들기
        </button>
      </div>
      {!keys ? (
        <Pending error={error} retry={refetch} />
      ) : keys.length === 0 ? (
        <Empty icon={<KeyRound size={22} />} title="아직 만든 키가 없습니다">
          Claude Code나 다른 MCP 클라이언트를 HTTP로 연결하려면 키를 하나 만들어 주세요.
        </Empty>
      ) : (
        <div className={`table-wrap${isPlaceholderData ? ' is-fetching' : ''}`}>
          <table className="table">
            <thead>
              <tr>
                <th>이름</th>
                <th>키</th>
                <th>권한</th>
                <th>만든 때</th>
                <th>마지막 사용</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {keys.map((key) => (
                <tr key={key.id}>
                  <td className="strong">{key.name}</td>
                  <td className="mono">{key.prefix}…</td>
                  <td>{key.scope === 'write' ? <span className="badge badge-accent">읽기·쓰기</span> : <span className="badge">읽기 전용</span>}</td>
                  <td title={dateTimeLabel(key.created_at, brand.timezone)}>{relativeTime(key.created_at)}</td>
                  <td title={key.last_used_at ? dateTimeLabel(key.last_used_at, brand.timezone) : undefined}>
                    {key.last_used_at ? relativeTime(key.last_used_at) : <span className="faint">사용 기록 없음</span>}
                  </td>
                  <td className="num">
                    <button className="btn btn-ghost btn-sm" onClick={() => revokeKey(key)} disabled={revoke.isPending}>
                      <Trash2 size={14} /> 폐기
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <CreateKeyModal
          onClose={() => setCreating(false)}
          onCreated={(row) => {
            setCreating(false)
            setCreated(row)
          }}
        />
      )}
      {created && <NewKeyModal created={created} httpUrl={info?.http_url ?? null} onClose={() => setCreated(null)} />}
    </section>
  )
}

function CreateKeyModal({ onClose, onCreated }: { onClose: () => void; onCreated: (row: ApiKeyRow & { key: string }) => void }) {
  const [name, setName] = useState('Claude Code')
  const [scope, setScope] = useState<ApiKeyRow['scope']>('write')
  const [error, setError] = useState('')
  const create = useAction<ApiKeyRow & { key: string }>((row) => onCreated(row))

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim()) return setError('키 이름을 적어 주세요. 어디에 쓰는 키인지 알아보기 쉽게 적으면 좋습니다.')
    setError('')
    create.mutate({ method: 'POST', path: '/keys', body: { name: name.trim(), scope } })
  }

  return (
    <Modal
      title="API 키 만들기"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" type="submit" form="ai-create-key" disabled={create.isPending}>
            {create.isPending ? '만드는 중…' : '키 만들기'}
          </button>
        </>
      }
    >
      <form id="ai-create-key" onSubmit={submit}>
        <Field label="이름" htmlFor="ai-key-name" hint="예: Claude Code, 사무실 노트북" error={error || undefined}>
          <input id="ai-key-name" className="input" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
        </Field>
        <div className="field">
          <span className="label">권한</span>
          <label className={`ai-scope${scope === 'read' ? ' on' : ''}`}>
            <input type="radio" name="ai-scope" checked={scope === 'read'} onChange={() => setScope('read')} />
            <span>
              <strong>읽기 전용</strong>
              <span className="tiny muted">분석·게시물·경쟁사·인박스를 조회만 합니다.</span>
            </span>
          </label>
          <label className={`ai-scope${scope === 'write' ? ' on' : ''}`}>
            <input type="radio" name="ai-scope" checked={scope === 'write'} onChange={() => setScope('write')} />
            <span>
              <strong>읽기·쓰기</strong>
              <span className="tiny muted">조회에 더해 게시물 초안·예약·수정, 댓글 답장, 경쟁사 추가, 리포트 만들기까지 합니다.</span>
            </span>
          </label>
        </div>
      </form>
    </Modal>
  )
}

function NewKeyModal({ created, httpUrl, onClose }: { created: ApiKeyRow & { key: string }; httpUrl: string | null; onClose: () => void }) {
  return (
    <Modal title="키를 만들었습니다" onClose={onClose} footer={<button className="btn btn-primary" onClick={onClose}>복사했습니다</button>}>
      <div className="stack lg">
        <div className="notice warning">
          <AlertTriangle size={16} />
          <span>이 창을 닫으면 키를 다시 볼 수 없습니다. 지금 복사해 안전한 곳에 보관해 주세요. 잃어버리면 폐기하고 새로 만들면 됩니다.</span>
        </div>
        <div className="ai-pair">
          <span className="tiny muted">
            ‘{created.name}’ · {created.scope === 'write' ? '읽기·쓰기' : '읽기 전용'}
          </span>
          <div className="row">
            <code className="code-block grow">{created.key}</code>
            <CopyButton text={created.key} label="키 복사" />
          </div>
        </div>
        {httpUrl && (
          <div className="ai-pair">
            <span className="tiny muted">Claude Code에 바로 연결하는 명령</span>
            <pre className="code-block">{claudeCodeCommand(httpUrl, created.key)}</pre>
            <div>
              <CopyButton text={claudeCodeCommand(httpUrl, created.key)} label="명령 복사" />
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

// ───────────── 예시·활동 ─────────────

function ExamplesCard() {
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title row">
            <MessageSquareText size={17} /> 이렇게 부탁해 보세요
          </h3>
          <p className="card-sub">MCP로 연결한 AI 비서에게 그대로 말하면 됩니다.</p>
        </div>
      </div>
      <ul className="ai-examples">
        {EXAMPLES.map((example) => (
          <li key={example}>
            <span className="grow">“{example}”</span>
            <CopyButton text={example} label="복사" className="btn btn-ghost btn-sm" />
          </li>
        ))}
      </ul>
      <p className="tiny muted" style={{ marginTop: 10 }}>
        AI 비서는 즉시 게시처럼 되돌릴 수 없는 일을 하기 전에 확인을 받도록 안내되어 있습니다. 걱정되면 읽기 전용 키를 쓰세요.
      </p>
    </section>
  )
}

function ActivityCard() {
  const { brand } = useBrand()
  const { data: rows, error, refetch, isPlaceholderData } = useApi<ActivityRow[]>('/activity?limit=30', { refetchInterval: 30_000 })

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3 className="card-title">최근 활동</h3>
          <p className="card-sub">사람·AI 비서·예약 게시가 한 일을 시간순으로 보여 줍니다.</p>
        </div>
      </div>
      {!rows ? (
        <Pending error={error} retry={refetch} />
      ) : rows.length === 0 ? (
        <Empty title="아직 기록이 없습니다" />
      ) : (
        <div className={`ai-activity${isPlaceholderData ? ' is-fetching' : ''}`}>
          {rows.map((row) => {
            const byAi = /^(MCP|AI)/.test(row.actor)
            return (
              <div key={row.id} className="ai-activity-row">
                <span className="tiny muted ai-when" title={dateTimeLabel(row.at, brand.timezone)}>{relativeTime(row.at)}</span>
                <div className="grow">
                  <div className="row wrap" style={{ gap: 6 }}>
                    <span className={`badge${byAi ? ' badge-accent' : ''}`}>
                      {byAi && <Bot />}
                      {row.actor}
                    </span>
                    <span className="small strong">{row.action}</span>
                  </div>
                  {row.detail && <p className="tiny muted clamp-2" style={{ marginTop: 2 }}>{row.detail}</p>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
