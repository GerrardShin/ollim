// TikTok 커넥터. 내 TikTok 계정에 동영상을 바로 올리고(Content Posting API 직접 게시), 프로필·최근 영상 지표를 가져온다.
// 로그인은 TikTok 로그인(Login Kit for Web, OAuth v2)뿐이다. 로그인 흐름은 social-oauth.ts가 이 파일의 tiktokProvider로 한다.
//
// 공식 문서: https://developers.tiktok.com/doc/
// - 로그인: www.tiktok.com/v2/auth/authorize/(client_key, scope는 쉼표로) → 코드 → open.tiktokapis.com/v2/oauth/token/(form).
//   웹 앱은 PKCE(code_verifier)가 필요 없다(문서에 '모바일·데스크톱 앱만 필요'). 접근 토큰과 갱신 토큰(refresh_token)을 함께 준다.
//   문서 문장은 접근 토큰 2시간·갱신 토큰 180일, 응답 예시는 86400초·31536000초라 서로 다르다. 그래서 숫자를 박지 않고
//   응답의 expires_in·refresh_expires_in을 그대로 쓴다. 갱신하면 갱신 토큰이 새것으로 바뀌고 앞의 것은 바로 못 쓴다(회전).
// - 프로필: GET /v2/user/info/(user.info.basic: open_id·union_id·이름·사진, user.info.stats: 팔로워 등). 사용자 이름(@핸들)은
//   user.info.profile 권한이 필요해, 그 권한을 더 받지 않고 게시 권한으로 부르는 creator_info의 creator_username으로 받는다.
// - 지표: POST /v2/video/list/(video.list). 공개 영상만, 한 번에 20개까지. 표지 주소는 6시간 뒤 끝난다.
// - 게시: creator_info/query로 허용된 공개 범위를 받고 → video/init(FILE_UPLOAD) → upload_url에 PUT → status/fetch로 끝날 때까지 본다.
//   감사(audit)를 받기 전 앱은 비공개(SELF_ONLY)로만 올릴 수 있고, 올리는 계정도 비공개 계정이어야 하며, 하루 5명까지만 올릴 수 있다.
//   토큰마다 init 1분에 6번, creator_info 20번, status 30번이 한도다.
//
// refresh_token 다루기: 공통 흐름(social-oauth.ts)은 토큰 문자열 하나만 저장하고 갱신한다(refresh(app, token)).
// 그래서 접근 토큰·갱신 토큰·접근 토큰 끝나는 때를 JSON 한 덩어리(packTikTokToken)로 묶어 그 자리에 넣고, 이 파일 안에서만 푼다.
// 계정의 '끝나는 때'(auth_expires_at)는 접근 토큰이 아니라 갱신 토큰이 끝나는 때로 둔다. 접근 토큰 기준이면 하루만 안 써도
// 공통 흐름이 '로그인이 끝났다'고 보고 다시 연결하라고 하기 때문이다. 대신 받은 지 한 시간이 지나면(refreshAfter) 쓸 때 refresh를 부르고,
// refresh는 접근 토큰이 3시간 안쪽으로 남았을 때만 TikTok에 갱신을 요청한다(그 밖에는 같은 묶음을 돌려준다). 갱신 토큰이 바뀌는 횟수를
// 줄이면서도 접근 토큰이 2시간짜리여도 게시 하나가 끝날 만큼(25분 넘게) 남게 한다. 갱신은 공통 흐름의 잠금 안에서 한 쪽만 하므로
// 회전하는 갱신 토큰이 꼬이지 않는다.
//
// 계정의 고유값(external_id)은 open_id가 아니라 union_id다(같은 개발자의 앱끼리 같은 값). sandbox 앱에서 실서비스 앱으로
// Client key를 바꿔도 같은 계정으로 다시 연결된다. open_id는 자격 증명에 따로 둔다.

import { composedText } from '../networks.ts'
import type { SocialProvider } from '../social-oauth.ts'
import { ConnectorError } from './types.ts'
import type { LiveAccountRef, LiveConnector, PostSnapshot, ProfileSnapshot, PublishInput, PublishMedia } from './types.ts'

const LABEL = 'TikTok'
const TIMEOUT = 30_000
const UPLOAD_TIMEOUT = 5 * 60_000
const MINUTE = 60_000
const DAY = 86_400_000
const MB = 1024 * 1024

/** TikTok이 받는 동영상 형식(MP4 권장·MOV·WebM) */
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm'])
/** 동영상 파일 한도 4GB */
export const TIKTOK_VIDEO_MAX = 4 * 1024 * MB
/** 문구(title) 한도: UTF-16 기준 2200자 */
export const TIKTOK_CAPTION_MAX = 2200
/** 한 번에 올리는 조각 상한 64MB. 넘으면 조각으로 나눠 올린다(조각은 5~64MB, 마지막 조각은 128MB까지). */
const SINGLE_UPLOAD_MAX = 64 * MB
const CHUNK = 32 * MB

interface Endpoints {
  authorize: string
  api: string
  /** 게시 상태를 다시 볼 때까지 기다리는 시간(ms). status/fetch는 토큰마다 1분에 30번까지라 2초보다 길게 둔다. */
  pollMs: number
  /** 게시 처리를 기다리는 최대 시간(ms). 게시 전체 마감(publishBudgetMs) 안에서만 기다린다. */
  waitMs: number
  /** 공개로 올렸을 때 영상 번호(심사가 끝나야 나온다)를 더 기다리는 시간(ms) */
  postIdWaitMs: number
  /**
   * 게시 하나 전체(크리에이터 정보·시작·업로드·상태 확인)에 쓰는 최대 시간(ms). 게시 점유 시간(planner, 20분)보다 짧아야 한다.
   * 업로드를 시작한 뒤 넘기면 올라갔을 수 있어 다시 시도하지 않는다.
   */
  publishBudgetMs: number
}

