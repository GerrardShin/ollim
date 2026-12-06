import type { Db } from './db.ts'
import { NETWORKS, profileUrl } from './networks.ts'
import type { Network } from './networks.ts'
import type { Secrets } from './secrets.ts'
import type { AccountMode, AccountStatus, AccountSummary, Brand, Competitor } from './types.ts'

/** 사용자에게 그대로 보여 줄 수 있는 오류(한국어 문장 + HTTP 상태) */
export class AppError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** 서버 전체가 함께 쓰는 실행 환경. 웹 서버와 MCP(stdio)가 같은 모양으로 만든다. */
export interface Ctx {
  db: Db
  secrets: Secrets
  demo: boolean
  dataDir: string
  mediaDir: string
  /** 바깥에서 이 서버에 들어오는 주소(스마트 링크·MCP 안내에 쓴다). 예: http://localhost:4400 */
  baseUrl: string
  version: string
}

export interface BrandRow {
  id: number
  name: string
  color: string
  timezone: string
  description: string
  voice: string
  created_at: number
}

export interface AccountRow {
  id: number
  brand_id: number
  network: Network
  mode: AccountMode
  handle: string
  display_name: string
  avatar_url: string
  external_id: string
  credentials: string
  status: AccountStatus
  status_message: string
  followers: number
  last_synced_at: number | null
  created_at: number
  /** 'oauth'면 Bluesky 로그인, 그 밖의 실제 계정은 앱 비밀번호 */
  auth: string
  auth_expires_at: number | null
}

export interface CompetitorRow {
  id: number
  brand_id: number
  network: Network
  handle: string
  display_name: string
  avatar_url: string
  mode: AccountMode
  status: 'ok' | 'error'
  status_message: string
  last_synced_at: number | null
  created_at: number
}

export function toAccountSummary(row: AccountRow): AccountSummary {
  return {
    id: row.id,
    brand_id: row.brand_id,
    network: row.network,
    mode: row.mode,
    handle: row.handle,
    display_name: row.display_name,
    avatar_url: row.avatar_url,
    status: row.status,
    status_message: row.status_message,
    followers: row.followers,
    last_synced_at: row.last_synced_at,
    profile_url: profileUrl(row.network, row.handle),
    auth: row.mode === 'live' ? (row.auth === 'oauth' ? 'oauth' : 'password') : null,
    auth_expires_at: row.mode === 'live' && row.auth === 'oauth' ? row.auth_expires_at ?? null : null,
  }
}

export function toCompetitor(row: CompetitorRow): Competitor {
  return {
    id: row.id,
    brand_id: row.brand_id,
    network: row.network,
    handle: row.handle,
    display_name: row.display_name,
    avatar_url: row.avatar_url,
    mode: row.mode,
    status: row.status,
    status_message: row.status_message,
    last_synced_at: row.last_synced_at,
    profile_url: profileUrl(row.network, row.handle),
  }
}

export function getBrand(ctx: Ctx, id: number): BrandRow {
  const row = ctx.db.get<BrandRow>('SELECT * FROM brands WHERE id = ?', id)
  if (!row) throw new AppError(404, `브랜드(${id})를 찾을 수 없습니다.`)
  return row
}

export function getAccount(ctx: Ctx, id: number): AccountRow {
  const row = ctx.db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id)
  if (!row) throw new AppError(404, `계정(${id})을 찾을 수 없습니다.`)
  return row
}

export function getCompetitor(ctx: Ctx, id: number): CompetitorRow {
  const row = ctx.db.get<CompetitorRow>('SELECT * FROM competitors WHERE id = ?', id)
  if (!row) throw new AppError(404, `경쟁사(${id})를 찾을 수 없습니다.`)
  return row
}

export function brandAccounts(ctx: Ctx, brandId: number): AccountRow[] {
  return ctx.db.all<AccountRow>('SELECT * FROM accounts WHERE brand_id = ? ORDER BY id', brandId)
}

/** 지표(팔로워·게시물 반응)를 모으는 계정인지. 직접 게시 계정(네이버 블로그)은 지표를 제공하지 않아 분석에서 뺀다. */
export function hasMetrics(account: { mode: AccountMode }): boolean {
  return account.mode !== 'manual'
}

/** 분석·리포트·경쟁사 비교에 넣을 브랜드 계정(직접 게시 계정 제외) */
export function metricAccounts(ctx: Ctx, brandId: number): AccountRow[] {
  return brandAccounts(ctx, brandId).filter(hasMetrics)
}

export function toBrand(ctx: Ctx, row: BrandRow): Brand {
  return { ...row, accounts: brandAccounts(ctx, row.id).map(toAccountSummary) }
}

export function listBrands(ctx: Ctx): Brand[] {
  return ctx.db.all<BrandRow>('SELECT * FROM brands ORDER BY id').map((row) => toBrand(ctx, row))
}

/** 계정이 그 브랜드 소속인지 확인하고 돌려준다. */
export function accountOfBrand(ctx: Ctx, brandId: number, accountId: number): AccountRow {
  const row = getAccount(ctx, accountId)
  if (row.brand_id !== brandId) throw new AppError(400, `계정(${accountId})은 이 브랜드의 계정이 아닙니다.`)
  return row
}

export function logActivity(ctx: Ctx, actor: string, action: string, detail = '', brandId: number | null = null) {
  ctx.db.run('INSERT INTO activity (at, actor, action, detail, brand_id) VALUES (?, ?, ?, ?, ?)', Date.now(), actor, action, detail.slice(0, 500), brandId)
  // 기록이 끝없이 쌓이지 않게 최근 2,000건만 남긴다.
  ctx.db.run('DELETE FROM activity WHERE id <= (SELECT id FROM activity ORDER BY id DESC LIMIT 1 OFFSET 2000)')
}

export function networkLabel(network: Network): string {
  return NETWORKS[network].label
}

/** 글 앞부분 미리보기 */
export function excerpt(text: string, max = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/** 양의 정수 ID */
export function toId(value: unknown, what = 'ID'): number {
  const id = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(400, `${what}가 올바르지 않습니다.`)
  return id
}

export function parseJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

/** http(s) 주소인지 확인한다(javascript: 같은 주소를 막는다). */
export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}
