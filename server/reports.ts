// 리포트: 만든 순간의 숫자를 그대로 저장해 두고, 나중에 열어도 같은 내용을 보여 준다.

import { reportSummary } from './ai.ts'
import { accountAnalytics, brandOverviewCore, listPosts } from './analytics.ts'
import { AppError, accountOfBrand, getBrand, hasMetrics, logActivity, metricAccounts, parseJson } from './domain.ts'
import type { Ctx } from './domain.ts'
import { daysBetween, isDateStr } from './time.ts'
import type { Insight, ReportData, ReportInput, ReportSummary } from './types.ts'

interface ReportRow {
  id: number
  brand_id: number
  title: string
  from_date: string
  to_date: string
  account_ids: string
  data: string
  has_ai: number
  created_by: string
  created_at: number
}

function toSummary(row: ReportRow): ReportSummary {
  return {
    id: row.id,
    brand_id: row.brand_id,
    title: row.title,
    from: row.from_date,
    to: row.to_date,
    account_ids: parseJson<number[]>(row.account_ids, []),
    created_at: row.created_at,
    created_by: row.created_by,
    has_ai: row.has_ai === 1,
  }
}

export async function createReport(ctx: Ctx, brandId: number, input: ReportInput, actor: string): Promise<ReportSummary> {
  const brand = getBrand(ctx, brandId)
  if (!isDateStr(input.from) || !isDateStr(input.to) || input.from > input.to) throw new AppError(400, '리포트 기간이 올바르지 않습니다.')
  if (daysBetween(input.from, input.to) > 400) throw new AppError(400, '리포트 기간은 400일 이내로 골라 주세요.')
  const title = (input.title ?? '').trim().slice(0, 80) || `${brand.name} 성과 리포트`
  // 직접 게시 계정(네이버 블로그)은 지표가 없어 리포트에서 뺀다.
  const ids = (input.account_ids?.length
    ? [...new Set(input.account_ids)].map((id) => accountOfBrand(ctx, brandId, id))
    : metricAccounts(ctx, brandId)
  ).filter(hasMetrics).map((a) => a.id)
  if (!ids.length) throw new AppError(400, '리포트에 넣을 계정이 없습니다. 지표를 모으는 계정을 먼저 연결해 주세요(네이버 블로그는 지표를 제공하지 않습니다).')
  const range = { from: input.from, to: input.to }

  const core = brandOverviewCore(ctx, brandId, range, ids)
  const base = {
    brand: { id: brand.id, name: brand.name, color: brand.color, timezone: brand.timezone },
    overview: { range: core.range, previous: core.previous, totals: core.totals, accounts: core.accounts, engagement: core.engagement },
    accounts: ids.map((id) => accountAnalytics(ctx, id, range)),
    top_posts: listPosts(ctx, brandId, { from: range.from, to: range.to, sort: 'engagement', limit: 100 }).items.filter((p) => ids.includes(p.account_id)).slice(0, 10),
  }
  let summary: Insight[] | null = null
  if (input.ai_summary) summary = await reportSummary(ctx, { ...base, account_ids: ids })

  const now = Date.now()
  const id = ctx.db.run(
    `INSERT INTO reports (brand_id, title, from_date, to_date, account_ids, data, has_ai, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    brandId, title, range.from, range.to, JSON.stringify(ids), JSON.stringify({ ...base, ai_summary: summary }), summary ? 1 : 0, actor, now,
  ).lastId
  logActivity(ctx, actor, '리포트 생성', `${title} (${range.from} ~ ${range.to})`, brandId)
  return toSummary(ctx.db.get<ReportRow>('SELECT * FROM reports WHERE id = ?', id) as ReportRow)
}

export function listReports(ctx: Ctx, brandId: number): ReportSummary[] {
  getBrand(ctx, brandId)
  return ctx.db.all<ReportRow>('SELECT * FROM reports WHERE brand_id = ? ORDER BY created_at DESC', brandId).map(toSummary)
}

export function getReport(ctx: Ctx, id: number): ReportData {
  const row = ctx.db.get<ReportRow>('SELECT * FROM reports WHERE id = ?', id)
  if (!row) throw new AppError(404, `리포트(${id})를 찾을 수 없습니다.`)
  const data = parseJson<Omit<ReportData, 'report'>>(row.data, null as unknown as Omit<ReportData, 'report'>)
  if (!data) throw new AppError(500, '리포트 데이터가 손상되었습니다.')
  return { report: toSummary(row), ...data }
}

export function deleteReport(ctx: Ctx, id: number, actor: string) {
  const row = ctx.db.get<ReportRow>('SELECT * FROM reports WHERE id = ?', id)
  if (!row) throw new AppError(404, `리포트(${id})를 찾을 수 없습니다.`)
  ctx.db.run('DELETE FROM reports WHERE id = ?', id)
  logActivity(ctx, actor, '리포트 삭제', row.title, row.brand_id)
}

export function reportBrandId(ctx: Ctx, id: number): number {
  const brandId = ctx.db.value<number>('SELECT brand_id FROM reports WHERE id = ?', id)
  if (!brandId) throw new AppError(404, `리포트(${id})를 찾을 수 없습니다.`)
  return brandId
}
