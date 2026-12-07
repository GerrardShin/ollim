import { randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { readFile, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'
import type { PublishMedia } from './connectors/types.ts'
import { AppError } from './domain.ts'
import type { Ctx } from './domain.ts'
import type { MediaItem } from './types.ts'
import { assertStorageQuota } from './users.ts'
import { currentViewer } from './viewer.ts'

export const MAX_UPLOAD = 50 * 1024 * 1024
const MAX_REMOTE = 20 * 1024 * 1024

const TYPES: Record<string, { ext: string; kind: 'image' | 'video' }> = {
  'image/jpeg': { ext: 'jpg', kind: 'image' },
  'image/png': { ext: 'png', kind: 'image' },
  'image/webp': { ext: 'webp', kind: 'image' },
  'image/gif': { ext: 'gif', kind: 'image' },
  'video/mp4': { ext: 'mp4', kind: 'video' },
  'video/quicktime': { ext: 'mov', kind: 'video' },
  'video/webm': { ext: 'webm', kind: 'video' },
}

const MIME_OF_EXT: Record<string, string> = Object.fromEntries(Object.entries(TYPES).map(([mime, t]) => [t.ext, mime]))

/** /media/ 아래 파일 이름 모양. 이 모양이 아니면 파일을 열지 않는다(경로 조작 방지). */
export const MEDIA_FILE = /^[a-f0-9]{32}\.(jpg|png|webp|gif|mp4|mov|webm)$/

export function mimeOfFile(file: string): string {
  return MIME_OF_EXT[file.split('.').pop() ?? ''] ?? 'application/octet-stream'
}

/** 첨부 주소의 형식. 올림에 올린 파일(/media/…)은 확장자로, 바깥 주소는 확장자를 보고 모르면 종류의 대표 형식으로 본다. */
export function mimeOfMedia(url: string, kind: 'image' | 'video'): string {
  const ext = (url.split(/[?#]/)[0].split('.').pop() ?? '').toLowerCase()
  const mime = MIME_OF_EXT[ext === 'jpeg' ? 'jpg' : ext]
  return mime ?? (kind === 'image' ? 'image/jpeg' : 'video/mp4')
}

/** 파일 앞부분을 보고 실제 형식을 확인한다(확장자·헤더만 믿지 않는다). */
function sniff(data: Uint8Array): string | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...data.subarray(start, end))
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png'
  if (ascii(0, 4) === 'GIF8') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) return 'video/webm'
  if (ascii(4, 8) === 'ftyp') return ascii(8, 10) === 'qt' ? 'video/quicktime' : 'video/mp4'
  return null
}

/** 파일을 저장한다. 올린 사용자(viewer)를 함께 남기고, 일반 사용자면 용량 한도를 확인한다. */
export async function storeMedia(ctx: Ctx, data: Uint8Array, name: string): Promise<MediaItem> {
  const mime = sniff(data)
  if (!mime || !TYPES[mime]) throw new AppError(415, 'JPG·PNG·WEBP·GIF 사진이나 MP4·MOV·WEBM 동영상만 올릴 수 있습니다.')
  const viewer = currentViewer()
  await assertStorageQuota(ctx, viewer, data.length)
  const { ext, kind } = TYPES[mime]
  const file = `${randomBytes(16).toString('hex')}.${ext}`
  await writeFile(join(ctx.mediaDir, file), data)
  const safeName = name.replace(/[\r\n\\/]/g, '_').slice(0, 100)
  ctx.db.run(
    'INSERT INTO media (file, name, mime, size, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?)',
    file, safeName, mime, data.length, Date.now(), viewer?.id ?? null,
  )
  return { url: `/media/${file}`, kind, alt: '', name: safeName }
}

/** 요청한 사용자가 올린 파일인지. 다른 사용자가 올린 파일은 내 글에 붙일 수 없다(요청 밖에서는 늘 true). */
export function canUseMedia(ctx: Ctx, url: string): boolean {
  const viewer = currentViewer()
  if (!viewer) return true
  const file = url.replace(/^\/media\//, '')
  return ctx.db.value<number>('SELECT user_id FROM media WHERE file = ?', file) === viewer.id
}

export async function saveUpload(ctx: Ctx, file: File): Promise<MediaItem> {
  if (file.size === 0) throw new AppError(400, '빈 파일입니다.')
  if (file.size > MAX_UPLOAD) throw new AppError(413, '파일은 50MB까지 올릴 수 있습니다.')
  return storeMedia(ctx, new Uint8Array(await file.arrayBuffer()), file.name || 'upload')
}

// ───────────── 외부 주소에서 가져오기(MCP의 media_urls) ─────────────

function privateAddress(ip: string): boolean {
  if (ip.startsWith('::ffff:')) return privateAddress(ip.slice(7))
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  const lower = ip.toLowerCase()
  return lower === '::' || lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8') ||
    lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')
}

/** 내부망·이 PC 주소로 요청하지 못하게 막는다(AI가 받은 지시로 내부 주소를 읽는 일을 막기 위해). */
async function assertPublic(url: URL) {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new AppError(400, 'http(s) 주소만 가져올 수 있습니다.')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((r) => r.address)
  if (addresses.length === 0) throw new AppError(400, `주소를 찾을 수 없습니다: ${url.hostname}`)
  if (addresses.some(privateAddress)) throw new AppError(400, '내부망이나 이 PC의 주소에서는 파일을 가져올 수 없습니다.')
}

export async function importRemoteMedia(ctx: Ctx, address: string): Promise<MediaItem> {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new AppError(400, `올바른 주소가 아닙니다: ${address}`)
  }
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(url)
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) }).catch(() => null)
    if (!response) throw new AppError(502, `파일을 가져오지 못했습니다: ${url.href}`)
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      url = new URL(response.headers.get('location') as string, url)
      continue
    }
    if (!response.ok) throw new AppError(502, `파일을 가져오지 못했습니다(HTTP ${response.status}): ${url.href}`)
    const length = Number(response.headers.get('content-length') ?? 0)
    if (length > MAX_REMOTE) throw new AppError(413, '가져올 파일이 20MB를 넘습니다.')
    const data = new Uint8Array(await response.arrayBuffer())
    if (data.length > MAX_REMOTE) throw new AppError(413, '가져올 파일이 20MB를 넘습니다.')
    return storeMedia(ctx, data, decodeURIComponent(url.pathname.split('/').pop() || 'remote'))
  }
  throw new AppError(502, '주소가 너무 여러 번 다른 곳으로 넘겨집니다.')
}

