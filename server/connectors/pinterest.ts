// Pinterest 커넥터. 사진 핀을 올리고, 프로필과 최근 핀 지표를 받아 온다(Pinterest API v5).
// 로그인 흐름은 social-oauth.ts가 이 파일의 pinterestProvider로 하고, 여기서는 받은 토큰으로 API를 부른다.
//
// 공식 문서: https://developers.pinterest.com/docs/ (명세: github.com/pinterest/api-description v5 openapi.json)
// - 로그인: www.pinterest.com/oauth/ → 코드 → POST /v5/oauth/token(Basic 인증, form). 접근 토큰은 30일,
//   갱신 토큰은 60일(continuous refresh)이고, 갱신할 때마다 접근 토큰과 갱신 토큰을 함께 새로 준다.
//   2025-09-25 이후에 만든 앱은 모두 이 방식이다(그 전 앱은 continuous_refresh=true를 보내야 이 방식이 된다).
// - 공통 흐름(SocialProvider.refresh)은 토큰 문자열 하나만 넘기므로, 접근 토큰·갱신 토큰·끝나는 때·sandbox 여부를
//   한 문자열로 묶어 SocialGrant.token에 저장하고 쓸 때 푼다(packToken·unpackToken).
// - 핀은 보드에 올려야 한다. 계정에 '올림' 보드가 있으면 거기에, 없으면 처음 올릴 때 공개 보드 '올림'을 만들어 올린다.
// - 체험(Trial) 접근 앱은 실제 서비스에 핀을 만들 수 없고(403, code 29) sandbox(api-sandbox.pinterest.com)만 쓴다.
//   sandbox에서 만든 보드·핀은 본인에게만 보인다. sandbox로 쓰려면 앱 ID 칸에 'sandbox:' 를 앞에 붙여 넣거나
//   환경 변수 PINTEREST_SANDBOX=1을 둔 뒤 연결한다. 계정마다 연결할 때의 환경을 토큰 묶음에 적어 두고 그대로 쓴다.

import { splitTitleBody } from '../networks.ts'
import type { PostKind } from '../networks.ts'
import type { AppConfig, SocialGrant, SocialProvider } from '../social-oauth.ts'
import { ConnectorError } from './types.ts'
import type { LiveAccountRef, LiveConnector, PostSnapshot, ProfileSnapshot, PublishInput, PublishMedia } from './types.ts'

const LABEL = 'Pinterest'
const TIMEOUT = 30_000
const DAY = 86_400_000
/** 핀 제목·설명·대체 글·링크 상한(Pinterest API v5 PinCreate 명세) */
export const PINTEREST_TITLE_MAX = 100
export const PINTEREST_DESCRIPTION_MAX = 800
const ALT_MAX = 500
const LINK_MAX = 2048
/** 사진 한 장 상한(Pinterest 도움말: 웹에서 올리는 핀 사진은 20MB까지) */
export const PINTEREST_IMAGE_MAX = 20 * 1024 * 1024
/** image_base64로 보낼 수 있는 형식(API 명세의 content_type) */
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png'])
/** 핀을 올릴 보드 이름. 없으면 처음 올릴 때 만든다. */
export const PINTEREST_BOARD_NAME = '올림'
const SANDBOX_PREFIX = /^sandbox:/i

interface Endpoints {
  authorize: string
  api: string
  sandbox: string
}

const DEFAULT_ENDPOINTS: Endpoints = {
  authorize: 'https://www.pinterest.com/oauth/',
  api: 'https://api.pinterest.com',
  sandbox: 'https://api-sandbox.pinterest.com',
}

let endpoints: Endpoints = DEFAULT_ENDPOINTS

/** 테스트 전용: 진짜 Pinterest 대신 가짜 서버를 쓴다. null이면 되돌린다. 보드 기억도 비운다. */
export function setPinterestTestEndpoints(next: Partial<Endpoints> | null) {
  endpoints = next ? { ...DEFAULT_ENDPOINTS, ...next } : DEFAULT_ENDPOINTS
  boardCache.clear()
}