const DEFAULT_ENDPOINTS: Endpoints = {
  authorize: 'https://www.tiktok.com/v2/auth/authorize/',
  api: 'https://open.tiktokapis.com',
  pollMs: 5_000,
  waitMs: 15 * MINUTE,
  postIdWaitMs: 90_000,
  publishBudgetMs: 15 * MINUTE,
}

/** 마감 시각까지 남은 시간 안에서 기다릴 시간(ms) */
const within = (deadline: number, ms: number) => Math.max(1, Math.min(ms, deadline - Date.now()))

let endpoints: Endpoints = DEFAULT_ENDPOINTS

/** 테스트 전용: 진짜 TikTok 대신 가짜 서버를 쓰고 기다리는 시간을 줄인다. null이면 되돌린다. */
export function setTikTokTestEndpoints(next: Partial<Endpoints> | null) {
  endpoints = next ? { ...DEFAULT_ENDPOINTS, ...next } : DEFAULT_ENDPOINTS
}

export class TikTokApiError extends Error {
  status: number
  /** API 오류 코드(예: access_token_invalid) 또는 OAuth 오류(예: invalid_grant) */
  code: string
  logId: string
  constructor(status: number, code: string, message: string, logId = '') {
    super(message)
    this.status = status
    this.code = code
    this.logId = logId
  }
}

// ───────────── 토큰 묶음 ─────────────

interface TokenBundle {
  /** 접근 토큰 */
  a: string
  /** 갱신 토큰 */
  r: string
  /** 접근 토큰이 끝나는 때(ms). 0이면 모른다 */
  ae: number
  /** 갱신 토큰이 끝나는 때(ms, 계정이 끝나는 때). 예전 묶음에는 없다 */
  re?: number
}

/** 접근 토큰·갱신 토큰을 공통 흐름이 저장하는 토큰 문자열 하나로 묶는다. */
export function packTikTokToken(accessToken: string, refreshToken: string, accessExpiresAt: number, refreshExpiresAt = 0): string {
  return JSON.stringify({ a: accessToken, r: refreshToken, ae: accessExpiresAt, ...(refreshExpiresAt > 0 && { re: refreshExpiresAt }) } satisfies TokenBundle)
}

/** 묶음을 푼다. 묶음이 아니면(직접 넣은 접근 토큰 등) 접근 토큰만 있는 것으로 본다. */
export function unpackTikTokToken(token: string): TokenBundle {
  if (token.startsWith('{')) {
    try {
      const data = JSON.parse(token) as Partial<TokenBundle>
      if (typeof data.a === 'string') {
        const re = Number(data.re) || 0
        return { a: data.a, r: typeof data.r === 'string' ? data.r : '', ae: Number(data.ae) || 0, ...(re > 0 && { re }) }
      }
    } catch {
      // 묶음이 아니다.
    }
  }
  return { a: token, r: '', ae: 0 }
}

// ───────────── 요청 ─────────────

interface RequestOptions {
  method?: 'GET' | 'POST'
  token?: string
  query?: Record<string, string>
  json?: unknown
  form?: Record<string, string>
  /** 기다리는 시간(ms). 없으면 30초 */
  timeout?: number
}

/**
 * 게시 상태의 영상 번호(publicaly_available_post_id)는 int64 숫자 목록으로 온다. 그대로 읽으면 JS 숫자 한계(2^53)를 넘어
 * 끝자리가 바뀌므로, 읽기 전에 그 목록의 숫자를 문자열로 감싼다.
 */
export function quoteBigIds(text: string): string {
  return text.replace(/("(?:publicaly|publicly)_available_post_id"\s*:\s*\[)([^\]]*)\]/g, (_all, head: string, list: string) =>
    `${head}${list.split(',').map((item) => (/^\s*-?\d+\s*$/.test(item) ? `"${item.trim()}"` : item)).join(',')}]`)
}

/**
 * TikTok API를 부른다. 응답은 { data, error: { code, message, log_id } } 모양이고 code가 'ok'가 아니면 실패다.
 * OAuth(토큰) 응답은 { error, error_description, log_id } 모양이라 둘 다 읽는다.
 */
export async function tiktokRequest<T = any>(path: string, options: RequestOptions = {}): Promise<T> {
  const url = new URL(path, endpoints.api)
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value)
  const headers: Record<string, string> = { accept: 'application/json' }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  let body: BodyInit | undefined
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json; charset=UTF-8'
    body = JSON.stringify(options.json)
  } else if (options.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams(options.form)
  }
  let response: Response
  try {
    response = await fetch(url, { method: options.method ?? (body ? 'POST' : 'GET'), headers, body, signal: AbortSignal.timeout(options.timeout ?? TIMEOUT) })
  } catch (error) {
    throw new ConnectorError(`TikTok에 연결하지 못했습니다(${(error as Error).name === 'TimeoutError' ? '시간 초과' : '네트워크 오류'}).`)
  }
  let data: Record<string, any> | null = null
  try {
    data = JSON.parse(quoteBigIds(await response.text()))
  } catch {
    data = null
  }
  if (data === null || typeof data !== 'object') {
    if (response.ok) throw new ConnectorError(`TikTok이 알 수 없는 응답을 보냈습니다(HTTP ${response.status}).`)
    throw new TikTokApiError(response.status, '', `HTTP ${response.status}`)
  }
  if (typeof data.error === 'string' && data.error) {
    throw new TikTokApiError(response.status, data.error, String(data.error_description || data.error), String(data.log_id ?? ''))
  }
  const nested = data.error && typeof data.error === 'object' ? data.error : null
  if (!response.ok || (nested && nested.code && nested.code !== 'ok')) {
    throw new TikTokApiError(response.status, String(nested?.code ?? ''), String(nested?.message || `HTTP ${response.status}`), String(nested?.log_id ?? nested?.logid ?? ''))
  }
  return data as T
}

