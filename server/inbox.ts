// 인박스: 여러 계정의 댓글·멘션·메시지를 한곳에서 읽고 답장한다.

import { liveConnector, liveRef } from './connectors/index.ts'
import { ConnectorError } from './connectors/types.ts'
import { AppError, canSeeBrand, excerpt, getAccount, getBrand, logActivity } from './domain.ts'
import type { Ctx } from './domain.ts'
import { NETWORKS, countChars } from './networks.ts'
import type { Network } from './networks.ts'
import type { InboxItem, InboxKind, InboxList, InboxStatus } from './types.ts'

interface InboxRow {
  id: number
  account_id: number
  kind: InboxKind
  external_id: string
  author_handle: string
  author_name: string
  author_avatar: string
  text: string
  post_url: string
  post_excerpt: string
  ref: string
  received_at: number
  status: InboxStatus
  reply_text: string
  replied_at: number | null
  sentiment: InboxItem['sentiment']
  network: Network
  handle: string
  mode: 'demo' | 'live'
}

const STATUSES: InboxStatus[] = ['new', 'read', 'replied', 'archived']
const KINDS: InboxKind[] = ['comment', 'mention', 'reply', 'message']

function toItem(row: InboxRow): InboxItem {
  return {
    id: row.id,
    account_id: row.account_id,
    network: row.network,
    handle: row.handle,
    kind: row.kind,
    author_handle: row.author_handle,
    author_name: row.author_name,
    author_avatar: row.author_avatar,
    text: row.text,
    post_url: row.post_url,
    post_excerpt: row.post_excerpt,
    received_at: row.received_at,
    status: row.status,
    reply_text: row.reply_text,
    replied_at: row.replied_at,
    sentiment: row.sentiment,
    // 데모 계정은 답장이 기록만 남고, 실제 계정은 커넥터가 답장을 지원해야 보낼 수 있다.
    can_reply: row.mode === 'live' && liveConnector(row.network) !== null && !!row.ref,
  }
}

export function listInbox(ctx: Ctx, brandId: number, query: { status?: string; account?: number | null; kind?: string; limit?: number }): InboxList {
  getBrand(ctx, brandId)
  const where = ['a.brand_id = ?']
  const params: (string | number)[] = [brandId]
  if (query.account) {
    where.push('i.account_id = ?')
    params.push(query.account)
  }
  if (query.kind && (KINDS as string[]).includes(query.kind)) {
    where.push('i.kind = ?')
    params.push(query.kind)
  }
  // 탭 숫자는 상태 필터와 상관없이(계정·종류 필터는 적용해) 센다.
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<InboxStatus, number>
  for (const row of ctx.db.all<{ status: InboxStatus; n: number }>(
    `SELECT i.status, COUNT(*) AS n FROM inbox_items i JOIN accounts a ON a.id = i.account_id WHERE ${where.join(' AND ')} GROUP BY i.status`,
    ...params,
  )) counts[row.status] = row.n

  if (query.status && (STATUSES as string[]).includes(query.status)) {
    where.push('i.status = ?')
    params.push(query.status)
  } else {
    where.push("i.status != 'archived'")
  }
  const limit = Math.min(500, Math.max(1, query.limit ?? 200))
  const items = ctx.db.all<InboxRow>(
    `SELECT i.*, a.network, a.handle, a.mode FROM inbox_items i JOIN accounts a ON a.id = i.account_id
     WHERE ${where.join(' AND ')} ORDER BY i.received_at DESC LIMIT ?`,
    ...params, limit,
  ).map(toItem)
  return { counts, items }
}

function getItem(ctx: Ctx, id: number): InboxRow {
  const row = ctx.db.get<InboxRow & { brand_id: number }>(
    'SELECT i.*, a.network, a.handle, a.mode, a.brand_id FROM inbox_items i JOIN accounts a ON a.id = i.account_id WHERE i.id = ?', id,
  )
  // 다른 사용자의 브랜드 항목은 없는 것으로 답한다.
  if (!row || !canSeeBrand(ctx, row.brand_id)) throw new AppError(404, `인박스 항목(${id})을 찾을 수 없습니다.`)
  const { brand_id: _brand, ...item } = row
  return item
}

export function inboxItem(ctx: Ctx, id: number): InboxItem {
  return toItem(getItem(ctx, id))
}

export function inboxBrandId(ctx: Ctx, id: number): number {
  return getAccount(ctx, getItem(ctx, id).account_id).brand_id
}

export async function replyInbox(ctx: Ctx, id: number, rawText: string, actor: string): Promise<InboxItem> {
  const item = getItem(ctx, id)
  const account = getAccount(ctx, item.account_id)
  const text = rawText.trim()
  if (!text) throw new AppError(400, '답장 내용을 넣어 주세요.')
  const info = NETWORKS[account.network]
  if (countChars(account.network, text) > info.maxChars) throw new AppError(400, `${info.label} 답장은 ${info.maxChars}자까지 쓸 수 있습니다.`)
  if (account.mode === 'live') {
    const connector = liveConnector(account.network)
    if (!connector || !item.ref) throw new AppError(400, '이 항목에는 올림에서 답장을 보낼 수 없습니다. 원래 앱에서 답장해 주세요.')
    try {
      await connector.reply(liveRef(ctx, account), item.ref, text)
    } catch (error) {
      throw new AppError(502, error instanceof ConnectorError ? error.message : '답장을 보내지 못했습니다.')
    }
  }
  ctx.db.run("UPDATE inbox_items SET status = 'replied', reply_text = ?, replied_at = ? WHERE id = ?", text, Date.now(), id)
  logActivity(ctx, actor, account.mode === 'live' ? '답장 보냄' : '답장 기록(데모)', `@${item.author_handle}에게: ${excerpt(text)}`, account.brand_id)
  return inboxItem(ctx, id)
}

/** 읽음·안 읽음·보관 표시. 답장한 항목을 '새 항목'으로 되돌리지는 않는다. */
export function markInbox(ctx: Ctx, ids: number[], status: InboxStatus, brandId?: number): number {
  if (!['new', 'read', 'archived'].includes(status)) throw new AppError(400, '바꿀 수 있는 상태는 새 항목·읽음·보관뿐입니다.')
  let updated = 0
  ctx.db.tx(() => {
    for (const id of ids.slice(0, 500)) {
      const row = ctx.db.get<{ status: InboxStatus; brand_id: number }>(
        'SELECT i.status, a.brand_id FROM inbox_items i JOIN accounts a ON a.id = i.account_id WHERE i.id = ?', id,
      )
      // 다른 사용자의 브랜드 항목은 건드리지 않는다.
      if (!row || (brandId && row.brand_id !== brandId) || !canSeeBrand(ctx, row.brand_id)) continue
      // 보관을 풀 때(read로) 답장했던 항목은 '답장함'으로 돌려놓는다.
      const next = status === 'read' && row.status === 'archived' && ctx.db.value<number>('SELECT replied_at FROM inbox_items WHERE id = ?', id)
        ? 'replied'
        : status === 'new' && row.status === 'replied' ? 'replied' : status
      updated += ctx.db.run('UPDATE inbox_items SET status = ? WHERE id = ?', next, id).changes
    }
  })
  return updated
}
