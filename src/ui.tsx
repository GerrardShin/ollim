import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import {
  AlertTriangle, Check, CheckCircle2, CircleDashed, Clock, Copy, ExternalLink as ExternalIcon, FileEdit, Hand, Loader2, RefreshCw, X, XCircle,
} from 'lucide-react'
import { siBluesky, siFacebook, siInstagram, siNaver, siPinterest, siThreads, siTiktok, siX, siYoutube } from 'simple-icons'
import type { AccountSummary, ID, PlannedStatus } from '../server/types.ts'
import { NETWORKS, PLANNED_STATUS_LABELS, RANGE_PRESETS, rangeLabel, useRange } from './lib.ts'
import type { Network, RangePreset } from './lib.ts'
import { dismissToast, toast, useToasts } from './toast.ts'

// ───────────── 네트워크 아이콘·아바타 ─────────────

const ICON_PATHS: Partial<Record<Network, string>> = {
  instagram: siInstagram.path,
  facebook: siFacebook.path,
  threads: siThreads.path,
  x: siX.path,
  tiktok: siTiktok.path,
  youtube: siYoutube.path,
  bluesky: siBluesky.path,
  pinterest: siPinterest.path,
  naver_blog: siNaver.path,
}

const DARK_BRANDS = new Set<Network>(['x', 'threads', 'tiktok'])

/** 네트워크 로고 배지(브랜드 색 바탕 + 흰 로고). 차트 색과는 별개다. */
export function NetworkIcon({ network, size = 18, title }: { network: Network; size?: number; title?: string }) {
  const info = NETWORKS[network]
  const path = ICON_PATHS[network]
  return (
    <span
      className={`net-icon${DARK_BRANDS.has(network) ? ' dark-brand' : ''}`}
      style={{ width: size, height: size, background: info.color, fontSize: size * 0.5 }}
      title={title ?? info.label}
      role="img"
      aria-label={title ?? info.label}
    >
      {path ? (
        <svg viewBox="0 0 24 24" width={size * 0.6} height={size * 0.6} fill="currentColor" aria-hidden="true">
          <path d={path} />
        </svg>
      ) : (
        'in'
      )}
    </span>
  )
}

export function Avatar({ src, name, size = 36, network }: { src?: string; name: string; size?: number; network?: Network }) {
  const [failed, setFailed] = useState(false)
  const initial = name.replace(/^@/, '').trim().slice(0, 1).toUpperCase() || '?'
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4 }}>
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} referrerPolicy="no-referrer" /> : initial}
      {network && <NetworkIcon network={network} size={Math.max(14, Math.round(size * 0.42))} />}
    </span>
  )
}

export function DemoBadge() {
  return (
    <span className="badge badge-demo" title="실제 소셜 계정과 연결되지 않은 체험용 계정입니다. 게시해도 실제로 올라가지 않습니다.">
      데모
    </span>
  )
}

export function ManualBadge() {
  return (
    <span className="badge badge-manual" title="공식 글쓰기 API가 없어 올림은 글을 준비만 하고, 붙여넣기와 발행은 사용자가 직접 합니다.">
      직접 게시
    </span>
  )
}

/** 계정 표시: 아바타(+네트워크 배지) · 이름 · @핸들 */
export function AccountChip({ account, sub, size = 36 }: { account: AccountSummary; sub?: ReactNode; size?: number }) {
  return (
    <span className="account-chip">
      <Avatar src={account.avatar_url} name={account.display_name || account.handle} size={size} network={account.network} />
      <span className="who">
        <strong>
          {account.display_name || account.handle} {account.mode === 'demo' && <DemoBadge />}
          {account.mode === 'manual' && <ManualBadge />}
        </strong>
        <span>{sub ?? `@${account.handle} · ${NETWORKS[account.network].label}`}</span>
      </span>
    </span>
  )
}

// ───────────── 페이지 틀 ─────────────

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  )
}

export function Field({ label, hint, error, children, htmlFor }: {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  children: ReactNode
  htmlFor?: string
}) {
  return (
    <div className="field">
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  )
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <strong>{title}</strong>
      {children && <div className="small">{children}</div>}
      {action && <div style={{ marginTop: 8 }}>{action}</div>}
    </div>
  )
}

export function Spinner({ size = 18 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} role="status" aria-label="불러오는 중" />
}