/** 게시 단계에서 오는 오류를 사람이 읽을 문장으로. 다시 해도 소용없는 것은 retry=false다. */
const POST_ERRORS: Record<string, string> = {
  spam_risk_too_many_posts: '이 TikTok 계정이 오늘 올릴 수 있는 수(보통 하루 15개쯤, 모든 앱 합산)를 다 채웠습니다. 내일 다시 게시해 주세요.',
  spam_risk_user_banned_from_posting: 'TikTok이 이 계정의 게시를 막아 두었습니다. TikTok 앱에서 계정 상태를 확인해 주세요.',
  reached_active_user_cap: '올림 TikTok 앱이 오늘 게시할 수 있는 사용자 수를 다 썼습니다(감사 전 앱은 하루 5명). 내일 다시 게시하거나, 관리자가 Content Posting API 감사를 받아야 합니다.',
  unaudited_client_can_only_post_to_private_accounts: '올림 TikTok 앱이 아직 감사(audit)를 받지 않아 비공개 계정에만 올릴 수 있습니다. TikTok 앱 › 설정 › 개인정보에서 계정을 비공개로 바꾸거나, 관리자가 Content Posting API 감사를 받아야 합니다.',
  privacy_level_option_mismatch: 'TikTok이 고른 공개 범위를 받지 않았습니다. 계정 설정이 바뀌었을 수 있습니다. 다시 게시해 주세요.',
  url_ownership_unverified: 'TikTok이 파일 주소의 도메인 확인이 안 됐다고 합니다.',
  invalid_param: 'TikTok이 게시 요청 내용을 받지 않았습니다.',
  invalid_params: 'TikTok이 요청 내용을 받지 않았습니다.',
}

