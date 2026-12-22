// 인박스: 여러 계정의 댓글·멘션·답글·메시지를 한곳에서 읽고 답장한다.

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  Archive, ArchiveRestore, ArrowLeft, AtSign, CircleHelp, Frown, Inbox as InboxIcon, Info, Mail, MailOpen, MessageCircle, Plug,
  Reply, Send, Smile, Sparkles,
} from 'lucide-react'
import type { ID, InboxItem, InboxKind, InboxList, InboxStatus } from '../../server/types.ts'
import {
  INBOX_KIND_LABELS, INBOX_STATUS_LABELS, NETWORKS, accountOf, countChars, dateTimeLabel, metricAccounts, num, qs, relativeTime, request, useApi, useBrand,
} from '../lib.ts'
import { toast } from '../toast.ts'
import { AccountChip, AccountSelect, Avatar, Empty, ExternalLink, PageHead, Pending, Spinner, Tabs } from '../ui.tsx'
import './Inbox.css'

const STATUS_ORDER: InboxStatus[] = ['new', 'read', 'replied', 'archived']
const KIND_ORDER: InboxKind[] = ['comment', 'mention', 'reply', 'message']

const KIND_ICON: Record<InboxKind, ReactNode> = {
  comment: <MessageCircle />,
  mention: <AtSign />,
  reply: <Reply />,
  message: <Mail />,
}

const EMPTY_TEXT: Record<InboxStatus, string> = {
  new: '새로 들어온 댓글·멘션이 없습니다',
  read: '읽은 항목이 없습니다',
  replied: '답장한 항목이 없습니다',
  archived: '보관한 항목이 없습니다',
}

function cls(...names: (string | false | null | undefined)[]) {
  return names.filter(Boolean).join(' ')
}

function KindBadge({ kind }: { kind: InboxKind }) {
  return (
    <span className="badge">
      {KIND_ICON[kind]}
      {INBOX_KIND_LABELS[kind]}
    </span>
  )
}

/** 감정 표시. 색만으로 구분하지 않도록 아이콘과 글을 함께 쓴다. 목록에서는 질문·부정만 보인다. */
function SentimentBadge({ sentiment, showPositive }: { sentiment: InboxItem['sentiment']; showPositive?: boolean }) {
  if (sentiment === 'question') {
    return (
      <span className="badge badge-accent">
        <CircleHelp /> 질문
      </span>
    )
  }
  if (sentiment === 'negative') {
    return (
      <span className="badge badge-critical">
        <Frown /> 부정적
      </span>
    )
  }
  if (showPositive && sentiment === 'positive') {
    return (
      <span className="badge badge-good">
        <Smile /> 긍정적
      </span>
    )
  }
  return null
}