/** 처음 불러오는 중이면 스피너, 실패했으면 이유와 다시 시도 버튼 */
export function Pending({ error, retry }: { error?: { message: string } | null; retry?: () => void }) {
  if (error) {
    return (
      <div className="error-box" role="alert">
        <AlertTriangle size={18} />
        <div className="grow">
          <div className="strong">불러오지 못했습니다</div>
          <div className="small">{error.message}</div>
        </div>
        {retry && (
          <button type="button" className="btn btn-sm" onClick={retry}>
            <RefreshCw size={14} /> 다시 시도
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="row" style={{ justifyContent: 'center', padding: 40 }}>
      <Spinner />
    </div>
  )
}

export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children} <ExternalIcon size={12} style={{ verticalAlign: '-1px' }} />
    </a>
  )
}

// ───────────── 선택 도구 ─────────────

export function Tabs<T extends string>({ items, value, onChange }: {
  items: { id: T; label: ReactNode; count?: number }[]
  value: T
  onChange: (id: T) => void
}) {
  return (
    <div className="tabs" role="tablist">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={item.id === value}
          className={`tab${item.id === value ? ' active' : ''}`}
          onClick={() => onChange(item.id)}
        >
          {item.label}
          {item.count !== undefined && <span className="count">{item.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function Segmented<T extends string>({ items, value, onChange, label }: {
  items: { id: T; label: ReactNode }[]
  value: T
  onChange: (id: T) => void
  label?: string
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {items.map((item) => (
        <button key={item.id} type="button" className={item.id === value ? 'on' : ''} aria-pressed={item.id === value} onClick={() => onChange(item.id)}>
          {item.label}
        </button>
      ))}
    </div>
  )
}

/** 기간 고르기. 모든 페이지가 같은 기간을 함께 쓴다. */
export function RangePicker() {
  const { preset, range, setPreset, setCustom } = useRange()
  return (
    <div className="row wrap">
      <select className="select inline" value={preset} aria-label="기간" onChange={(event) => setPreset(event.target.value as RangePreset)}>
        {RANGE_PRESETS.map((item) => (
          <option key={item.id} value={item.id}>{item.label}</option>
        ))}
      </select>
      {preset === 'custom' ? (
        <>
          <input
            type="date"
            className="input inline"
            aria-label="시작일"
            value={range.from}
            max={range.to}
            onChange={(event) => event.target.value && setCustom(event.target.value, range.to)}
          />
          <span className="muted">~</span>
          <input
            type="date"
            className="input inline"
            aria-label="종료일"
            value={range.to}
            min={range.from}
            onChange={(event) => event.target.value && setCustom(range.from, event.target.value)}
          />
        </>
      ) : (
        <span className="muted small">{rangeLabel(range)}</span>
      )}
    </div>
  )
}

/** 계정 하나 고르기(드롭다운). allLabel을 주면 '전체' 항목(값 null)이 생긴다. */
export function AccountSelect({ accounts, value, onChange, allLabel }: {
  accounts: AccountSummary[]
  value: ID | null
  onChange: (id: ID | null) => void
  allLabel?: string
}) {
  return (
    <select
      className="select inline"
      aria-label="계정"
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}
    >
      {allLabel && <option value="">{allLabel}</option>}
      {accounts.map((account) => (
        <option key={account.id} value={account.id}>
          {NETWORKS[account.network].label} · @{account.handle}
          {account.mode === 'demo' ? ' (데모)' : account.mode === 'manual' ? ' (직접 게시)' : ''}
        </option>
      ))}
    </select>
  )
}

/** 계정 여러 개 고르기(칩) */
export function AccountPicker({ accounts, selected, onChange, disabled }: {
  accounts: AccountSummary[]
  selected: ID[]
  onChange: (ids: ID[]) => void
  disabled?: (account: AccountSummary) => string | null
}) {
  return (
    <div className="row wrap">
      {accounts.map((account) => {
        const on = selected.includes(account.id)
        const reason = disabled?.(account) ?? null
        return (
          <button
            key={account.id}
            type="button"
            className={`chip${on ? ' on' : ''}`}
            aria-pressed={on}
            disabled={!!reason && !on}
            title={reason ?? undefined}
            onClick={() => onChange(on ? selected.filter((id) => id !== account.id) : [...selected, account.id])}
          >
            <NetworkIcon network={account.network} size={20} />@{account.handle}
            {on && <Check size={14} />}
          </button>
        )
      })}
    </div>
  )
}

// ───────────── 상태 표시 ─────────────

const STATUS_STYLE: Record<PlannedStatus, { className: string; icon: ReactNode }> = {
  draft: { className: 'badge', icon: <FileEdit /> },
  scheduled: { className: 'badge badge-accent', icon: <Clock /> },
  publishing: { className: 'badge badge-accent', icon: <Loader2 /> },
  manual: { className: 'badge badge-serious', icon: <Hand /> },
  published: { className: 'badge badge-good', icon: <CheckCircle2 /> },
  partial: { className: 'badge badge-warning', icon: <AlertTriangle /> },
  failed: { className: 'badge badge-critical', icon: <XCircle /> },
}

/** 게시물 상태: 색만으로 구분하지 않도록 늘 아이콘과 글자를 함께 쓴다. */
export function StatusBadge({ status }: { status: PlannedStatus }) {
  const style = STATUS_STYLE[status] ?? { className: 'badge', icon: <CircleDashed /> }
  return (
    <span className={style.className}>
      {style.icon}
      {PLANNED_STATUS_LABELS[status]}
    </span>
  )
}

/**
 * 글을 클립보드에 복사한다. navigator.clipboard를 쓸 수 없으면(http 주소, 권한 거부 등)
 * 보이지 않는 입력칸에 넣고 선택한 뒤 execCommand('copy')로 대신한다. 성공하면 true.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) throw new Error('클립보드 API 없음')
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const active = document.activeElement as HTMLElement | null
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '0'
    area.style.left = '-9999px'
    document.body.appendChild(area)
    area.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    active?.focus?.()
    return ok
  }
}

export function CopyButton({ text, label = '복사', className = 'btn btn-sm' }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        if (await copyText(text)) {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } else {
          toast('복사하지 못했습니다. 직접 선택해 복사해 주세요.', 'error')
        }
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {copied ? '복사됨' : label}
    </button>
  )
}

// ───────────── 모달·확인 창 ─────────────

export function Modal({ title, onClose, children, footer, wide }: {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const downOnBackdrop = useRef(false)
  // 부모가 다시 그려질 때마다 새 onClose가 와도 포커스가 첫 입력칸으로 튀지 않게, 최신 함수만 ref에 담아 둔다.
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const close = (event: KeyboardEvent) => event.key === 'Escape' && closeRef.current()
    window.addEventListener('keydown', close)
    document.body.style.overflow = 'hidden'
    ref.current?.querySelector<HTMLElement>('input, textarea, select, button:not(.modal-close)')?.focus()
    return () => {
      window.removeEventListener('keydown', close)
      document.body.style.overflow = ''
      previous?.focus?.()
    }
  }, [])

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        downOnBackdrop.current = event.target === event.currentTarget
      }}
      onMouseUp={(event) => {
        if (downOnBackdrop.current && event.target === event.currentTarget) closeRef.current()
      }}
    >
      <div ref={ref} className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn btn-ghost btn-icon btn-sm modal-close" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

interface ConfirmOptions {
  title: string
  message?: ReactNode
  confirmLabel?: string
  danger?: boolean
}

let confirmState: (ConfirmOptions & { resolve: (ok: boolean) => void }) | null = null
const confirmListeners = new Set<() => void>()

/** 확인 창을 띄우고 사용자의 선택을 기다린다. <ConfirmHost />가 화면에 있어야 한다. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    confirmState?.resolve(false)
    confirmState = { ...options, resolve }
    confirmListeners.forEach((listener) => listener())
  })
}

function settleConfirm(ok: boolean) {
  confirmState?.resolve(ok)
  confirmState = null
  confirmListeners.forEach((listener) => listener())
}

export function ConfirmHost() {
  const state = useSyncExternalStore(
    (listener) => {
      confirmListeners.add(listener)
      return () => confirmListeners.delete(listener)
    },
    () => confirmState,
  )
  if (!state) return null
  return (
    <Modal
      title={state.title}
      onClose={() => settleConfirm(false)}
      footer={
        <>
          <button type="button" className="btn" onClick={() => settleConfirm(false)}>취소</button>
          <button type="button" className={`btn ${state.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => settleConfirm(true)}>
            {state.confirmLabel ?? '확인'}
          </button>
        </>
      }
    >
      {state.message && <div className="muted">{state.message}</div>}
    </Modal>
  )
}

export function Toasts() {
  const items = useToasts()
  return (
    <div className="toasts" aria-live="polite">
      {items.map((item) => (
        <div key={item.id} className={`toast ${item.tone}`} role={item.tone === 'error' ? 'alert' : 'status'}>
          {item.tone === 'error' ? <AlertTriangle size={16} color="var(--critical-text)" /> : <CheckCircle2 size={16} color="var(--good-text)" />}
          <span>{item.text}</span>
          <button type="button" onClick={() => dismissToast(item.id)} aria-label="알림 닫기">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