export class PinterestApiError extends Error {
  status: number
  code: string
  /** 토큰 주소(/v5/oauth/token)에서 온 오류인지. 거기서 받은 401은 사용자 토큰이 아니라 앱 ID·시크릿 문제일 수 있다. */
  tokenEndpoint: boolean
  constructor(status: number, code: string, message: string, tokenEndpoint = false) {
    super(message)
    this.status = status
    this.code = code
    this.tokenEndpoint = tokenEndpoint
  }
}

const TOKEN_PATH = '/v5/oauth/token'

/** 갱신 토큰이 끝났거나 취소됐다고 분명히 말하는 토큰 주소 오류인지(invalid_grant, 또는 갱신 토큰이 무효·만료·취소됐다는 문장) */
export function isRefreshTokenDead(error: unknown): boolean {
  if (!(error instanceof PinterestApiError) || !error.tokenEndpoint) return false
  if (/invalid_grant/i.test(error.code)) return true
  return (error.status === 400 || error.status === 401) &&
    /refresh[ _]?token/i.test(error.message) && /invalid|expired|revoked|not found|no longer valid/i.test(error.message)
}

// ───────────── 토큰 묶음 ─────────────

/** 저장하는 토큰 묶음. a: 접근 토큰, r: 갱신 토큰, ae·re: 끝나는 때(ms), s: sandbox로 연결했으면 1 */
interface PackedToken {
  a: string
  r?: string
  ae?: number
  re?: number
  s?: 1
}

const PACK_PREFIX = 'pinterest.v1.'

export function packToken(token: PackedToken): string {
  return PACK_PREFIX + Buffer.from(JSON.stringify(token), 'utf8').toString('base64url')
}

/** 묶음을 푼다. 묶지 않은 문자열(예전 값·직접 넣은 토큰)이면 접근 토큰 하나로 본다. */
export function unpackToken(value: string): PackedToken {
  if (!value.startsWith(PACK_PREFIX)) return { a: value }
  try {
    const data = JSON.parse(Buffer.from(value.slice(PACK_PREFIX.length), 'base64url').toString('utf8')) as PackedToken
    if (typeof data?.a === 'string' && data.a) return data
  } catch {
    // 아래에서 '로그인 정보가 깨졌다'로 처리한다.
  }
  return { a: '' }
}

/** 갱신을 시작하는 때: 접근 토큰이 끝나기 이만큼 전부터(공통 흐름의 refreshWithin과 짝) */
const REFRESH_MARGIN = 15 * DAY
const REFRESH_WITHIN = 45 * DAY

/**
 * 계정의 '로그인이 끝나는 때'(auth_expires_at). 갱신 토큰이 끝나는 때와 '접근 토큰 끝 + 30일' 중 빠른 쪽이다.
 * 공통 흐름은 이 값보다 REFRESH_WITHIN(45일) 안쪽이면 갱신하므로, 접근 토큰이 끝나기 15일 전부터 갱신을 시도하고,
 * 그사이 올림이 꺼져 있어 접근 토큰이 끝났더라도 갱신 토큰이 살아 있는 동안(60일)은 다시 연결하지 않고 이어 쓴다.
 * 갱신 토큰이 없으면 접근 토큰이 끝나는 때다.
 */
function connectionEnd(token: PackedToken): number {
  const access = token.ae ?? Date.now() + 30 * DAY
  if (!token.r) return access
  return Math.min(token.re ?? access + REFRESH_WITHIN - REFRESH_MARGIN, access + REFRESH_WITHIN - REFRESH_MARGIN)
}

// ───────────── 요청 ─────────────

const baseOf = (sandbox: boolean) => (sandbox ? endpoints.sandbox : endpoints.api)

interface RequestOptions {
  method?: 'GET' | 'POST'
  token?: string
  /** 앱 ID·시크릿(토큰 주소는 Basic 인증) */
  basic?: { id: string; secret: string }
  json?: unknown
  form?: Record<string, string>
  query?: Record<string, string | number | boolean | undefined>
}