function explain(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error
  if (error instanceof TikTokApiError) {
    if (error.code === 'access_token_invalid' || error.code === 'invalid_grant' || (error.status === 401 && error.code !== 'scope_not_authorized')) {
      return new ConnectorError('TikTok 로그인이 끝났거나 TikTok에서 연결을 끊었습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
    }
    if (error.code === 'scope_not_authorized' || error.code === 'scope_permission_missed') {
      return new ConnectorError('TikTok 로그인 때 필요한 권한(게시·지표)을 모두 허락하지 않았습니다. 계정 연결 화면에서 다시 연결하고 모든 권한을 허락해 주세요.', true)
    }
    if (error.status === 429 || error.code === 'rate_limit_exceeded') return new ConnectorError('TikTok 요청 한도에 걸렸습니다. 잠시 뒤에 다시 시도합니다.')
    const known = POST_ERRORS[error.code]
    if (known) return new ConnectorError(`${known}${error.message && error.message !== error.code ? ` (${error.message})` : ''}`, false, false)
    if (error.status >= 500) return new ConnectorError(`TikTok 서버에 잠시 문제가 있습니다. 잠시 뒤에 다시 시도합니다. (${error.message})`)
    return new ConnectorError(`TikTok이 요청을 받지 않았습니다: ${error.message}`)
  }
  return new ConnectorError(`TikTok 처리 중 오류가 났습니다: ${(error as Error)?.message ?? error}`)
}

/** 커넥터가 받은 접근 토큰에 이만큼은 남아 있어야 쓴다(게시 하나가 15분 안에 끝나므로 그보다 넉넉히). */
const ACCESS_MARGIN = 25 * MINUTE

async function tokenOf(account: LiveAccountRef): Promise<string> {
  if (!account.accessToken) throw new ConnectorError('TikTok 로그인 정보가 없습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
  const bundle = unpackTikTokToken(await account.accessToken())
  // 갱신이 잠깐 실패하면 공통 흐름은 지금 토큰을 그대로 준다. 접근 토큰이 끝났거나 곧 끝나면(게시 도중 끝나지 않게)
  // 부르지 않고 다음에 다시 한다.
  if (bundle.ae && bundle.ae - Date.now() < ACCESS_MARGIN) {
    throw new ConnectorError('TikTok 접근 토큰을 새로 받지 못했습니다(TikTok에 연결하지 못했거나 관리자가 TikTok 앱 설정을 지웠습니다). 잠시 뒤에 다시 시도합니다.')
  }
  return bundle.a
}

/** 계정이 허락한 권한(연결할 때 저장한 scope). 모르면 모두 허락한 것으로 본다. */
const grantedOf = (scope: string | undefined) => (scope ? new Set(scope.split(/[,\s]+/).filter(Boolean)) : null)
const has = (granted: Set<string> | null, scope: string) => !granted || granted.has(scope)

// ───────────── 프로필·지표 ─────────────

interface TikTokUser {
  open_id: string
  union_id?: string
  avatar_url?: string
  display_name?: string
  follower_count?: number
  following_count?: number
  likes_count?: number
  video_count?: number
}

async function userInfo(token: string, granted: Set<string> | null): Promise<TikTokUser> {
  // 권한이 없는 칸을 달라고 하면 요청 전체가 거절된다(scope_permission_missed). 허락한 권한의 칸만 달라고 한다.
  const fields = ['open_id', 'union_id', 'avatar_url', 'display_name']
  if (has(granted, 'user.info.stats')) fields.push('follower_count', 'following_count', 'likes_count', 'video_count')
  const result = await tiktokRequest<{ data?: { user?: TikTokUser } }>('/v2/user/info/', { token, query: { fields: fields.join(',') } })
  const user = result.data?.user
  if (!user?.open_id) throw new ConnectorError('TikTok 프로필을 읽지 못했습니다.')
  return user
}

interface CreatorInfo {
  creator_avatar_url?: string
  creator_username?: string
  creator_nickname?: string
  privacy_level_options?: string[]
  comment_disabled?: boolean
  duet_disabled?: boolean
  stitch_disabled?: boolean
  max_video_post_duration_sec?: number
}

const creatorInfo = (token: string, timeout?: number) =>
  tiktokRequest<{ data?: CreatorInfo }>('/v2/post/publish/creator_info/query/', { method: 'POST', token, json: {}, timeout }).then((r) => r.data ?? {})

/** @사용자 이름. creator_info(게시 권한)로 받는다. 못 받으면 null(게시가 막힌 계정 등). 토큰 문제면 던진다. */
async function usernameOf(token: string, granted: Set<string> | null): Promise<string | null> {
  if (!has(granted, 'video.publish')) return null
  try {
    return (await creatorInfo(token)).creator_username || null
  } catch (error) {
    if (error instanceof TikTokApiError && error.code === 'access_token_invalid') throw error
    return null
  }
}

/** 화면에 보일 핸들: 사용자 이름, 없으면 이름에서 공백을 뺀 것, 그것도 없으면 open_id 앞부분 */
const handleOf = (user: TikTokUser, username: string | null) =>
  username || (user.display_name ?? '').replace(/\s+/g, '').slice(0, 60) || `tiktok-${user.open_id.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`

/**
 * 계정의 고유값. open_id는 앱(Client key)마다 달라 sandbox 앱에서 실서비스 앱으로 키를 바꾸면 같은 사람도 다른 값이 되어
 * '다시 연결'이 '다른 계정'으로 막힌다. 그래서 같은 개발자의 앱끼리는 같은 union_id(user.info.basic 권한)를 쓰고,
 * TikTok이 주지 않으면 open_id로 대신한다. open_id는 자격 증명(open_id)에 따로 둔다.
 */
export const tiktokAccountId = (user: Pick<TikTokUser, 'open_id' | 'union_id'>) => user.union_id || user.open_id

function profileOf(user: TikTokUser, handle: string, fallbackFollowers: number): ProfileSnapshot {
  return {
    externalId: tiktokAccountId(user),
    handle,
    displayName: user.display_name ?? '',
    avatarUrl: user.avatar_url ?? '',
    followers: user.follower_count ?? fallbackFollowers,
    following: user.following_count ?? 0,
    postsCount: user.video_count ?? 0,
  }
}

interface TikTokVideo {
  id: string
  create_time?: number
  cover_image_url?: string
  share_url?: string
  video_description?: string
  title?: string
  duration?: number
  like_count?: number
  comment_count?: number
  share_count?: number
  view_count?: number
}

const VIDEO_FIELDS = 'id,create_time,cover_image_url,share_url,video_description,title,duration,like_count,comment_count,share_count,view_count'

function postSnapshot(video: TikTokVideo, handle: string): PostSnapshot {
  const views = typeof video.view_count === 'number' ? video.view_count : null
  return {
    externalId: String(video.id),
    url: video.share_url || `https://www.tiktok.com/@${encodeURIComponent(handle)}/video/${video.id}`,
    text: video.video_description || video.title || '',
    kind: 'video',
    // 표지 주소는 6시간 뒤 끝난다(다음 동기화 때 새로 받는다).
    thumbnail: video.cover_image_url ?? '',
    publishedAt: video.create_time ? video.create_time * 1000 : Date.now(),
    likes: video.like_count ?? 0,
    comments: video.comment_count ?? 0,
    shares: video.share_count ?? 0,
    // 저장 수·도달은 TikTok이 일반 앱에 주지 않는다.
    saves: 0,
    impressions: views,
    reach: null,
    videoViews: views,
    clicks: 0,
  }
}

// ───────────── 게시 ─────────────

/** 첨부를 TikTok에 올릴 수 있는지 미리 확인한다(종류·형식·크기). */
export function tiktokMediaProblem(media: Pick<PublishMedia, 'kind' | 'mime'> & { size?: number }): string | null {
  if (media.kind !== 'video') return 'TikTok은 올림에서 동영상만 올릴 수 있습니다(사진 게시는 아직 지원하지 않습니다).'
  if (!VIDEO_TYPES.has(media.mime)) return 'TikTok은 동영상을 MP4·MOV·WebM으로만 받습니다(MP4·H.264 권장).'
  if (media.size !== undefined && media.size <= 0) return '동영상 파일이 비어 있습니다.'
  if (media.size !== undefined && media.size > TIKTOK_VIDEO_MAX) return 'TikTok은 동영상 파일을 4GB까지 받습니다.'
  return null
}

/**
 * MP4·MOV 파일의 길이(초). moov 안의 mvhd 상자에서 읽는다. 못 읽으면 null(WebM 등).
 * TikTok은 계정마다 올릴 수 있는 길이(creator_info의 max_video_post_duration_sec)가 달라 올리기 전에 맞춰 본다.
 */
export function mp4DurationSec(data: Buffer): number | null {
  for (let at = data.indexOf('mvhd'); at >= 4; at = data.indexOf('mvhd', at + 4)) {
    const size = data.readUInt32BE(at - 4)
    const version = data[at + 4]
    try {
      if (version === 0 && size === 108) {
        const scale = data.readUInt32BE(at + 16)
        const duration = data.readUInt32BE(at + 20)
        if (scale > 0) return duration / scale
      } else if (version === 1 && size === 120) {
        const scale = data.readUInt32BE(at + 24)
        const duration = Number(data.readBigUInt64BE(at + 28))
        if (scale > 0) return duration / scale
      }
    } catch {
      return null
    }
  }
  return null
}

/** 공개 범위 */
export type TikTokPrivacy = 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'SELF_ONLY'

/**
 * 게시 선택 사항. 지금 PublishInput에는 칸이 없어 input.tiktok으로 받을 자리만 둔다(작성기 화면에 붙이면 쓴다).
 * TikTok 게시 화면 지침: 공개 범위는 사용자가 골라야 하고, 댓글·듀엣·스티치는 사용자가 켜야 하며, 상업 콘텐츠 표시를 받아야 한다.
 */
export interface TikTokPostOptions {
  privacy_level?: TikTokPrivacy
  allow_comment?: boolean
  allow_duet?: boolean
  allow_stitch?: boolean
  /** 내 브랜드 홍보('홍보 콘텐츠' 표시) */
  brand_organic_toggle?: boolean
  /** 다른 브랜드의 유료 협찬('유료 파트너십' 표시). 비공개로는 올릴 수 없다. */
  brand_content_toggle?: boolean
  /** AI로 만든 콘텐츠 표시 */
  is_aigc?: boolean
}

/** TikTok 게시 결과. 비공개로 올렸거나 영상 번호를 아직 못 받으면 notice에 그 사실을 적는다. */
export interface TikTokPublishResult {
  externalId: string
  url: string
  privacy: string
  notice: string
}

/**
 * 공개 범위를 고른다. TikTok 게시 지침상 공개 범위는 사용자가 골라야 하므로, 고르지 않았으면 올림이 넓은 범위를 대신 고르지 않고
 * 나만 보기(SELF_ONLY)로 올린다. 나만 보기가 허용 목록에 없으면 올리지 않고 고르라고 알린다.
 */
export function choosePrivacy(options: string[], wanted?: string): string {
  if (wanted) {
    if (!options.includes(wanted)) throw new ConnectorError(`이 TikTok 계정은 지금 그 공개 범위로 올릴 수 없습니다(가능: ${options.join(', ') || '없음'}).`, false, false)
    return wanted
  }
  if (options.includes('SELF_ONLY') || options.length === 0) return 'SELF_ONLY'
  throw new ConnectorError(`이 TikTok 계정은 나만 보기로 올릴 수 없어 공개 범위를 직접 골라야 합니다(가능: ${options.join(', ')}).`, false, false)
}

/** 올릴 조각 나누기: 64MB까지는 한 번에, 넘으면 32MB씩(나머지는 마지막 조각에 붙인다). */
export function chunkPlan(size: number): { chunkSize: number; count: number } {
  if (size <= SINGLE_UPLOAD_MAX) return { chunkSize: size, count: 1 }
  return { chunkSize: CHUNK, count: Math.floor(size / CHUNK) }
}

/** upload_url이 TikTok 주소인지(테스트의 가짜 서버는 api 주소와 같은 곳) */
function trustedUploadUrl(value: string): boolean {
  try {
    const target = new URL(value)
    if (target.origin === new URL(endpoints.api).origin) return true
    return target.protocol === 'https:' && (target.hostname.endsWith('.tiktokapis.com') || target.hostname.endsWith('.tiktok.com'))
  } catch {
    return false
  }
}

/**
 * 파일을 조각으로 올린다. 마지막 조각을 받으면(201) TikTok이 게시를 시작한다.
 * 마지막 조각에서 답을 못 받으면 게시가 시작됐을 수 있어 다시 시도하지 않는다(retry=false).
 */
async function uploadFile(uploadUrl: string, media: PublishMedia, plan: { chunkSize: number; count: number }, deadline: number): Promise<void> {
  const total = media.data.length
  for (let index = 0; index < plan.count; index += 1) {
    const last = index === plan.count - 1
    const start = index * plan.chunkSize
    const end = last ? total : start + plan.chunkSize
    // 마지막 조각을 보내기 전이면 아직 게시가 시작되지 않았다(시간이 다 됐어도 다시 시도해도 된다).
    if (Date.now() >= deadline) throw new ConnectorError('TikTok에 동영상을 올리는 데 정한 시간을 넘겼습니다. 잠시 뒤에 다시 시도합니다.')
    let response: Response
    try {
      response = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': media.mime, 'content-range': `bytes ${start}-${end - 1}/${total}` },
        body: new Uint8Array(media.data.subarray(start, end)),
        signal: AbortSignal.timeout(within(deadline, UPLOAD_TIMEOUT)),
      })
    } catch (error) {
      const reason = (error as Error).name === 'TimeoutError' ? '시간 초과' : '네트워크 오류'
      if (last) throw unsureFinal(`동영상 마지막 조각을 보내고 답을 받지 못했습니다(${reason})`)
      throw new ConnectorError(`TikTok에 동영상을 올리지 못했습니다(${reason}). 잠시 뒤에 다시 시도합니다.`)
    }
    await response.arrayBuffer().catch(() => null)
    if (response.status === 201 || (response.ok && last)) return
    if (response.status === 206 && !last) continue
    if (last && response.status >= 500) throw unsureFinal(`동영상 마지막 조각에 TikTok이 HTTP ${response.status}로 답했습니다`)
    // 4xx(주소 만료 403, 범위 불일치 416 등)나 중간 조각 실패는 게시가 시작되지 않았다. 다시 시도해도 같은 글이 두 번 올라가지 않는다.
    throw new ConnectorError(`TikTok이 동영상 조각을 받지 않았습니다(HTTP ${response.status}). 잠시 뒤에 다시 시도합니다.`)
  }
}