export function InboxPage() {
  const { brand } = useBrand()
  const client = useQueryClient()
  const [status, setStatus] = useState<InboxStatus>('new')
  const [account, setAccount] = useState<ID | null>(null)
  const [kind, setKind] = useState<InboxKind | ''>('')
  // 상세는 고른 순간의 항목을 들고 있는다. 읽음 처리로 목록에서 빠져도 계속 보이게 하기 위해서다.
  const [selected, setSelected] = useState<InboxItem | null>(null)
  const [checked, setChecked] = useState<ID[]>([])

  const inbox = useApi<InboxList>(`/brands/${brand.id}/inbox${qs({ status, account, kind })}`)
  const items = inbox.data?.items ?? []
  const current = selected ? (items.find((item) => item.id === selected.id) ?? selected) : null

  // 브랜드나 필터가 바뀌면 고른 것을 비운다.
  useEffect(() => {
    setSelected(null)
    setChecked([])
  }, [brand.id, status, account, kind])

  async function mark(ids: ID[], next: InboxStatus, done?: string) {
    if (ids.length === 0) return
    try {
      const result = await request<{ updated: number }>('POST', '/inbox/mark', { ids, status: next })
      if (done) toast(done.replace('{n}', num(result.updated)))
      setChecked((prev) => prev.filter((id) => !ids.includes(id)))
      setSelected((prev) => (prev && ids.includes(prev.id) ? { ...prev, status: next } : prev))
      await client.invalidateQueries()
    } catch (error) {
      toast((error as Error).message, 'error')
    }
  }

  function open(item: InboxItem) {
    setSelected(item)
    if (item.status === 'new') void mark([item.id], 'read')
  }

  const allChecked = items.length > 0 && items.every((item) => checked.includes(item.id))

  if (metricAccounts(brand).length === 0) {
    const manualOnly = brand.accounts.length > 0
    return (
      <>
        <PageHead title="인박스" sub="연결한 계정에 달린 댓글·멘션·메시지를 한곳에서 확인하고 답장합니다." />
        <div className="card">
          <Empty
            icon={<Plug size={22} />}
            title={manualOnly ? '댓글을 모을 계정이 없습니다' : '연결된 계정이 없습니다'}
            action={<Link className="btn btn-primary" to="/connections">{manualOnly ? '계정 연결 보기' : '계정 연결하기'}</Link>}
          >
            {manualOnly
              ? '직접 게시 계정은 올림이 그 SNS에 접속하지 않아 댓글과 멘션을 가져오지 못합니다. 지금은 Bluesky를 자동 게시로 연결하면 볼 수 있습니다.'
              : '계정을 연결하면 댓글과 멘션이 이곳에 모입니다.'}
          </Empty>
        </div>
      </>
    )
  }

  return (
    <>
      <PageHead title="인박스" sub="연결한 계정에 달린 댓글·멘션·메시지를 한곳에서 확인하고 답장합니다." />

      <Tabs
        items={STATUS_ORDER.map((id) => ({ id, label: INBOX_STATUS_LABELS[id], count: inbox.data?.counts[id] }))}
        value={status}
        onChange={setStatus}
      />

      <div className="toolbar">
        <AccountSelect accounts={metricAccounts(brand)} value={account} onChange={setAccount} allLabel="모든 계정" />
        <select className="select inline" value={kind} aria-label="종류" onChange={(event) => setKind(event.target.value as InboxKind | '')}>
          <option value="">모든 종류</option>
          {KIND_ORDER.map((item) => (
            <option key={item} value={item}>{INBOX_KIND_LABELS[item]}</option>
          ))}
        </select>
      </div>

      {!inbox.data ? (
        <Pending error={inbox.error} retry={inbox.refetch} />
      ) : (
        <div className={cls('ib-layout', current && 'has-detail')}>
          <div className="ib-list-col">
            <section className={cls('card ib-list', inbox.isPlaceholderData && 'is-fetching')} aria-label="받은 항목">
              {items.length > 0 && (
                <div className="ib-bulk">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={allChecked}
                      onChange={() => setChecked(allChecked ? [] : items.map((item) => item.id))}
                      aria-label="모두 고르기"
                    />
                    {checked.length > 0 ? `${checked.length}개 선택` : '모두 고르기'}
                  </label>
                  <span className="spacer" />
                  {checked.length > 0 && (
                    <BulkActions
                      status={status}
                      onMark={(next, done) => mark(checked, next, done)}
                      onClear={() => setChecked([])}
                    />
                  )}
                </div>
              )}
              {items.length === 0 ? (
                <Empty icon={<InboxIcon size={22} />} title={EMPTY_TEXT[status]}>
                  {status === 'new' ? '새 댓글이나 멘션이 오면 여기에 표시됩니다.' : undefined}
                </Empty>
              ) : (
                <ul className="ib-items">
                  {items.map((item) => {
                    const name = item.author_name || item.author_handle
                    return (
                      <li key={item.id} className={cls('ib-item', current?.id === item.id && 'on', item.status === 'new' && 'unread')}>
                        <input
                          type="checkbox"
                          className="ib-check"
                          checked={checked.includes(item.id)}
                          aria-label={`${name}의 ${INBOX_KIND_LABELS[item.kind]} 고르기`}
                          onChange={() =>
                            setChecked((prev) => (prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id]))
                          }
                        />
                        <button type="button" className="ib-open" onClick={() => open(item)} aria-current={current?.id === item.id}>
                          <Avatar src={item.author_avatar} name={name} size={36} network={item.network} />
                          <span className="ib-body">
                            <span className="ib-top">
                              {item.status === 'new' && <span className="ib-dot" aria-label="읽지 않음" />}
                              <span className="ib-name">{name}</span>
                              <span className="ib-time">{relativeTime(item.received_at)}</span>
                            </span>
                            <span className="ib-text clamp-2">{item.text}</span>
                            <span className="ib-meta">
                              <KindBadge kind={item.kind} />
                              <SentimentBadge sentiment={item.sentiment} />
                              <span className="ellipsis">→ @{item.handle}</span>
                            </span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          </div>
          <div className="ib-detail-col">
            {current ? (
              <Detail
                key={current.id}
                item={current}
                onBack={() => setSelected(null)}
                onMark={(next, done) => mark([current.id], next, done)}
                onUpdated={(item) => setSelected(item)}
              />
            ) : (
              <div className="card">
                <Empty icon={<MailOpen size={22} />} title="왼쪽 목록에서 항목을 고르세요">
                  고른 댓글·멘션의 원문을 보고 바로 답장할 수 있습니다.
                </Empty>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}

function BulkActions({ status, onMark, onClear }: {
  status: InboxStatus
  onMark: (next: InboxStatus, done: string) => void
  onClear: () => void
}) {
  return (
    <span className="row">
      {status === 'new' && (
        <button type="button" className="btn btn-sm" onClick={() => onMark('read', '{n}개를 읽음으로 표시했습니다.')}>
          <MailOpen size={14} /> 읽음으로
        </button>
      )}
      {status === 'read' && (
        <button type="button" className="btn btn-sm" onClick={() => onMark('new', '{n}개를 읽지 않음으로 표시했습니다.')}>
          <Mail size={14} /> 읽지 않음으로
        </button>
      )}
      {status === 'archived' ? (
        <button type="button" className="btn btn-sm" onClick={() => onMark('read', '{n}개를 보관함에서 꺼냈습니다.')}>
          <ArchiveRestore size={14} /> 보관 해제
        </button>
      ) : (
        <button type="button" className="btn btn-sm" onClick={() => onMark('archived', '{n}개를 보관했습니다.')}>
          <Archive size={14} /> 보관
        </button>
      )}
      <button type="button" className="btn btn-ghost btn-sm" onClick={onClear}>선택 해제</button>
    </span>
  )
}

function Detail({ item, onBack, onMark, onUpdated }: {
  item: InboxItem
  onBack: () => void
  onMark: (next: InboxStatus, done: string) => void
  onUpdated: (item: InboxItem) => void
}) {
  const { brand, state } = useBrand()
  const client = useQueryClient()
  const tz = brand.timezone
  const account = accountOf(brand, item.account_id)
  const demo = account?.mode === 'demo'
  const [reply, setReply] = useState('')
  const [sending, setSending] = useState(false)
  const [drafting, setDrafting] = useState(false)
  const name = item.author_name || item.author_handle
  const limit = NETWORKS[item.network].maxChars
  const count = countChars(item.network, reply)
  const over = count > limit
  // 데모 계정은 기록만 남기고, 실제 계정인데 답장을 못 보내는 네트워크면 막는다.
  const blocked = !item.can_reply && !demo

  async function draftWithAi() {
    setDrafting(true)
    try {
      const result = await request<{ text: string }>('POST', '/ai/reply', { inbox_id: item.id })
      setReply(result.text)
      toast('AI 답장 초안을 넣었습니다. 보내기 전에 내용을 확인해 주세요.')
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setDrafting(false)
    }
  }

  async function send() {
    if (!reply.trim() || over || blocked) return
    setSending(true)
    try {
      const result = await request<InboxItem>('POST', `/inbox/${item.id}/reply`, { text: reply.trim() })
      toast(demo ? '답장을 기록했습니다. 데모 계정이라 실제로 보내지는 않았습니다.' : '답장을 보냈습니다.')
      setReply('')
      onUpdated(result)
      await client.invalidateQueries()
    } catch (error) {
      toast((error as Error).message, 'error')
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="card ib-detail" aria-label="항목 상세">
      <button type="button" className="btn btn-ghost btn-sm ib-back" onClick={onBack}>
        <ArrowLeft size={16} /> 목록으로
      </button>

      <div className="ib-head">
        <Avatar src={item.author_avatar} name={name} size={44} network={item.network} />
        <div className="ib-head-who">
          <strong>{name}</strong>
          <div className="small muted">
            @{item.author_handle} · {dateTimeLabel(item.received_at, tz)}
          </div>
          <div className="row wrap" style={{ marginTop: 6 }}>
            <KindBadge kind={item.kind} />
            <SentimentBadge sentiment={item.sentiment} showPositive />
            {item.status === 'replied' && <span className="badge badge-good"><Reply /> 답장함</span>}
            {item.status === 'archived' && <span className="badge"><Archive /> 보관됨</span>}
          </div>
        </div>
      </div>

      <div className="divider" />

      <div className="ib-section">
        <div className="ib-label">받은 계정</div>
        {account ? (
          <AccountChip account={account} size={32} />
        ) : (
          <span className="small">@{item.handle} · {NETWORKS[item.network].label}</span>
        )}
      </div>

      {(item.post_excerpt || item.post_url) && (
        <div className="ib-section">
          <div className="ib-label">원글</div>
          {item.post_excerpt && <div className="ib-quote">{item.post_excerpt}</div>}
          {item.post_url && !demo && (
            <div className="small" style={{ marginTop: 6 }}>
              <ExternalLink href={item.post_url}>{NETWORKS[item.network].label}에서 원문 보기</ExternalLink>
            </div>
          )}
        </div>
      )}

      <div className="ib-section">
        <div className="ib-label">{INBOX_KIND_LABELS[item.kind]} 내용</div>
        <div className="ib-message">{item.text}</div>
      </div>

      {item.reply_text && (
        <div className="ib-section">
          <div className="ib-label">
            보낸 답장{item.replied_at ? ` · ${dateTimeLabel(item.replied_at, tz)}` : ''}
          </div>
          <div className="ib-replied">{item.reply_text}</div>
        </div>
      )}

      <div className="ib-section ib-reply">
        <div className="ib-label">{item.reply_text ? '답장 더 쓰기' : '답장'}</div>
        {demo && (
          <div className="notice warning" style={{ marginBottom: 8 }}>
            <Info size={16} />
            <span>이 계정은 데모라 답장이 실제로 보내지지 않고 기록만 남습니다.</span>
          </div>
        )}
        {blocked && (
          <div className="notice" style={{ marginBottom: 8 }}>
            <Info size={16} />
            <span>
              {NETWORKS[item.network].label}는 아직 올림에서 답장을 보낼 수 없습니다.
              {item.post_url ? ' 원문 링크에서 직접 답장해 주세요.' : ''}
            </span>
          </div>
        )}
        <textarea
          className="textarea"
          value={reply}
          disabled={blocked}
          placeholder={`@${item.author_handle}님에게 보낼 답장`}
          aria-label="답장 내용"
          onChange={(event) => setReply(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void send()
            }
          }}
        />
        <div className="ib-reply-foot">
          <span className={cls('ib-count', over && 'over')}>
            {num(count)}/{num(limit)}
            {over && ' · 글자 수 초과'}
          </span>
          <span className="spacer" />
          <button
            type="button"
            className="btn btn-sm"
            onClick={draftWithAi}
            disabled={!state.ai.available || drafting || blocked}
            title={state.ai.available ? undefined : `AI · MCP 화면에서 ${state.ai.provider_label} API 키를 넣으면 쓸 수 있습니다.`}
          >
            {drafting ? <Spinner size={14} /> : <Sparkles size={14} />} AI 답장 초안
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={send} disabled={!reply.trim() || over || sending || blocked}>
            {sending ? <Spinner size={14} /> : <Send size={14} />} {demo ? '답장 기록' : '보내기'}
          </button>
        </div>
        {!state.ai.available && (
          <p className="tiny muted" style={{ marginTop: 6 }}>
            AI 답장 초안을 쓰려면 <Link to="/ai">AI · MCP</Link> 화면에서 {state.ai.provider_label} API 키를 넣어 주세요.
          </p>
        )}
      </div>

      <div className="divider" />

      <div className="row wrap">
        {item.status !== 'new' && item.status !== 'archived' && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onMark('new', '읽지 않음으로 표시했습니다.')}>
            <Mail size={14} /> 읽지 않음으로
          </button>
        )}
        {item.status === 'archived' ? (
          <button type="button" className="btn btn-sm" onClick={() => onMark('read', '보관함에서 꺼냈습니다.')}>
            <ArchiveRestore size={14} /> 보관 해제
          </button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => onMark('archived', '보관했습니다.')}>
            <Archive size={14} /> 보관
          </button>
        )}
      </div>
    </section>
  )
}