async function pinterestRequest(base: string, path: string, options: RequestOptions = {}): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  if (options.basic) headers.authorization = `Basic ${Buffer.from(`${options.basic.id}:${options.basic.secret}`).toString('base64')}`
  let body: BodyInit | undefined
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.json)
  } else if (options.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams(options.form)
  }
  const url = new URL(path, base)
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
  }
  let response: Response
  try {
    response = await fetch(url, { method: options.method ?? (body ? 'POST' : 'GET'), headers, body, signal: AbortSignal.timeout(TIMEOUT) })
  } catch (error) {
    throw new ConnectorError(`Pinterest에 연결하지 못했습니다(${(error as Error).name === 'TimeoutError' ? '시간 초과' : '네트워크 오류'}).`)
  }
  const text = await response.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!response.ok) {
    // API 오류는 { code, message }, 토큰 주소는 { error, error_description }로 올 수 있어 둘 다 읽는다.
    throw new PinterestApiError(
      response.status,
      String(data?.code ?? data?.error ?? ''),
      String(data?.message ?? data?.error_description ?? `HTTP ${response.status}`),
      path === TOKEN_PATH,
    )
  }
  return data
}

/** 체험(Trial) 접근 앱이 실제 서비스에 핀을 만들려 할 때 Pinterest가 주는 오류(403, code 29) */
const isTrialBlocked = (error: PinterestApiError) => error.status === 403 && (error.code === '29' || /trial access/i.test(error.message))
/** 비즈니스 계정이 아닌 사람의 보드·핀을 읽을 승인이 없을 때(2026-09-14 이후 등록한 앱) */
const isPinnerDataDenied = (error: PinterestApiError) => error.status === 403 && /PINNER_DATA_ACCESS_DENIED/i.test(`${error.code} ${error.message}`)

function explain(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error
  if (error instanceof PinterestApiError) {
    if (error.tokenEndpoint) {
      // 토큰 주소의 오류: 갱신 토큰이 끝났다고 분명히 말할 때만 다시 연결이다. 그 밖의 401·400은 앱 설정 문제일 수 있어 계정을 '오류'로 바꾸지 않는다.
      if (isRefreshTokenDead(error)) {
        return new ConnectorError('Pinterest 로그인이 끝났습니다(오래 갱신하지 못했거나 Pinterest에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.', true)
      }
      if (error.status === 401) {
        return new ConnectorError(`Pinterest가 앱 설정(App ID·App secret key)을 받지 않았습니다. 관리자가 설정 › 내 계정에서 값을 확인해 주세요. (${error.message})`)
      }
      if (error.status >= 500) return new ConnectorError(`Pinterest 서버가 응답하지 못했습니다(HTTP ${error.status}). 잠시 뒤에 다시 시도합니다.`)
      return new ConnectorError(`Pinterest 로그인 서버가 요청을 받지 않았습니다: ${error.message}`)
    }
    if (error.status === 401) {
      return new ConnectorError('Pinterest 로그인이 끝났습니다(오래 갱신하지 못했거나 Pinterest에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.', true)
    }
    if (isTrialBlocked(error)) {
      return new ConnectorError(
        'Pinterest 앱이 아직 체험(Trial) 접근이라 실제 Pinterest에 핀을 만들 수 없습니다. Standard 접근 승인을 받거나, 시험만 하려면 sandbox로 연결해 주세요' +
          "(관리자가 앱 ID 앞에 'sandbox:'를 붙여 다시 저장한 뒤 계정을 다시 연결).",
        false, false,
      )
    }
    if (isPinnerDataDenied(error)) {
      return new ConnectorError('Pinterest가 이 계정의 보드·핀을 읽도록 허락하지 않았습니다. Pinterest 비즈니스 계정으로 바꾼 뒤 다시 연결해 주세요.', false, false)
    }
    // 권한 범위(scope)가 모자라다고 분명히 말할 때만 다시 연결이 필요하다. 그 밖의 403(이 보드·핀에 대한 권한, 계정 제한 등)은
    // 다시 연결해도 같으니 계정을 '오류'로 바꾸지 않고 이유만 보여 준다.
    if (error.status === 403 && /scope/i.test(`${error.code} ${error.message}`)) {
      return new ConnectorError(`Pinterest 로그인 때 받은 권한이 모자랍니다. 계정 연결 화면에서 다시 연결하고 모든 권한을 허락해 주세요. (${error.message})`, true)
    }
    if (error.status === 403) return new ConnectorError(`Pinterest가 이 요청을 허락하지 않았습니다: ${error.message}`)
    if (error.status === 429) return new ConnectorError('Pinterest 요청 한도에 걸렸습니다(체험 접근 앱은 하루 1,000번). 잠시 뒤에 다시 시도합니다.')
    if (error.status >= 500) return new ConnectorError(`Pinterest 서버가 응답하지 못했습니다(HTTP ${error.status}). 잠시 뒤에 다시 시도합니다.`)
    return new ConnectorError(`Pinterest가 요청을 받지 않았습니다: ${error.message}`)
  }
  return new ConnectorError(`Pinterest 처리 중 오류가 났습니다: ${(error as Error)?.message ?? error}`)
}