const unsureFinal = (what: string) =>
  new ConnectorError(`${what}. 같은 영상이 두 번 올라가지 않도록 다시 시도하지 않았습니다. TikTok 앱에서 실제로 올라갔는지 확인한 뒤 필요하면 다시 게시해 주세요.`, false, false)

interface PublishStatus {
  status?: 'PROCESSING_UPLOAD' | 'PROCESSING_DOWNLOAD' | 'SEND_TO_USER_INBOX' | 'PUBLISH_COMPLETE' | 'FAILED'
  fail_reason?: string
  publicaly_available_post_id?: (string | number)[]
  publicly_available_post_id?: (string | number)[]
}

const FAIL_REASONS: Record<string, string> = {
  file_format_check_failed: '동영상 형식을 TikTok이 받지 않았습니다(MP4·H.264 권장).',
  duration_check_failed: '동영상 길이가 이 계정이 올릴 수 있는 길이를 넘습니다.',
  frame_rate_check_failed: '동영상 프레임 수가 TikTok 규칙(초당 23~60)에 맞지 않습니다.',
  picture_size_check_failed: '동영상 해상도가 TikTok 규칙(가로세로 360~4096픽셀)에 맞지 않습니다.',
  publish_cancelled: '게시가 취소됐습니다.',
  auth_removed: 'TikTok에서 올림 연결을 끊어 게시가 멈췄습니다.',
  spam_risk_too_many_posts: '이 계정이 오늘 올릴 수 있는 수를 다 채웠습니다.',
  spam_risk_user_banned_from_posting: 'TikTok이 이 계정의 게시를 막아 두었습니다.',
  spam_risk_text: 'TikTok이 문구를 스팸으로 보고 막았습니다. 문구를 고쳐 다시 게시해 주세요.',
  spam_risk: 'TikTok이 스팸 위험으로 게시를 막았습니다.',
}

