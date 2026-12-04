// 스마트 링크(링크 인 바이오): 브랜드마다 공개 페이지 하나와 링크 목록, 조회·클릭 집계.

import { AppError, getBrand, isHttpUrl, logActivity } from './domain.ts'
import type { Ctx } from './domain.ts'
import { todayIn } from './time.ts'
import type { LinkItem, LinkPage, LinkPageInput } from './types.ts'

interface PageRow {
  id: number
  brand_id: number
  slug: string
  title: string
  bio: string
  avatar_url: string
  theme: 'light' | 'dark' | 'brand'
  created_at: number
}

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/
const THEMES = ['light', 'dark', 'brand'] as const

function items(ctx: Ctx, pageId: number): LinkItem[] {
  return ctx.db.all<{ id: number; label: string; url: string; position: number; active: number; clicks: number }>(
    `SELECT i.id, i.label, i.url, i.position, i.active, COALESCE(SUM(e.count), 0) AS clicks FROM link_items i
     LEFT JOIN link_events e ON e.page_id = i.page_id AND e.item_id = i.id
     WHERE i.page_id = ? GROUP BY i.id ORDER BY i.position`,
    pageId,
  ).map((row) => ({ ...row, active: row.active === 1 }))
}

function toPage(ctx: Ctx, row: PageRow): LinkPage {
  return {
    ...row,
    items: items(ctx, row.id),
    public_url: `${ctx.baseUrl}/l/${row.slug}`,
    views: ctx.db.value<number>('SELECT COALESCE(SUM(count), 0) FROM link_events WHERE page_id = ? AND item_id = 0', row.id) ?? 0,
  }
}

export function getLinkPage(ctx: Ctx, brandId: number): LinkPage | null {
  getBrand(ctx, brandId)
  const row = ctx.db.get<PageRow>('SELECT * FROM link_pages WHERE brand_id = ?', brandId)
  return row ? toPage(ctx, row) : null
}

export function linkPageId(ctx: Ctx, brandId: number): number | null {
  return ctx.db.value<number>('SELECT id FROM link_pages WHERE brand_id = ?', brandId) ?? null
}

export function saveLinkPage(ctx: Ctx, brandId: number, input: LinkPageInput, actor: string): LinkPage {
  getBrand(ctx, brandId)
  const slug = (input.slug ?? '').trim().toLowerCase()
  if (!SLUG_PATTERN.test(slug)) throw new AppError(400, '주소는 영문 소문자·숫자·하이픈(-)으로 2~40자여야 하고, 하이픈으로 시작하거나 끝날 수 없습니다.')
  const title = (input.title ?? '').trim()
  if (!title || title.length > 80) throw new AppError(400, '제목은 1~80자로 써 주세요.')
  const bio = (input.bio ?? '').trim().slice(0, 300)
  const avatar = (input.avatar_url ?? '').trim()
  if (avatar && !isHttpUrl(avatar) && !/^\/media\/[a-f0-9]{32}\.(jpg|png|webp|gif)$/.test(avatar)) throw new AppError(400, '프로필 사진 주소는 http(s):// 로 시작해야 합니다.')
  const theme = THEMES.includes(input.theme) ? input.theme : 'light'
  const list = Array.isArray(input.items) ? input.items : []
  if (list.length > 30) throw new AppError(400, '링크는 30개까지 넣을 수 있습니다.')
  for (const item of list) {
    if (!item.label?.trim() || item.label.trim().length > 80) throw new AppError(400, '링크 이름은 1~80자로 써 주세요.')
    if (!isHttpUrl(item.url ?? '')) throw new AppError(400, `링크 주소는 http(s):// 로 시작해야 합니다: ${item.label}`)
  }
  const taken = ctx.db.get<{ brand_id: number }>('SELECT brand_id FROM link_pages WHERE slug = ?', slug)
  if (taken && taken.brand_id !== brandId) throw new AppError(409, `이미 다른 브랜드가 쓰는 주소입니다: ${slug}`)

  ctx.db.tx(() => {
    let page = ctx.db.get<PageRow>('SELECT * FROM link_pages WHERE brand_id = ?', brandId)
    if (page) {
      ctx.db.run('UPDATE link_pages SET slug = ?, title = ?, bio = ?, avatar_url = ?, theme = ? WHERE id = ?', slug, title, bio, avatar, theme, page.id)
    } else {
      const id = ctx.db.run(
        'INSERT INTO link_pages (brand_id, slug, title, bio, avatar_url, theme, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        brandId, slug, title, bio, avatar, theme, Date.now(),
      ).lastId
      page = ctx.db.get<PageRow>('SELECT * FROM link_pages WHERE id = ?', id) as PageRow
    }
    const keep: number[] = []
    list.forEach((item, position) => {
      const existing = item.id ? ctx.db.get<{ id: number }>('SELECT id FROM link_items WHERE id = ? AND page_id = ?', item.id, page.id) : undefined
      if (existing) {
        ctx.db.run('UPDATE link_items SET label = ?, url = ?, position = ?, active = ? WHERE id = ?', item.label.trim(), item.url.trim(), position, item.active !== false, existing.id)
        keep.push(existing.id)
      } else {
        keep.push(ctx.db.run(
          'INSERT INTO link_items (page_id, label, url, position, active) VALUES (?, ?, ?, ?, ?)',
          page.id, item.label.trim(), item.url.trim(), position, item.active !== false,
        ).lastId)
      }
    })
    ctx.db.run(
      `DELETE FROM link_items WHERE page_id = ? ${keep.length ? `AND id NOT IN (${keep.map(() => '?').join(',')})` : ''}`,
      page.id, ...keep,
    )
  })
  logActivity(ctx, actor, '스마트 링크 저장', `/l/${slug}`, brandId)
  return getLinkPage(ctx, brandId) as LinkPage
}