interface Session {
  token: string
  sandbox: boolean
}

async function sessionOf(account: LiveAccountRef): Promise<Session> {
  if (!account.accessToken) throw new ConnectorError('Pinterest 로그인 정보가 없습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
  const packed = unpackToken(await account.accessToken())
  if (!packed.a) throw new ConnectorError('Pinterest 로그인 정보가 깨졌습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
  // 접근 토큰은 끝났지만 갱신 토큰이 살아 있으면(갱신이 잠깐 실패한 경우) 계정을 '오류'로 바꾸지 않고 다음에 다시 시도한다.
  if (packed.ae && packed.ae <= Date.now() && packed.r && (packed.re ?? Infinity) > Date.now()) {
    throw new ConnectorError('Pinterest 접근 토큰이 끝나 새 토큰을 받는 중입니다. 잠시 뒤에 다시 시도합니다.')
  }
  return { token: packed.a, sandbox: packed.s === 1 }
}

// ───────────── 프로필·지표 ─────────────

interface PinterestAccount {
  id?: string
  username?: string
  business_name?: string | null
  profile_image?: string
  follower_count?: number | null
  following_count?: number | null
  pin_count?: number | null
  account_type?: string
}

async function userAccount(session: Session): Promise<PinterestAccount & { username: string }> {
  const data = (await pinterestRequest(baseOf(session.sandbox), '/v5/user_account', { token: session.token })) as PinterestAccount | null
  if (!data?.username) throw new ConnectorError('Pinterest 프로필을 읽지 못했습니다.')
  return data as PinterestAccount & { username: string }
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

function profileOf(account: PinterestAccount & { username: string }, fallbackFollowers = 0): ProfileSnapshot {
  return {
    // 사용자 이름은 바꿀 수 있으므로 숫자 ID를 고유값으로 쓴다(없을 때만 이름).
    externalId: String(account.id || account.username),
    handle: account.username,
    displayName: account.business_name || account.username,
    avatarUrl: account.profile_image ?? '',
    followers: num(account.follower_count) ?? fallbackFollowers,
    following: num(account.following_count) ?? 0,
    postsCount: num(account.pin_count) ?? 0,
  }
}

interface PinterestPin {
  id: string
  created_at?: string
  link?: string | null
  title?: string | null
  description?: string | null
  media?: { media_type?: string; images?: Record<string, { url?: string }>; cover_image_url?: string }
  pin_metrics?: Record<string, Record<string, number> | undefined> | null
}

const KIND: Record<string, PostKind> = { image: 'image', video: 'video', multiple_images: 'carousel', multiple_videos: 'carousel', multiple_mixed: 'carousel' }

export const pinUrl = (id: string) => `https://www.pinterest.com/pin/${encodeURIComponent(id)}/`

/**
 * 핀 하나를 게시물 지표로. 지표는 목록의 pin_metrics(평생 값, 없으면 90일 값)를 쓴다.
 * 핀마다 analytics를 부르면 체험 접근 한도(하루 1,000번)를 금방 쓰므로 부르지 않는다.
 */
function pinSnapshot(pin: PinterestPin): PostSnapshot {
  const kind = KIND[pin.media?.media_type ?? ''] ?? 'image'
  const metrics = pin.pin_metrics?.lifetime_metrics ?? pin.pin_metrics?.['90d'] ?? null
  const metric = (...names: string[]) => {
    for (const name of names) {
      const value = num(metrics?.[name])
      if (value !== null) return value
    }
    return null
  }
  const images = pin.media?.images ?? {}
  const thumbnail = images['600x']?.url ?? images['1200x']?.url ?? images['400x300']?.url ?? images['150x150']?.url ?? pin.media?.cover_image_url ?? ''
  const created = Date.parse(pin.created_at ?? '')
  return {
    externalId: pin.id,
    url: pinUrl(pin.id),
    text: [pin.title, pin.description].filter((part) => part && part.trim()).join('\n'),
    kind,
    thumbnail,
    publishedAt: Number.isFinite(created) ? created : Date.now(),
    likes: metric('reaction', 'total_reactions') ?? 0,
    comments: metric('comment', 'total_comments') ?? 0,
    shares: 0,
    saves: metric('save') ?? 0,
    impressions: metric('impression'),
    reach: null,
    videoViews: kind === 'video' ? metric('video_mrc_view', 'video_start') : null,
    clicks: metric('outbound_click', 'clickthrough') ?? 0,
  }
}

async function recentPins(session: Session): Promise<PinterestPin[]> {
  const base = baseOf(session.sandbox)
  const query = { page_size: 25, pin_filter: 'exclude_repins' }
  try {
    const data = await pinterestRequest(base, '/v5/pins', { token: session.token, query: { ...query, pin_metrics: true } })
    return (data?.items ?? []) as PinterestPin[]
  } catch (error) {
    // 지표를 못 주는 계정·환경(sandbox 등)이면 지표 없이 목록만 다시 받는다. 로그인·한도 문제는 그대로 던진다.
    if (error instanceof PinterestApiError && error.status !== 401 && error.status !== 429 && error.status < 500 && !isPinnerDataDenied(error)) {
      const data = await pinterestRequest(base, '/v5/pins', { token: session.token, query })
      return (data?.items ?? []) as PinterestPin[]
    }
    throw error
  }
}

// ───────────── 보드 ─────────────

/** 계정마다 찾은 보드 번호(한 프로세스 안에서만 기억한다. 다시 켜면 다시 찾는다) */
const boardCache = new Map<string, string>()
const MAX_BOARD_PAGES = 20

const sameName = (a: string, b: string) => a.trim().normalize('NFC').toLowerCase() === b.trim().normalize('NFC').toLowerCase()

async function findBoard(session: Session, name: string): Promise<string | null> {
  let bookmark: string | undefined
  // sandbox의 보드 목록은 빈 쪽에 다음 쪽 표시(bookmark)만 줄 수 있어 표시가 없을 때까지 넘긴다.
  for (let page = 0; page < MAX_BOARD_PAGES; page += 1) {
    const data = await pinterestRequest(baseOf(session.sandbox), '/v5/boards', { token: session.token, query: { page_size: 250, bookmark } })
    const found = ((data?.items ?? []) as { id?: string; name?: string }[]).find((board) => board.id && sameName(board.name ?? '', name))
    if (found?.id) return String(found.id)
    bookmark = data?.bookmark || undefined
    if (!bookmark) return null
  }
  return null
}

/**
 * 핀을 올릴 보드. 자격 증명에 board_id가 있으면(나중에 화면에서 고르게 하면 쓰는 값) 그것을,
 * 없으면 이름이 '올림'인 보드를 찾고, 그것도 없으면 공개 보드 '올림'을 만든다.
 */
async function boardOf(account: LiveAccountRef, session: Session, fresh = false): Promise<{ id: string; cached: boolean }> {
  if (account.credentials.board_id && /^\d+$/.test(account.credentials.board_id)) return { id: account.credentials.board_id, cached: false }
  const key = `${session.sandbox ? 's' : 'p'}:${account.externalId || account.id}`
  if (!fresh && boardCache.has(key)) return { id: boardCache.get(key)!, cached: true }
  const name = account.credentials.board_name?.trim() || PINTEREST_BOARD_NAME
  let id = await findBoard(session, name)
  if (!id) {
    const created = await pinterestRequest(baseOf(session.sandbox), '/v5/boards', {
      token: session.token,
      json: { name, description: '올림에서 올린 핀', privacy: 'PUBLIC' },
    })
    if (!created?.id) throw new ConnectorError('Pinterest가 새 보드 번호를 돌려주지 않았습니다.')
    id = String(created.id)
  }
  boardCache.set(key, id)
  return { id, cached: false }
}

// ───────────── 게시 ─────────────

/** 첨부를 Pinterest에 올릴 수 있는지 미리 확인한다(사진만, JPG·PNG, 20MB까지). */
export function pinterestMediaProblem(media: Pick<PublishMedia, 'kind' | 'mime'> & { size?: number }): string | null {
  if (media.kind === 'video') return 'Pinterest 동영상 핀은 아직 지원하지 않습니다. 사진 1장을 올려 주세요.'
  if (!IMAGE_TYPES.has(media.mime)) return 'Pinterest 핀 사진은 JPG·PNG로만 올릴 수 있습니다.'
  if (media.size !== undefined && media.size > PINTEREST_IMAGE_MAX) return 'Pinterest 핀 사진은 한 장에 20MB까지 올릴 수 있습니다.'
  return null
}

/** 문구 첫 줄은 제목(100자), 나머지는 설명(800자). 첫 줄이 100자를 넘으면 제목은 줄이고 설명에 문구 전체를 둔다. */
export function pinTextOf(text: string): { title: string; description: string } {
  const { title, body } = splitTitleBody(text)
  const chars = [...title]
  if (chars.length > PINTEREST_TITLE_MAX) {
    return { title: chars.slice(0, PINTEREST_TITLE_MAX - 1).join('') + '…', description: [...text.trim()].slice(0, PINTEREST_DESCRIPTION_MAX).join('') }
  }
  return { title, description: [...body].slice(0, PINTEREST_DESCRIPTION_MAX).join('') }
}

export const pinterest: LiveConnector = {
  async connect() {
    throw new ConnectorError('Pinterest는 계정 연결 화면의 Pinterest 로그인으로 연결합니다.')
  },

  async fetchAccount(account) {
    try {
      const session = await sessionOf(account)
      const me = await userAccount(session)
      const pins = await recentPins(session)
      return { profile: profileOf(me, account.followers ?? 0), posts: pins.filter((pin) => pin?.id).map(pinSnapshot), inbox: [] }
    } catch (error) {
      throw explain(error)
    }
  },

  async publish(account, input: PublishInput) {
    if (input.media.length === 0) throw new ConnectorError('Pinterest 핀에는 사진이 1장 있어야 합니다.', false, false)
    if (input.media.length > 1) throw new ConnectorError('Pinterest 핀에는 사진을 1장만 올릴 수 있습니다.', false, false)
    const media = input.media[0]
    const problem = pinterestMediaProblem({ kind: media.kind, mime: media.mime, size: media.data.length })
    if (problem) throw new ConnectorError(problem, false, false)
    const link = input.link.trim()
    if (link && (!/^https?:\/\//i.test(link) || link.length > LINK_MAX)) {
      throw new ConnectorError('Pinterest 핀 링크는 http(s)로 시작하는 2,048자 이하 주소여야 합니다.', false, false)
    }
    try {
      const session = await sessionOf(account)
      const { title, description } = pinTextOf(input.text)
      const body = (boardId: string) => ({
        board_id: boardId,
        ...(title && { title }),
        ...(description && { description }),
        ...(link && { link }),
        ...(media.alt && { alt_text: [...media.alt].slice(0, ALT_MAX).join('') }),
        // 파일을 직접 보낸다(올림 공개 주소를 Pinterest가 받아 가지 못해도 올라가게, sandbox에서도 같게).
        media_source: { source_type: 'image_base64', content_type: media.mime, data: media.data.toString('base64') },
      })
      let board = await boardOf(account, session)
      let pin: any
      for (let attempt = 0; ; attempt += 1) {
        try {
          pin = await pinterestRequest(baseOf(session.sandbox), '/v5/pins', { token: session.token, json: body(board.id) })
          break
        } catch (error) {
          // 기억해 둔 보드가 지워졌으면(404) 한 번만 다시 찾아 올린다. 4xx는 핀이 만들어지지 않은 것이 확실하다.
          if (attempt === 0 && board.cached && error instanceof PinterestApiError && error.status === 404) {
            board = await boardOf(account, session, true)
            continue
          }
          // 로그인 문제나 요청 내용 문제(4xx)면 올라가지 않은 것이 확실하다. 한도(429)·시간 초과(408)만 다시 시도하고,
          // 나머지 4xx는 다시 해도 같으니 멈춘다. 그 밖(5xx·네트워크)은 올라갔을 수 있어 다시 시도하지 않는다.
          const known = explain(error)
          if (known.auth) throw known
          if (error instanceof PinterestApiError && (error.status === 429 || error.status === 408)) throw known
          if (error instanceof PinterestApiError && error.status >= 400 && error.status < 500) throw new ConnectorError(known.message, false, false)
          throw new ConnectorError(
            `Pinterest에 핀을 올리는 마지막 단계에서 답을 받지 못했습니다(${known.message}). 같은 핀이 두 번 올라가지 않도록 다시 시도하지 않았습니다. Pinterest에서 확인한 뒤 필요하면 다시 게시해 주세요.`,
            false, false,
          )
        }
      }
      const id = pin?.id ? String(pin.id) : ''
      return {
        externalId: id || `pinterest-unknown-${Date.now()}`,
        url: id ? pinUrl(id) : `https://www.pinterest.com/${encodeURIComponent(account.handle)}/`,
      }
    } catch (error) {
      throw explain(error)
    }
  },

  async reply() {
    throw new ConnectorError('Pinterest 댓글 답장은 지원하지 않습니다. Pinterest에서 답해 주세요.')
  },
}

// ───────────── 로그인(소셜 로그인 공통 흐름에 넘기는 Pinterest 몫) ─────────────

/** sandbox로 연결하는지: 앱 ID 칸에 'sandbox:'를 앞에 붙였거나 환경 변수 PINTEREST_SANDBOX가 1·true·yes */
export function isPinterestSandbox(app: Pick<AppConfig, 'appId'> | null): boolean {
  if (/^(1|true|yes|on)$/i.test(process.env.PINTEREST_SANDBOX?.trim() ?? '')) return true
  return !!app && SANDBOX_PREFIX.test(app.appId)
}

const appIdOf = (app: Pick<AppConfig, 'appId'>) => app.appId.replace(SANDBOX_PREFIX, '').trim()

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  refresh_token_expires_in?: number
  refresh_token_expires_at?: number
}

/** 토큰 응답을 묶음으로. 갱신 응답에 갱신 토큰이 없으면 지금 것을 그대로 둔다. */
function packedFrom(data: TokenResponse, sandbox: boolean, previous?: PackedToken): PackedToken {
  const now = Date.now()
  const refreshEnd = Number(data.refresh_token_expires_at) > 0
    ? Number(data.refresh_token_expires_at) * 1000
    : Number(data.refresh_token_expires_in) > 0 ? now + Number(data.refresh_token_expires_in) * 1000 : undefined
  const r = data.refresh_token || previous?.r
  const re = data.refresh_token ? refreshEnd ?? now + 60 * DAY : previous?.re
  return {
    a: String(data.access_token),
    ...(r && { r }),
    ae: now + (Number(data.expires_in) > 0 ? Number(data.expires_in) * 1000 : 30 * DAY),
    ...(r && re && { re }),
    ...(sandbox && { s: 1 as const }),
  }
}

/** Pinterest 로그인 앱(공통 흐름의 SocialProvider). 네트워크 목록(SOCIAL_NETWORKS)에 'pinterest'가 들어가기 전까지는 형만 맞춘다. */
export const pinterestProvider: SocialProvider = {
  // SOCIAL_NETWORKS에 'pinterest'를 넣으면 이 형 변환은 필요 없다.
  network: 'pinterest',
  label: LABEL,
  idLabel: 'Pinterest App ID',
  secretLabel: 'Pinterest App secret key',
  env: { id: 'PINTEREST_APP_ID', secret: 'PINTEREST_APP_SECRET' },
  idPattern: /^(sandbox:)?\d{4,25}$/i,
  secretPattern: /^[A-Za-z0-9_-]{16,128}$/,
  /**
   * 권한(최소): boards:read·boards:write·pins:read·pins:write는 핀 만들기(pins/create)가 요구하는 네 가지이고,
   * 보드 목록·만들기(boards/list·boards/create)와 내 핀 목록(pins/list)도 이 안에서 된다.
   * user_accounts:read는 프로필·팔로워 수(user_account/get). 비밀 보드·광고 권한은 받지 않는다.
   */
  scope: ['boards:read', 'boards:write', 'pins:read', 'pins:write', 'user_accounts:read'],
  metaCallbacks: false,
  endedMessage: 'Pinterest 로그인이 끝났습니다(60일 넘게 갱신하지 못했거나 Pinterest에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.',
  authorizeUrl(app, redirectUri, state) {
    const url = new URL(endpoints.authorize)
    url.searchParams.set('client_id', appIdOf(app))
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', this.scope.join(','))
    url.searchParams.set('state', state)
    return url.href
  },
  async exchange(app, code, redirectUri): Promise<SocialGrant[]> {
    const sandbox = isPinterestSandbox(app)
    const data = (await pinterestRequest(baseOf(sandbox), '/v5/oauth/token', {
      basic: { id: appIdOf(app), secret: app.appSecret },
      // continuous_refresh는 2025-09-25 전에 만든 앱에만 뜻이 있고(그 뒤 앱은 늘 이 방식), 새 앱은 무시한다.
      form: { grant_type: 'authorization_code', code, redirect_uri: redirectUri, continuous_refresh: 'true' },
    })) as TokenResponse | null
    if (!data?.access_token) throw new ConnectorError('Pinterest가 토큰을 돌려주지 않았습니다.')
    const packed = packedFrom(data, sandbox)
    const profile = profileOf(await userAccount({ token: packed.a, sandbox }))
    return [{
      externalId: profile.externalId,
      handle: profile.handle,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      token: packToken(packed),
      expiresAt: connectionEnd(packed),
      extra: { environment: sandbox ? 'sandbox' : 'production' },
    }]
  },
  async refresh(app, token) {
    const current = unpackToken(token)
    // 갱신 토큰을 받지 못한 계정은 갱신할 수 없다. 그렇다고 끝난 것은 아니어서(접근 토큰은 30일 살아 있다) 무효로 보지 않는다.
    // 접근 토큰이 끝나는 때를 알면 같은 묶음을 그대로 돌려주고(계정은 그때 끝난다), 모르면 잠깐 실패로 알린다
    // (공통 흐름은 지금 토큰이 살아 있으면 그대로 쓴다).
    if (!current.r) {
      if (current.ae) return { token, expiresAt: connectionEnd(current) }
      throw new ConnectorError('Pinterest 갱신 토큰이 없어 토큰을 갱신하지 않았습니다. 접근 토큰이 끝나면 다시 연결해 주세요.')
    }
    if (!app) throw new ConnectorError('Pinterest 앱 설정이 지워져 토큰을 갱신하지 못했습니다. 관리자가 Pinterest 앱을 다시 등록해 주세요.')
    const sandbox = current.s === 1
    const data = (await pinterestRequest(baseOf(sandbox), '/v5/oauth/token', {
      basic: { id: appIdOf(app), secret: app.appSecret },
      form: { grant_type: 'refresh_token', refresh_token: current.r },
    })) as TokenResponse | null
    if (!data?.access_token) throw new ConnectorError('Pinterest가 새 토큰을 돌려주지 않았습니다.')
    const packed = packedFrom(data, sandbox, current)
    return { token: packToken(packed), expiresAt: connectionEnd(packed) }
  },
  refreshWithin: REFRESH_WITHIN,
  refreshAfter: DAY,
  // 갱신은 토큰 주소만 부른다. 거기서 받은 401은 앱 시크릿 문제일 수 있어, 갱신 토큰이 끝났다고 분명히 말할 때만 무효로 본다.
  isTokenInvalid: isRefreshTokenDead,
  explain,
}