/** 다시 해 볼 만한 실패(TikTok 안쪽 문제·받아 가기 실패) */
const RETRYABLE_FAILS = new Set(['internal', 'video_pull_failed', 'photo_pull_failed'])

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const postIdOf = (status: PublishStatus) => {
  const ids = status.publicaly_available_post_id ?? status.publicly_available_post_id ?? []
  return ids.length ? String(ids[0]) : ''
}

/**
 * 게시가 끝날 때까지 본다. 업로드를 마친 뒤라 여기서 답을 못 받거나 시간이 넘으면 다시 시도하지 않는다(올라가는 중일 수 있다).
 * 공개 게시는 영상 번호(심사 뒤 나온다)를 조금 더 기다린다.
 */
async function waitPublished(token: string, publishId: string, isPublic: boolean, publishDeadline: number): Promise<{ status: PublishStatus; postId: string }> {
  // 처리 기다림 한도와 게시 전체 마감 중 이른 쪽까지 기다린다.
  const deadline = Math.min(Date.now() + endpoints.waitMs, publishDeadline)
  let completedAt = 0
  for (let first = true; ; first = false) {
    if (!first) await sleep(Math.max(0, Math.min(endpoints.pollMs, deadline - Date.now())))
    let status: PublishStatus
    try {
      status = (await tiktokRequest<{ data?: PublishStatus }>('/v2/post/publish/status/fetch/', {
        method: 'POST', token, json: { publish_id: publishId }, timeout: within(deadline, TIMEOUT),
      })).data ?? {}
    } catch (error) {
      if (completedAt) return { status: { status: 'PUBLISH_COMPLETE' }, postId: '' }
      const known = explain(error)
      // 한도·일시 오류는 다음 번에 다시 본다(그동안 기다림 한도 안에서).
      if (!known.auth && known.retry && Date.now() < deadline) continue
      throw new ConnectorError(`TikTok 게시 상태를 확인하지 못했습니다(${known.message}). 같은 영상이 두 번 올라가지 않도록 다시 시도하지 않았습니다. TikTok 앱에서 확인해 주세요.`, known.auth, false)
    }
    if (status.status === 'FAILED') {
      const reason = status.fail_reason ?? ''
      const message = `TikTok이 게시하지 못했습니다: ${FAIL_REASONS[reason] ?? (reason || '알 수 없는 이유')}`
      if (reason === 'auth_removed') throw new ConnectorError(message, true)
      throw new ConnectorError(message, false, RETRYABLE_FAILS.has(reason))
    }
    if (status.status === 'SEND_TO_USER_INBOX') return { status, postId: '' }
    if (status.status === 'PUBLISH_COMPLETE') {
      const postId = postIdOf(status)
      if (postId || !isPublic) return { status, postId }
      completedAt ||= Date.now()
      if (Date.now() - completedAt >= endpoints.postIdWaitMs || Date.now() > deadline) return { status, postId: '' }
      continue
    }
    if (Date.now() > deadline) {
      throw new ConnectorError('TikTok이 게시 처리를 제때 끝내지 못했습니다. 올라가는 중일 수 있어 다시 시도하지 않았습니다. 몇 분 뒤 TikTok 앱에서 확인해 주세요.', false, false)
    }
  }
}

const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: '전체 공개',
  MUTUAL_FOLLOW_FRIENDS: '친구(맞팔로우)만',
  FOLLOWER_OF_CREATOR: '팔로워만',
  SELF_ONLY: '나만 보기(비공개)',
}