// ───────────── 공개 페이지 ─────────────

function bump(ctx: Ctx, pageId: number, itemId: number, timeZone: string) {
  ctx.db.run(
    `INSERT INTO link_events (page_id, item_id, date, count) VALUES (?, ?, ?, 1)
     ON CONFLICT(page_id, item_id, date) DO UPDATE SET count = count + 1`,
    pageId, itemId, todayIn(timeZone),
  )
}

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|discord/i

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

/** 배경색이 밝으면 글자를 어둡게 */
function isLight(hex: string): boolean {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!match) return false
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(match[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45
}

export function renderPublicPage(ctx: Ctx, slug: string, userAgent: string): string | null {
  const row = ctx.db.get<PageRow>('SELECT * FROM link_pages WHERE slug = ?', slug.toLowerCase())
  if (!row) return null
  const brand = getBrand(ctx, row.brand_id)
  if (!BOT.test(userAgent)) bump(ctx, row.id, 0, brand.timezone)
  const links = items(ctx, row.id).filter((item) => item.active)
  const palette = row.theme === 'dark'
    ? { bg: '#0b0b0b', card: '#191919', text: '#efefef', sub: '#9c9c9c', button: '#222222', border: 'rgba(255,255,255,.12)' }
    : row.theme === 'brand'
      ? isLight(brand.color)
        ? { bg: brand.color, card: 'rgba(255,255,255,.35)', text: '#111111', sub: 'rgba(17,17,17,.7)', button: 'rgba(255,255,255,.55)', border: 'rgba(0,0,0,.12)' }
        : { bg: brand.color, card: 'rgba(255,255,255,.12)', text: '#ffffff', sub: 'rgba(255,255,255,.8)', button: 'rgba(255,255,255,.16)', border: 'rgba(255,255,255,.28)' }
      : { bg: '#f7f7f8', card: '#ffffff', text: '#191919', sub: '#666666', button: '#ffffff', border: 'rgba(11,11,11,.12)' }
  const initial = escape(row.title.trim().slice(0, 1).toUpperCase())
  const avatar = row.avatar_url
    ? `<img class="avatar" src="${escape(row.avatar_url)}" alt="" referrerpolicy="no-referrer">`
    : `<div class="avatar initial">${initial}</div>`
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(row.title)}</title>
<meta name="description" content="${escape(row.bio)}">
<meta property="og:title" content="${escape(row.title)}">
<meta property="og:description" content="${escape(row.bio)}">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:${palette.bg};color:${palette.text};font-family:'Pretendard Variable',Pretendard,system-ui,-apple-system,'Segoe UI',sans-serif;word-break:keep-all}
main{max-width:480px;margin:0 auto;padding:48px 20px 32px;display:flex;flex-direction:column;align-items:center;gap:14px}
.avatar{width:88px;height:88px;border-radius:50%;object-fit:cover;border:2px solid ${palette.border}}
.initial{display:grid;place-items:center;background:${palette.card};font-size:36px;font-weight:800}
h1{margin:6px 0 0;font-size:22px;text-align:center}p.bio{margin:0;color:${palette.sub};text-align:center;line-height:1.6;white-space:pre-wrap}
nav{width:100%;display:flex;flex-direction:column;gap:12px;margin-top:12px}
a.link{display:block;padding:16px 18px;border-radius:14px;background:${palette.button};border:1px solid ${palette.border};color:inherit;text-decoration:none;text-align:center;font-weight:650;transition:transform .12s ease}
a.link:hover{transform:translateY(-1px)}a.link:focus-visible{outline:3px solid ${palette.text};outline-offset:2px}
footer{margin-top:28px;font-size:12px;color:${palette.sub}}
</style>
</head>
<body>
<main>
${avatar}
<h1>${escape(row.title)}</h1>
${row.bio ? `<p class="bio">${escape(row.bio)}</p>` : ''}
<nav>
${links.map((item) => `<a class="link" href="/l/${escape(row.slug)}/go/${item.id}" rel="noopener">${escape(item.label)}</a>`).join('\n')}
</nav>
<footer>올림 스마트 링크</footer>
</main>
</body>
</html>`
}

/** 클릭을 세고 이동할 주소를 돌려준다. */
export function followLink(ctx: Ctx, slug: string, itemId: number, userAgent: string): string | null {
  const row = ctx.db.get<{ id: number; url: string; brand_id: number }>(
    `SELECT i.id, i.url, p.brand_id FROM link_items i JOIN link_pages p ON p.id = i.page_id
     WHERE p.slug = ? AND i.id = ? AND i.active = 1`,
    slug.toLowerCase(), itemId,
  )
  if (!row || !isHttpUrl(row.url)) return null
  const page = ctx.db.value<number>('SELECT id FROM link_pages WHERE slug = ?', slug.toLowerCase()) as number
  if (!BOT.test(userAgent)) bump(ctx, page, row.id, getBrand(ctx, row.brand_id).timezone)
  return row.url
}