/** '/media/<파일>' 모양의 이 서버 주소인지 */
export function isLocalMediaUrl(url: string): boolean {
  const match = /^\/media\/([^/?#]+)$/.exec(url)
  return !!match && MEDIA_FILE.test(match[1])
}

/** 게시물에 붙은 미디어 주소가 이 서버 파일이면 그 경로 */
export function mediaPath(ctx: Ctx, url: string): string | null {
  const match = /^\/media\/([^/?#]+)$/.exec(url)
  return match && MEDIA_FILE.test(match[1]) ? join(ctx.mediaDir, match[1]) : null
}

export async function mediaSize(ctx: Ctx, url: string): Promise<number | null> {
  const match = /^\/media\/([^/?#]+)$/.exec(url)
  if (!match) return null
  return ctx.db.value<number>('SELECT size FROM media WHERE file = ?', match[1]) ?? null
}

/** 게시할 때 실제 파일 내용을 읽는다. */
export async function loadForPublish(ctx: Ctx, item: MediaItem): Promise<PublishMedia> {
  let path = mediaPath(ctx, item.url)
  if (!path) {
    const imported = await importRemoteMedia(ctx, item.url)
    path = mediaPath(ctx, imported.url) as string
  }
  const data = await readFile(path).catch(() => null)
  if (!data) throw new AppError(404, `첨부 파일을 찾을 수 없습니다: ${item.url}`)
  const file = path.split(/[\\/]/).pop() as string
  return { kind: item.kind, mime: mimeOfFile(file), data, alt: item.alt, url: `${ctx.baseUrl}/media/${file}` }
}