export const tiktok: LiveConnector = {
  async connect() {
    throw new ConnectorError('TikTok은 계정 연결 화면의 TikTok 로그인으로 연결합니다.')
  },

  async fetchAccount(account) {
    try {
      const token = await tokenOf(account)
      const granted = grantedOf(account.credentials.scope)
      const user = await userInfo(token, granted)
      const username = await usernameOf(token, granted)
      const handle = username ?? account.handle ?? handleOf(user, null)
      const profile = profileOf(user, handle, account.followers ?? 0)
      let posts: PostSnapshot[] = []
      if (has(granted, 'video.list')) {
        const list = await tiktokRequest<{ data?: { videos?: TikTokVideo[] } }>('/v2/video/list/', {
          method: 'POST', token, query: { fields: VIDEO_FIELDS }, json: { max_count: 20 },
        })
        posts = (list.data?.videos ?? []).filter((v) => v.id).map((v) => postSnapshot(v, handle))
      }
      return { profile, posts, inbox: [] }
    } catch (error) {
      throw explain(error)
    }
  },

  async publish(account, input: PublishInput) {
    if (input.media.length !== 1) throw new ConnectorError('TikTok에는 동영상을 하나만 올릴 수 있습니다.', false, false)
    const media = input.media[0]
    const problem = tiktokMediaProblem({ kind: media.kind, mime: media.mime, size: media.data.length })
    if (problem) throw new ConnectorError(problem, false, false)
    const caption = composedText(input.text, input.link)
    if (caption.length > TIKTOK_CAPTION_MAX) throw new ConnectorError(`TikTok 문구는 ${TIKTOK_CAPTION_MAX}자까지입니다.`, false, false)
    const options = (input as PublishInput & { tiktok?: TikTokPostOptions }).tiktok ?? {}
    // 게시 전체의 마감 시각. 플래너가 잡아 두는 시간(20분) 안에 끝나거나 멈춰야 같은 영상이 두 번 올라가지 않는다.
    const deadline = Date.now() + endpoints.publishBudgetMs
    try {
      const token = await tokenOf(account)
      // 게시하기 전에 늘 최신 크리에이터 정보를 받는다(지침). 공개 범위·댓글 설정·올릴 수 있는 길이가 여기 있다.
      const creator = await creatorInfo(token, within(deadline, TIMEOUT))
      const privacy = choosePrivacy(creator.privacy_level_options ?? [], options.privacy_level)
      if (options.brand_content_toggle && privacy === 'SELF_ONLY') {
        throw new ConnectorError('유료 파트너십(브랜드 협찬) 영상은 TikTok에서 비공개로 올릴 수 없습니다.', false, false)
      }
      const duration = media.mime === 'video/webm' ? null : mp4DurationSec(media.data)
      const max = Number(creator.max_video_post_duration_sec) || 0
      if (duration !== null && max > 0 && duration > max + 0.5) {
        throw new ConnectorError(`이 TikTok 계정은 ${Math.floor(max / 60)}분 ${max % 60}초까지 올릴 수 있습니다(이 영상은 ${Math.round(duration)}초).`, false, false)
      }
      const plan = chunkPlan(media.data.length)
      const init = await tiktokRequest<{ data?: { publish_id?: string; upload_url?: string } }>('/v2/post/publish/video/init/', {
        method: 'POST',
        token,
        json: {
          post_info: {
            ...(caption && { title: caption }),
            privacy_level: privacy,
            // 크리에이터가 막아 둔 것은 늘 막는다. 그 밖에는 고른 값, 없으면 허용한다.
            disable_comment: !!creator.comment_disabled || options.allow_comment === false,
            disable_duet: !!creator.duet_disabled || options.allow_duet === false,
            disable_stitch: !!creator.stitch_disabled || options.allow_stitch === false,
            ...(options.brand_content_toggle !== undefined && { brand_content_toggle: options.brand_content_toggle }),
            ...(options.brand_organic_toggle !== undefined && { brand_organic_toggle: options.brand_organic_toggle }),
            ...(options.is_aigc !== undefined && { is_aigc: options.is_aigc }),
          },
          source_info: { source: 'FILE_UPLOAD', video_size: media.data.length, chunk_size: plan.chunkSize, total_chunk_count: plan.count },
        },
        timeout: within(deadline, TIMEOUT),
      })
      const publishId = init.data?.publish_id
      const uploadUrl = init.data?.upload_url
      if (!publishId || !uploadUrl) throw new ConnectorError('TikTok이 게시 번호나 올릴 곳을 알려 주지 않았습니다.')
      if (!trustedUploadUrl(uploadUrl)) throw new ConnectorError('TikTok이 알려 준 올릴 곳이 TikTok 주소가 아닙니다.', false, false)
      await uploadFile(uploadUrl, media, plan, deadline)
      const isPublic = privacy === 'PUBLIC_TO_EVERYONE'
      const { status, postId } = await waitPublished(token, publishId, isPublic, deadline)
      const handle = creator.creator_username || account.handle
      const profileUrl = `https://www.tiktok.com/@${encodeURIComponent(handle)}`
      const notes: string[] = []
      if (privacy === 'SELF_ONLY' && (creator.privacy_level_options ?? []).includes('PUBLIC_TO_EVERYONE')) {
        notes.push('공개 범위를 고르지 않아 나만 보기(비공개)로 올렸습니다. 공개하려면 TikTok 앱에서 영상의 공개 범위를 \'모든 사람\'으로 바꿔 주세요.')
      } else if (privacy === 'SELF_ONLY') {
        notes.push('나만 보기(비공개)로 올렸습니다. 올림 TikTok 앱이 감사를 받기 전이거나 계정이 비공개라 전체 공개로 올릴 수 없습니다. 공개하려면 TikTok 앱에서 계정을 공개로 바꾼 뒤 영상의 공개 범위를 \'모든 사람\'으로 바꿔 주세요.')
      } else if (!isPublic) {
        notes.push(`${PRIVACY_LABELS[privacy] ?? privacy}로 올렸습니다.`)
      }
      if (status.status === 'SEND_TO_USER_INBOX') notes.push('TikTok 앱 받은편지함으로 보냈습니다. TikTok 앱에서 마무리해 주세요.')
      else if (!postId) notes.push('TikTok이 처리하는 데 몇 분 걸릴 수 있습니다. 공개 영상은 TikTok 검토가 끝나야 영상 주소가 나옵니다.')
      const result: TikTokPublishResult = {
        // 영상 번호는 공개 영상이 검토를 마쳐야 나온다. 없으면 게시 번호를 둔다(지표 목록에서 다른 글과 부딪히지 않게).
        externalId: postId || `tiktok-publish-${publishId}`,
        url: postId ? `${profileUrl}/video/${postId}` : profileUrl,
        privacy,
        notice: notes.join(' '),
      }
      return result
    } catch (error) {
      throw explain(error)
    }
  },

  async reply() {
    throw new ConnectorError('TikTok 답장은 지원하지 않습니다. TikTok 앱에서 답장해 주세요.')
  },
}

// ───────────── 로그인(소셜 로그인 공통 흐름에 넘기는 TikTok 몫) ─────────────

interface TokenResponse {
  access_token?: string
  expires_in?: number
  open_id?: string
  refresh_token?: string
  refresh_expires_in?: number
  scope?: string
}

const DEFAULT_ACCESS_SEC = 2 * 60 * 60
const DEFAULT_REFRESH_SEC = 180 * 24 * 60 * 60

function bundleOf(data: TokenResponse, previousRefresh = '') {
  if (!data.access_token) throw new ConnectorError('TikTok이 토큰을 돌려주지 않았습니다.')
  const now = Date.now()
  const accessSec = Number(data.expires_in) > 0 ? Number(data.expires_in) : DEFAULT_ACCESS_SEC
  const refreshSec = Number(data.refresh_expires_in) > 0 ? Number(data.refresh_expires_in) : DEFAULT_REFRESH_SEC
  // 계정이 끝나는 때 = 갱신 토큰이 끝나는 때. 갱신을 건너뛸 때 그대로 돌려주려고 묶음에도 적어 둔다.
  const expiresAt = now + refreshSec * 1000
  return {
    token: packTikTokToken(data.access_token, data.refresh_token || previousRefresh, now + accessSec * 1000, expiresAt),
    expiresAt,
  }
}

/** 접근 토큰이 이만큼보다 많이 남았으면 갱신하지 않는다(갱신할 때마다 갱신 토큰이 바뀌므로 덜 돌린다). */
const REFRESH_BEFORE = 3 * 60 * MINUTE

/**
 * TikTok 로그인(Login Kit for Web). 권한(최소):
 * - user.info.basic: open_id·이름·사진(로그인 키트 기본)
 * - user.info.stats: 팔로워·팔로잉·영상 수
 * - video.list: 최근 공개 영상과 조회·좋아요·댓글·공유 수
 * - video.publish: 내 프로필에 바로 게시(creator_info·init·status). 사용자 이름도 creator_info로 받아 user.info.profile은 받지 않는다.
 * video.upload(초안으로 보내기)는 받지 않는다. 예약 게시가 목적이라 바로 게시만 쓴다.
 */
export const tiktokProvider: SocialProvider = {
  // SOCIAL_NETWORKS에 'tiktok'을 넣기 전에도 타입 검사를 통과하도록 바꿔 둔다(넣은 뒤에도 그대로 맞다).
  network: 'tiktok',
  label: LABEL,
  idLabel: 'TikTok Client key',
  secretLabel: 'TikTok Client secret',
  env: { id: 'TIKTOK_CLIENT_KEY', secret: 'TIKTOK_CLIENT_SECRET' },
  // Client key는 영문·숫자(샌드박스는 sb로 시작), Client secret은 영문·숫자 32자 안팎
  idPattern: /^[A-Za-z0-9]{10,40}$/,
  secretPattern: /^[A-Za-z0-9_-]{16,80}$/,
  scope: ['user.info.basic', 'user.info.stats', 'video.list', 'video.publish'],
  metaCallbacks: false,
  endedMessage: 'TikTok 로그인이 끝났습니다(갱신 기간이 지났거나 TikTok에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.',
  authorizeUrl({ appId }, redirectUri, state) {
    const url = new URL(endpoints.authorize)
    url.searchParams.set('client_key', appId)
    url.searchParams.set('scope', this.scope.join(','))
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)
    return url.href
  },
  async exchange(app, code, redirectUri) {
    const data = await tiktokRequest<TokenResponse>('/v2/oauth/token/', {
      form: { client_key: app.appId, client_secret: app.appSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri },
    })
    const { token, expiresAt } = bundleOf(data)
    const granted = grantedOf(data.scope)
    const user = await userInfo(data.access_token as string, granted)
    const username = await usernameOf(data.access_token as string, granted)
    const profile = profileOf(user, handleOf(user, username), 0)
    return [{
      externalId: profile.externalId,
      handle: profile.handle,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      token,
      expiresAt,
      // open_id는 이 앱에서만 쓰는 번호다. 고유값(union_id)과 따로 둔다(지금 게시·지표 API는 토큰만으로 부른다).
      extra: { open_id: user.open_id, ...(data.scope && { scope: data.scope }) },
    }]
  },
  async refresh(app, token) {
    const bundle = unpackTikTokToken(token)
    // 공통 흐름은 받은 지 한 시간(refreshAfter)이 지나면 부른다. 접근 토큰이 3시간 넘게 남았으면 TikTok에 묻지 않고
    // 같은 묶음과 같은 끝나는 때를 돌려준다. 공통 흐름은 그것을 그대로 다시 저장하고 받은 때(issued_at)만 지금으로 바꾸므로,
    // 한 시간 뒤에 다시 이 검사를 한다. 끝나는 때(re)를 모르는 예전 묶음은 한 번 갱신해 새 묶음으로 바꾼다.
    if (bundle.r && bundle.re && bundle.ae - Date.now() > REFRESH_BEFORE) return { token, expiresAt: bundle.re }
    if (!app) throw new ConnectorError('관리자가 TikTok 앱 설정을 지워 TikTok 토큰을 갱신할 수 없습니다.')
    if (!bundle.r) throw new TikTokApiError(400, 'invalid_grant', '갱신 토큰이 없습니다.')
    const data = await tiktokRequest<TokenResponse>('/v2/oauth/token/', {
      form: { client_key: app.appId, client_secret: app.appSecret, grant_type: 'refresh_token', refresh_token: bundle.r },
    })
    // 갱신 토큰은 회전한다: 새것을 저장한다(옛것은 TikTok이 바로 무효로 만든다).
    return bundleOf(data, bundle.r)
  },
  // 계정이 끝나는 때가 갱신 토큰 기준(최대 1년)이라 늘 '끝나기 전 구간'에 들게 하고, 받은 지 한 시간이 지나면 refresh를 부른다.
  // 실제로 TikTok에 갱신을 요청하는 것은 접근 토큰이 3시간 안쪽으로 남았을 때뿐이다(refresh 안에서 거른다).
  refreshWithin: 400 * DAY,
  refreshAfter: 60 * MINUTE,
  isTokenInvalid: (error) => error instanceof TikTokApiError && error.code === 'invalid_grant',
  explain,
}
