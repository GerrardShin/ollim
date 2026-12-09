// YouTube 커넥터. 로그인한 사람의 채널에 동영상 1개를 올리고, 채널·최근 영상 지표를 받는다.
// 로그인은 Google OAuth 2.0(웹 서버 앱)이다. 로그인 흐름은 social-oauth.ts가 이 파일의 youtubeProvider로 하고,
// 여기서는 받은 토큰으로 YouTube Data API v3를 부른다.
//
// 공식 문서(2026-12 확인)
// - 로그인: https://developers.google.com/identity/protocols/oauth2/web-server
//   인가 화면(accounts.google.com/o/oauth2/v2/auth) → 코드 → oauth2.googleapis.com/token에서 접근 토큰(약 1시간)과
//   갱신 토큰(access_type=offline). prompt=consent로 다시 연결할 때도 갱신 토큰을 새로 받는다.
//   갱신 토큰은 6개월 동안 안 쓰거나, 사용자가 권한을 거두거나, 동의 화면이 '테스트' 상태(외부)면 7일 뒤 끝난다.
//   사용자는 동의 화면에서 권한을 일부만 고를 수 있으므로 토큰 응답의 scope로 실제로 받은 권한을 확인한다.
// - 업로드: https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
//   POST /upload/youtube/v3/videos?uploadType=resumable → Location(업로드 세션 주소) → PUT 파일.
//   중간에 끊기면 같은 세션에 'Content-Range: bytes */크기'로 물어 이어 올린다(같은 세션이라 영상이 두 개 생기지 않는다).
// - 할당량: https://developers.google.com/youtube/v3/determine_quota_cost
//   2026년 6월부터 videos.insert는 따로 셈한다(프로젝트마다 하루 100번, 한 번에 1). 그 밖의 호출은 합쳐 하루 10,000단위
//   (channels.list·playlistItems.list·videos.list는 1단위). 더 쓰려면 YouTube API 서비스 감사(Audit and Quota Extension)를 받는다.
// - 2020년 7월 28일 뒤에 만든 미검증 API 프로젝트로 올린 영상은 비공개로 잠겼지만, 2026년 11월 2일 개정으로 이 잠금이 풀렸다
//   (videos 문서의 status.privacyStatus: "Videos uploaded from unverified API projects are not restricted to private viewing mode.").
//   그래도 채널 설정 등으로 비공개가 될 수 있어, 응답의 공개 상태가 요청과 다르면 기록에 남긴다.
//
// 갱신 토큰을 두는 곳
// 공통 흐름(social-oauth.ts)은 자격 증명의 token 하나만 저장하고, 갱신할 때도 provider.refresh(app, token)에 그 값만 넘긴다.
// 그래서 token 자리에 접근 토큰·갱신 토큰·접근 토큰이 끝나는 때를 함께 묶은 값('yt1.' + base64url(JSON))을 둔다.
// - 계정의 끝나는 때(auth_expires_at)는 접근 토큰(1시간)이 아니라 갱신 토큰 기준(마지막 사용 + 6개월, 시간 제한 허락이면 그 시각)이다.
//   접근 토큰 기준으로 두면 한 시간 동안 아무도 안 쓴 계정은 공통 흐름이 '끝났다'로 보고 갱신도 해 보지 않는다.
// - refreshWithin을 아주 길게, refreshAfter를 30분으로 두어 '발급 30분이 지나면 쓸 때 갱신'하게 한다.
//   그러면 커넥터가 받는 접근 토큰은 늘 30분쯤 남아 있다(큰 파일을 올리는 동안 끝나지 않게).
// - 갱신이 잠깐 실패하면 공통 흐름은 저장된 값을 그대로 준다. 그 안의 접근 토큰이 이미 끝났으면 YouTube에 보내지 않고
//   '잠시 뒤 다시'로 멈춘다(끝난 토큰으로 401을 받아 계정이 '다시 연결 필요'로 바뀌지 않게).

import { composedText } from '../networks.ts'
import type { SocialProvider } from '../social-oauth.ts'
import { ConnectorError } from './types.ts'
import type { LiveAccountRef, LiveConnector, PostSnapshot, ProfileSnapshot, PublishInput } from './types.ts'

const LABEL = 'YouTube'
const TIMEOUT = 30_000
const MINUTE = 60_000
const DAY = 86_400_000
/** 갱신 토큰은 6개월 동안 안 쓰면 끝난다. 쓸 때마다 다시 센다. */
const REFRESH_IDLE = 180 * DAY

/**
 * 받을 권한(가장 좁은 것 둘).
 * - youtube.upload: 동영상 올리기(videos.insert). 'youtube'·'youtube.force-ssl'은 수정·삭제까지 되므로 받지 않는다.
 * - youtube.readonly: 내 채널(channels.list mine=true)·업로드 목록·영상 지표 읽기. youtube.upload만으로는 channels.list를 부를 수 없다.
 */
export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly']

interface Endpoints {
  authorize: string
  token: string
  revoke: string
  /** Data API(…/youtube/v3/…) */
  api: string
  /** 업로드(…/upload/youtube/v3/videos) */
  upload: string
  /** 파일 PUT 한 번을 기다리는 시간(ms). 게시 전체 마감(publishBudgetMs)을 넘지 않게 줄여서 쓴다. */
  uploadTimeoutMs: number
  /**
   * 게시 하나 전체(세션 열기·파일 보내기·이어 올리기 포함)에 쓰는 최대 시간(ms).
   * 게시 점유 시간(planner, 20분)보다 짧아야 한다. 넘기면 올라갔을 수 있어 다시 시도하지 않는다.
   */
  publishBudgetMs: number
  /** 끊긴 업로드를 이어 올리는 최대 횟수 */
  resumeAttempts: number
  /** 이어 올리기 전 기다리는 시간(ms). 횟수마다 두 배로 늘린다. */
  resumeBackoffMs: number
}

const DEFAULT_ENDPOINTS: Endpoints = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com',
  upload: 'https://www.googleapis.com',
  uploadTimeoutMs: 15 * MINUTE,
  publishBudgetMs: 15 * MINUTE,
  resumeAttempts: 3,
  resumeBackoffMs: 2_000,
}

let endpoints: Endpoints = DEFAULT_ENDPOINTS

/** 테스트 전용: 진짜 Google 대신 가짜 서버를 쓰고 기다리는 시간을 줄인다. null이면 되돌린다. */
export function setYouTubeTestEndpoints(next: Partial<Endpoints> | null) {
  endpoints = next ? { ...DEFAULT_ENDPOINTS, ...next } : DEFAULT_ENDPOINTS
}

// ───────────── 요청과 오류 ─────────────

/** YouTube Data API 오류({ error: { code, message, errors: [{ reason }] } }) */
export class YouTubeApiError extends Error {
  status: number
  reason: string
  constructor(status: number, reason: string, message: string) {
    super(message)
    this.status = status
    this.reason = reason
  }
}

/** Google 토큰 서버 오류({ error: 'invalid_grant', error_description }) */
export class GoogleOAuthError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** 답을 받지 못했다(네트워크·시간 초과). 올리기 중이면 올라갔는지 모른다. */
class YouTubeNetworkError extends ConnectorError {}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT'
  token?: string
  params?: Record<string, string | number | boolean | undefined>
  json?: unknown
  form?: Record<string, string>
  bytes?: Uint8Array
  contentType?: string
  headers?: Record<string, string>
  timeout?: number
  /** 308(이어 올리기 미완료)을 오류로 보지 않는다 */
  allowIncomplete?: boolean
  /** 토큰 서버 요청이면 오류를 GoogleOAuthError로 */
  oauth?: boolean
}

interface Reply {
  status: number
  data: any
  headers: Headers
}

async function googleRequest(target: string, options: RequestOptions = {}): Promise<Reply> {
  const url = new URL(target)
  for (const [key, value] of Object.entries(options.params ?? {})) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
  }
  const headers: Record<string, string> = { accept: 'application/json', ...options.headers }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  let body: BodyInit | undefined
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json; charset=UTF-8'
    body = JSON.stringify(options.json)
  } else if (options.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams(options.form)
  } else if (options.bytes) {
    headers['content-type'] = options.contentType ?? 'application/octet-stream'
    // fetch가 받는 형태(ArrayBuffer 기반)로 복사한다. 올림 첨부는 50MB까지라 부담이 크지 않다.
    body = new Uint8Array(options.bytes)
  }
  let response: Response
  try {
    response = await fetch(url, {
      method: options.method ?? (body ? 'POST' : 'GET'),
      headers,
      body,
      // 업로드 세션의 308은 '이어 올리기 미완료'이지 다른 곳으로 가라는 뜻이 아니다.
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeout ?? TIMEOUT),
    })
  } catch (error) {
    const name = (error as Error)?.name
    throw new YouTubeNetworkError(`${LABEL}(Google)에 연결하지 못했습니다(${name === 'TimeoutError' ? '시간 초과' : '네트워크 오류'}).`)
  }
  const text = await response.text().catch(() => '')
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (response.ok || (options.allowIncomplete && response.status === 308)) return { status: response.status, data, headers: response.headers }
  if (options.oauth) {
    const code = typeof data?.error === 'string' ? data.error : ''
    throw new GoogleOAuthError(response.status, code, String(data?.error_description ?? (code || `HTTP ${response.status}`)))
  }
  const nested = data && typeof data.error === 'object' ? data.error : null
  throw new YouTubeApiError(
    response.status,
    String(nested?.errors?.[0]?.reason ?? nested?.status ?? ''),
    String(nested?.message ?? `HTTP ${response.status}`),
  )
}

const api = (path: string, options: RequestOptions = {}) => googleRequest(`${endpoints.api}${path}`, options)

/** YouTube·Google 오류를 사람이 읽을 문장으로 바꾼다. 다시 연결해야 하는 오류면 auth가 true다. */
function explain(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error
  if (error instanceof GoogleOAuthError) {
    if (error.code === 'invalid_grant') {
      return new ConnectorError(`${LABEL} 로그인이 끝났습니다(Google에서 권한을 거뒀거나 오래 쓰지 않았습니다). 계정 연결 화면에서 다시 연결해 주세요.`, true)
    }
    if (error.code === 'invalid_client' || error.code === 'unauthorized_client') {
      return new ConnectorError(`Google이 ${LABEL} 앱 설정(클라이언트 ID·보안 비밀번호)을 받지 않았습니다. 관리자가 설정 › 내 계정에서 값을 확인해 주세요.`)
    }
    return new ConnectorError(`Google 로그인 서버가 요청을 받지 않았습니다: ${error.message}`)
  }
  if (error instanceof YouTubeApiError) {
    const reason = error.reason
    if (error.status === 401) {
      return new ConnectorError(`${LABEL} 로그인이 끝났거나 권한이 없습니다. 계정 연결 화면에서 다시 연결해 주세요. (${error.message})`, true)
    }
    if (reason === 'insufficientPermissions' || reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') {
      return new ConnectorError(`${LABEL} 권한이 모자랍니다. 다시 연결할 때 Google 동의 화면의 권한을 모두 체크해 주세요.`, true)
    }
    if (reason === 'youtubeSignupRequired' || reason === 'channelNotFound') {
      return new ConnectorError(`이 Google 계정에 ${LABEL} 채널이 없습니다. YouTube에서 채널을 만든 뒤 다시 연결해 주세요.`, true)
    }
    if (reason === 'quotaExceeded') {
      return new ConnectorError(`${LABEL} API 하루 할당량을 다 썼습니다(영상 올리기는 프로젝트마다 하루 100번). 미국 태평양 시간 자정에 다시 채워집니다.`)
    }
    if (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded' || error.status === 429) {
      return new ConnectorError(`${LABEL} 요청이 너무 잦습니다. 잠시 뒤에 다시 시도합니다.`)
    }
    if (reason === 'uploadLimitExceeded') return new ConnectorError(`이 채널의 하루 업로드 한도에 걸렸습니다(YouTube 채널 제한). 내일 다시 올려 주세요.`)
    if (reason === 'invalidTitle') return new ConnectorError(`${LABEL}가 영상 제목을 받지 않았습니다. 문구 첫 줄(제목)을 확인해 주세요.`)
    if (reason === 'invalidDescription') return new ConnectorError(`${LABEL}가 영상 설명을 받지 않았습니다. 문구를 확인해 주세요.`)
    if (error.status === 403) return new ConnectorError(`${LABEL}가 이 채널에 올리는 것을 허락하지 않았습니다. YouTube Studio에서 채널 상태를 확인해 주세요. (${error.message})`)
    return new ConnectorError(`${LABEL}가 요청을 받지 않았습니다: ${error.message}`)
  }
  return new ConnectorError(`${LABEL} 처리 중 오류가 났습니다: ${(error as Error)?.message ?? error}`)
}

// ───────────── 토큰 묶음 ─────────────

interface TokenBundle {
  /** 접근 토큰 */
  a: string
  /** 갱신 토큰 */
  r: string
  /** 접근 토큰이 끝나는 때(ms) */
  e: number
  /** 시간 제한으로 허락했으면 갱신 토큰이 끝나는 때(ms) */
  x?: number
}

const BUNDLE_PREFIX = 'yt1.'

const packToken = (bundle: TokenBundle) => BUNDLE_PREFIX + Buffer.from(JSON.stringify(bundle), 'utf8').toString('base64url')

function unpackToken(value: string): TokenBundle | null {
  if (!value.startsWith(BUNDLE_PREFIX)) return null
  try {
    const bundle = JSON.parse(Buffer.from(value.slice(BUNDLE_PREFIX.length), 'base64url').toString('utf8')) as TokenBundle
    return typeof bundle?.a === 'string' && typeof bundle.r === 'string' ? bundle : null
  } catch {
    return null
  }
}

/** 계정의 끝나는 때: 갱신 토큰 기준(마지막 사용 + 6개월, 시간 제한 허락이면 그 시각 중 이른 쪽) */
const sessionEnd = (now: number, hard?: number) => (hard ? Math.min(hard, now + REFRESH_IDLE) : now + REFRESH_IDLE)

const seconds = (value: unknown) => (Number(value) > 0 ? Number(value) * 1000 : 0)

/** 커넥터가 쓸 접근 토큰. 묶음이 아니면(테스트에서 바로 넘긴 토큰 등) 그대로 쓴다. */
async function tokenOf(account: LiveAccountRef): Promise<string> {
  if (!account.accessToken) throw new ConnectorError(`${LABEL} 로그인 정보가 없습니다. 계정 연결 화면에서 다시 연결해 주세요.`, true)
  const raw = await account.accessToken()
  const bundle = unpackToken(raw)
  if (!bundle) return raw
  if (bundle.e && bundle.e - Date.now() < MINUTE) {
    // 갱신이 잠깐 실패해 끝난 접근 토큰이 왔다. 보내면 401로 '다시 연결'이 되니 여기서 멈추고 다음에 다시 갱신한다.
    throw new ConnectorError(`${LABEL} 접근 토큰을 새로 받지 못했습니다(Google 토큰 서버에 닿지 못했거나 관리자가 ${LABEL} 앱 설정을 지웠습니다). 잠시 뒤에 다시 시도합니다.`)
  }
  return bundle.a
}

// ───────────── 채널·지표 ─────────────

interface Channel {
  id: string
  snippet?: { title?: string; customUrl?: string; thumbnails?: Record<string, { url?: string }> }
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean; videoCount?: string }
  contentDetails?: { relatedPlaylists?: { uploads?: string } }
}

/** 토큰 주인의 채널(channels.list mine=true, 1단위). 채널이 없으면 null */
async function myChannel(token: string): Promise<Channel | null> {
  const { data } = await api('/youtube/v3/channels', { token, params: { part: 'snippet,statistics,contentDetails', mine: true } })
  const channel = data?.items?.[0]
  return channel?.id ? (channel as Channel) : null
}

const thumbnailOf = (thumbnails: Record<string, { url?: string }> | undefined) =>
  thumbnails?.medium?.url ?? thumbnails?.high?.url ?? thumbnails?.default?.url ?? ''

/** 핸들: customUrl('@ollimcafe')에서 @를 뗀 것. 없으면 채널 ID */
const handleOf = (channel: Channel) => (channel.snippet?.customUrl ?? '').replace(/^@/, '').trim() || channel.id

const count = (value: string | undefined): number | null => {
  const n = Number(value)
  return value !== undefined && Number.isFinite(n) ? n : null
}

function profileOf(channel: Channel, knownFollowers = 0): ProfileSnapshot {
  const stats = channel.statistics
  const subscribers = stats?.hiddenSubscriberCount ? null : count(stats?.subscriberCount)
  return {
    externalId: channel.id,
    handle: handleOf(channel),
    displayName: channel.snippet?.title ?? '',
    avatarUrl: thumbnailOf(channel.snippet?.thumbnails),
    // 구독자 수를 숨긴 채널은 숫자를 주지 않는다. 저장된 값을 그대로 둔다.
    followers: subscribers ?? knownFollowers,
    following: 0,
    postsCount: count(stats?.videoCount) ?? 0,
  }
}

interface Video {
  id: string
  snippet?: { title?: string; description?: string; publishedAt?: string; thumbnails?: Record<string, { url?: string }> }
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string }
  status?: { uploadStatus?: string; privacyStatus?: string }
}

const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`

function postOf(video: Video): PostSnapshot {
  const title = video.snippet?.title ?? ''
  const description = video.snippet?.description ?? ''
  const views = count(video.statistics?.viewCount)
  const published = Date.parse(video.snippet?.publishedAt ?? '')
  return {
    externalId: video.id,
    url: watchUrl(video.id),
    // 올림이 올린 영상은 설명에 문구 전체(제목 줄 포함)가 들어 있다.
    text: description.startsWith(title) && description ? description : [title, description].filter(Boolean).join('\n\n'),
    kind: 'video',
    thumbnail: thumbnailOf(video.snippet?.thumbnails),
    publishedAt: Number.isFinite(published) ? published : Date.now(),
    likes: count(video.statistics?.likeCount) ?? 0,
    comments: count(video.statistics?.commentCount) ?? 0,
    shares: 0,
    saves: 0,
    // Data API는 노출 수를 주지 않는다. Threads·Instagram처럼 조회 수를 노출 칸에도 넣는다.
    impressions: views,
    reach: null,
    videoViews: views,
    clicks: 0,
  }
}

/** 최근 업로드 영상(업로드 재생목록 25개 → videos.list). 2단위 */
async function recentVideos(token: string, uploads: string): Promise<PostSnapshot[]> {
  let list: Reply
  try {
    list = await api('/youtube/v3/playlistItems', { token, params: { part: 'contentDetails', playlistId: uploads, maxResults: 25 } })
  } catch (error) {
    // 영상이 하나도 없는 채널은 업로드 재생목록이 없다고(404) 할 수 있다.
    if (error instanceof YouTubeApiError && error.status === 404) return []
    throw error
  }
  const ids = ((list.data?.items ?? []) as { contentDetails?: { videoId?: string } }[])
    .map((item) => item.contentDetails?.videoId)
    .filter((id): id is string => !!id)
  if (ids.length === 0) return []
  const { data } = await api('/youtube/v3/videos', { token, params: { part: 'snippet,statistics,status', id: ids.join(','), maxResults: 50 } })
  return ((data?.items ?? []) as Video[])
    .filter((video) => video.id && !['failed', 'rejected', 'deleted'].includes(video.status?.uploadStatus ?? ''))
    .map(postOf)
}

// ───────────── 게시 ─────────────

/** 업로드 크기 상한(YouTube: 256GiB). 올림 첨부는 50MB까지라 실제로는 걸리지 않는다. */
export const YOUTUBE_VIDEO_MAX = 256 * 1024 ** 3

/** 첨부를 YouTube에 올릴 수 있는지 미리 본다. 동영상만(video/*) 받는다. */
export function youtubeMediaProblem(media: { kind: 'image' | 'video'; mime: string; size?: number }): string | null {
  if (media.kind !== 'video') return 'YouTube에는 동영상만 올릴 수 있습니다. 사진은 빼 주세요.'
  if (!/^video\/[\w.+-]+$/.test(media.mime)) return 'YouTube에는 동영상 파일(MP4·MOV·WebM 등)만 올릴 수 있습니다.'
  if (media.size !== undefined && media.size <= 0) return '빈 동영상 파일은 올릴 수 없습니다.'
  if (media.size !== undefined && media.size > YOUTUBE_VIDEO_MAX) return 'YouTube는 동영상 한 개에 256GB까지 받습니다.'
  return null
}

const charCount = (text: string) => Array.from(text).length

/** 제목: 문구의 첫 줄(빈 줄 건너뜀) */
const titleOf = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''

/** 설명: 문구 전체 + 링크(앞뒤 공백만 뗀다) */
const descriptionOf = (text: string, link: string) => composedText(text, link).trim()

/** 설명 한도: UTF-8 5,000바이트(videos 문서의 snippet.description). 한글은 한 글자가 3바이트라 1,666자쯤이다. */
export const YOUTUBE_DESCRIPTION_MAX_BYTES = 5000

/**
 * 문구를 YouTube 제목(첫 줄, 100자)·설명(전체 + 링크, 5,000바이트)으로 쓸 수 있는지 본다.
 * YouTube 개발자 정책은 사용자가 쓴 제목·설명을 동의 없이 바꾸지 못하게 하므로, 자르거나 글자를 바꾸지 않고 미리 막는다.
 */
export function youtubeTextProblem(text: string, link = ''): string | null {
  const title = titleOf(text)
  if (!title) return 'YouTube 영상 제목이 없습니다. 문구 첫 줄에 제목을 써 주세요.'
  if (charCount(title) > 100) return `YouTube 영상 제목(문구 첫 줄)은 100자까지입니다(지금 ${charCount(title)}자). 첫 줄을 줄이거나 줄을 바꿔 주세요.`
  const description = descriptionOf(text, link)
  if (/[<>]/.test(description)) return 'YouTube 제목·설명에는 < > 기호를 쓸 수 없습니다. 빼거나 다른 기호로 바꿔 주세요.'
  const bytes = Buffer.byteLength(description, 'utf8')
  if (bytes > YOUTUBE_DESCRIPTION_MAX_BYTES) {
    return `YouTube 영상 설명(문구 전체와 링크)은 5,000바이트까지입니다(지금 ${bytes.toLocaleString('ko-KR')}바이트, ${charCount(description).toLocaleString('ko-KR')}자). ` +
      '한글은 한 글자가 3바이트라 1,600자쯤까지 쓸 수 있습니다. 문구를 줄여 주세요.'
  }
  return null
}

/** 업로드 세션 주소는 로그인 토큰을 함께 보내므로 Google 주소(또는 테스트의 가짜 업로드 서버)일 때만 쓴다. */
function checkSession(location: string | null): string {
  if (!location) throw new ConnectorError(`${LABEL}가 업로드할 곳을 알려 주지 않았습니다.`)
  let target: URL
  try {
    target = new URL(location)
  } catch {
    throw new ConnectorError(`${LABEL}가 알려 준 업로드 주소를 읽지 못했습니다.`)
  }
  const google = target.protocol === 'https:' && (target.hostname === 'googleapis.com' || target.hostname.endsWith('.googleapis.com'))
  if (!google && target.origin !== new URL(endpoints.upload).origin) throw new ConnectorError(`${LABEL}가 알려 준 업로드 주소가 Google 주소가 아닙니다.`, false, false)
  return target.href
}

/** 308의 Range('bytes=0-1234')로 다음에 보낼 첫 바이트를 구한다. Range가 없으면 아무것도 받지 않은 것이다. */
const nextByte = (range: string | null) => {
  const match = /bytes=\d+-(\d+)/.exec(range ?? '')
  return match ? Number(match[1]) + 1 : 0
}

/** 끊겨서 이어 올릴 수 있는 실패인지(답을 못 받았거나 500·502·503·504) */
const resumable = (error: unknown) =>
  error instanceof YouTubeNetworkError || (error instanceof YouTubeApiError && [500, 502, 503, 504].includes(error.status))

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const ambiguous = (detail: string) =>
  new ConnectorError(
    `${LABEL}에 영상을 올리는 마지막 단계에서 답을 받지 못했습니다(${detail}). 같은 영상이 두 번 올라가지 않도록 다시 시도하지 않았습니다. YouTube Studio에서 올라갔는지 확인한 뒤 필요하면 다시 게시해 주세요.`,
    false,
    false,
  )

/** 마감 시각까지 남은 시간 안에서 기다릴 시간(ms) */
const within = (deadline: number, ms: number) => Math.max(1, Math.min(ms, deadline - Date.now()))

const overBudget = (detail: string) =>
  new ConnectorError(
    `${LABEL}에 영상을 올리는 데 정한 시간(${Math.max(1, Math.ceil(endpoints.publishBudgetMs / MINUTE))}분)을 넘겨 멈췄습니다${detail ? `(${detail})` : ''}. ` +
      '이미 올라갔을 수 있어 같은 영상이 두 번 올라가지 않도록 다시 시도하지 않았습니다. YouTube Studio에서 올라갔는지 확인한 뒤 필요하면 다시 게시해 주세요.',
    false,
    false,
  )

/**
 * 파일을 업로드 세션에 보낸다. 끊기면 같은 세션에 받은 만큼을 물어 나머지를 보낸다(같은 세션이라 영상이 두 개 생기지 않는다).
 * 끝까지 확인하지 못하거나 마감 시각(deadline)을 넘기면 다시 시도하지 않는 오류로 멈춘다.
 * 이어 올리기 전에는 접근 토큰을 다시 받는다(nextToken, 긴 업로드 중에 끝나지 않게). 못 받으면 쓰던 토큰으로 계속한다.
 */
async function sendFile(session: string, firstToken: string, nextToken: () => Promise<string>, data: Buffer, mime: string, deadline: number): Promise<any> {
  const size = data.length
  let token = firstToken
  let start = 0
  let last = ''
  for (let attempt = 0; ; attempt += 1) {
    if (Date.now() >= deadline) throw overBudget(last)
    try {
      const reply = await googleRequest(session, {
        method: 'PUT',
        token,
        bytes: data.subarray(start),
        contentType: mime,
        headers: start > 0 ? { 'content-range': `bytes ${start}-${size - 1}/${size}` } : {},
        timeout: within(deadline, endpoints.uploadTimeoutMs),
        allowIncomplete: true,
      })
      if (reply.status !== 308) return reply.data
      start = nextByte(reply.headers.get('range'))
      last = '파일 일부만 받음'
    } catch (error) {
      if (!resumable(error)) {
        // 로그인 문제나 요청·파일 문제(4xx)는 YouTube가 받지 않은 것이다. 다시 해도 같으니 멈춘다(로그인 문제는 다시 연결).
        const known = explain(error)
        if (known.auth) throw known
        throw new ConnectorError(known.message, false, false)
      }
      last = (error as Error).message
    }
    if (attempt >= endpoints.resumeAttempts) throw ambiguous(last)
    const wait = endpoints.resumeBackoffMs * 2 ** attempt
    if (Date.now() + wait >= deadline) throw overBudget(last)
    await sleep(wait)
    token = await nextToken().catch(() => token)
    // 세션에 얼마나 받았는지 묻는다. 이미 다 받았으면 올렸을 때와 같은 답(영상 정보)이 온다.
    try {
      const status = await googleRequest(session, {
        method: 'PUT', token, headers: { 'content-range': `bytes */${size}` }, allowIncomplete: true, timeout: within(deadline, TIMEOUT),
      })
      if (status.status !== 308) return status.data
      start = nextByte(status.headers.get('range'))
    } catch (error) {
      if (error instanceof YouTubeApiError && error.status === 404) {
        throw new ConnectorError(`${LABEL} 업로드 세션이 끝났습니다. 영상이 올라가지 않았을 가능성이 크지만, 같은 영상이 두 번 올라가지 않도록 다시 시도하지 않았습니다. YouTube Studio에서 확인한 뒤 다시 게시해 주세요.`, false, false)
      }
      if (!resumable(error)) {
        const known = explain(error)
        if (known.auth) throw known
        throw ambiguous(known.message)
      }
      last = (error as Error).message
    }
  }
}

export const youtube: LiveConnector = {
  async connect() {
    throw new ConnectorError('YouTube는 계정 연결 화면의 Google 로그인으로 연결합니다.')
  },

  async fetchAccount(account) {
    try {
      const token = await tokenOf(account)
      const channel = await myChannel(token)
      if (!channel) throw new ConnectorError(`이 Google 계정에 ${LABEL} 채널이 없습니다. YouTube에서 채널을 만든 뒤 다시 연결해 주세요.`, true)
      const uploads = channel.contentDetails?.relatedPlaylists?.uploads
      const posts = uploads ? await recentVideos(token, uploads) : []
      return { profile: profileOf(channel, account.followers ?? 0), posts, inbox: [] }
    } catch (error) {
      throw explain(error)
    }
  },

  async publish(account, input: PublishInput) {
    if (input.media.length !== 1) throw new ConnectorError('YouTube에는 동영상을 꼭 한 개만 붙여 주세요.')
    const media = input.media[0]
    const problem = youtubeMediaProblem({ kind: media.kind, mime: media.mime, size: media.data.length })
    if (problem) throw new ConnectorError(problem)
    const textProblem = youtubeTextProblem(input.text, input.link)
    if (textProblem) throw new ConnectorError(textProblem, false, false)
    // 게시 전체의 마감 시각. 플래너가 잡아 두는 시간(20분) 안에 끝나거나 멈춰야 같은 영상이 두 번 올라가지 않는다.
    const deadline = Date.now() + endpoints.publishBudgetMs
    try {
      const token = await tokenOf(account)
      const body = {
        snippet: { title: titleOf(input.text), description: descriptionOf(input.text, input.link) },
        // 아동용 여부는 YouTube가 꼭 묻는 값이다. 올림은 가게·브랜드 홍보 영상을 올리므로 '아동용 아님'으로 올린다.
        status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
      }
      let session: string
      try {
        const init = await googleRequest(`${endpoints.upload}/upload/youtube/v3/videos`, {
          method: 'POST',
          token,
          params: { uploadType: 'resumable', part: 'snippet,status' },
          headers: { 'x-upload-content-length': String(media.data.length), 'x-upload-content-type': media.mime },
          json: body,
          timeout: within(deadline, TIMEOUT),
        })
        session = checkSession(init.headers.get('location'))
      } catch (error) {
        // 세션을 여는 단계에서는 아직 파일을 보내지 않아 영상이 생기지 않는다. 한도·잠깐 오류·네트워크는 다시 시도하고,
        // 요청 내용 문제(4xx)는 다시 해도 같으니 멈춘다.
        const known = explain(error)
        if (known.auth || resumable(error) || error instanceof ConnectorError) throw known
        if (error instanceof YouTubeApiError && (error.status === 429 || ['quotaExceeded', 'rateLimitExceeded', 'userRateLimitExceeded'].includes(error.reason))) throw known
        throw new ConnectorError(known.message, false, false)
      }
      const video = await sendFile(session, token, () => tokenOf(account), media.data, media.mime, deadline)
      const id = typeof video?.id === 'string' ? video.id : ''
      const privacy = video?.status?.privacyStatus
      if (privacy && privacy !== 'public') {
        console.warn(`${LABEL} 영상이 공개가 아니라 '${privacy}'로 올라갔습니다(${id}). 채널 설정이나 YouTube 검토 때문일 수 있습니다. YouTube Studio에서 확인해 주세요.`)
      }
      // 올라간 뒤에는 번호를 못 받아도 실패로 치지 않는다(다시 시도하면 같은 영상이 두 번 올라간다).
      return {
        externalId: id || `youtube-unknown-${Date.now()}`,
        url: id ? watchUrl(id) : `https://www.youtube.com/channel/${encodeURIComponent(account.externalId)}/videos`,
      }
    } catch (error) {
      throw explain(error)
    }
  },

  async reply() {
    throw new ConnectorError('YouTube 댓글 답장은 지원하지 않습니다. YouTube Studio에서 답장해 주세요.')
  },
}

// ───────────── 로그인(소셜 로그인 공통 흐름에 넘기는 YouTube 몫) ─────────────

/**
 * networks.ts의 SOCIAL_NETWORKS에 'youtube'가 들어가기 전에도 타입 검사가 지나가도록 network만 따로 적는다.
 * 'youtube'가 들어가면 이 값은 그대로 SocialProvider로 쓸 수 있다(registerSocialProvider(youtubeProvider)).
 */
export type YouTubeProvider = Omit<SocialProvider, 'network'> & { network: 'youtube' }

interface TokenReply {
  access_token?: string
  expires_in?: number
  refresh_token?: string
  refresh_token_expires_in?: number
  scope?: string
}

const tokenRequest = (form: Record<string, string>) =>
  googleRequest(endpoints.token, { method: 'POST', form, oauth: true }).then((reply) => (reply.data ?? {}) as TokenReply)

/**
 * YouTube(Google) 로그인. 인가 화면 → 코드 → 접근 토큰(약 1시간) + 갱신 토큰.
 * 권한은 YOUTUBE_SCOPES(업로드, 읽기) 둘뿐이다. 동의 화면에서 하나라도 빼면 연결하지 않는다.
 */
export const youtubeProvider: YouTubeProvider = {
  network: 'youtube',
  label: LABEL,
  idLabel: 'Google OAuth 클라이언트 ID',
  secretLabel: 'Google OAuth 클라이언트 보안 비밀번호',
  env: { id: 'YOUTUBE_CLIENT_ID', secret: 'YOUTUBE_CLIENT_SECRET' },
  idPattern: /^\d{6,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/,
  secretPattern: /^[A-Za-z0-9_-]{20,64}$/,
  scope: YOUTUBE_SCOPES,
  metaCallbacks: false,
  endedMessage:
    'YouTube 로그인이 끝났습니다(Google에서 권한을 거뒀거나, 6개월 넘게 쓰지 않았거나, Google 동의 화면이 아직 테스트 상태라 7일이 지났습니다). 계정 연결 화면에서 다시 연결해 주세요.',
  authorizeUrl({ appId }, redirectUri, state) {
    const url = new URL(endpoints.authorize)
    url.searchParams.set('client_id', appId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', YOUTUBE_SCOPES.join(' '))
    // 갱신 토큰을 받으려면 offline, 다시 연결할 때도 새 갱신 토큰을 받으려면 consent가 필요하다.
    url.searchParams.set('access_type', 'offline')
    url.searchParams.set('prompt', 'consent')
    url.searchParams.set('state', state)
    return url.href
  },
  async exchange(app, code, redirectUri) {
    const data = await tokenRequest({ grant_type: 'authorization_code', code, client_id: app.appId, client_secret: app.appSecret, redirect_uri: redirectUri })
    if (!data.access_token) throw new ConnectorError('Google이 접근 토큰을 돌려주지 않았습니다.')
    if (!data.refresh_token) throw new ConnectorError('Google이 갱신 토큰을 돌려주지 않았습니다. 다시 연결해 주세요.')
    const granted = new Set((data.scope ?? YOUTUBE_SCOPES.join(' ')).split(/\s+/))
    const missing = YOUTUBE_SCOPES.filter((scope) => !granted.has(scope))
    if (missing.length) {
      throw new ConnectorError(`YouTube 권한을 일부만 허락했습니다(빠진 것: ${missing.join(', ')}). 다시 연결할 때 Google 동의 화면의 권한을 모두 체크해 주세요.`)
    }
    const channel = await myChannel(data.access_token)
    if (!channel) return []
    const now = Date.now()
    const hard = seconds(data.refresh_token_expires_in) ? now + seconds(data.refresh_token_expires_in) : undefined
    const profile = profileOf(channel)
    return [{
      externalId: profile.externalId,
      handle: profile.handle,
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      token: packToken({ a: data.access_token, r: data.refresh_token, e: now + (seconds(data.expires_in) || 60 * MINUTE), ...(hard && { x: hard }) }),
      expiresAt: sessionEnd(now, hard),
    }]
  },
  async refresh(app, token) {
    const bundle = unpackToken(token)
    if (!bundle) throw new GoogleOAuthError(400, 'invalid_grant', '저장된 YouTube 토큰을 읽지 못했습니다.')
    if (!app) throw new ConnectorError(`관리자가 ${LABEL} 앱 설정을 지워 토큰을 갱신할 수 없습니다. 설정 › 내 계정에서 ${LABEL} 앱을 다시 등록해 주세요.`)
    const data = await tokenRequest({ grant_type: 'refresh_token', refresh_token: bundle.r, client_id: app.appId, client_secret: app.appSecret })
    if (!data.access_token) throw new ConnectorError('Google이 새 접근 토큰을 돌려주지 않았습니다.')
    const now = Date.now()
    const hard = seconds(data.refresh_token_expires_in) ? now + seconds(data.refresh_token_expires_in) : bundle.x
    return {
      token: packToken({ a: data.access_token, r: data.refresh_token || bundle.r, e: now + (seconds(data.expires_in) || 60 * MINUTE), ...(hard && { x: hard }) }),
      expiresAt: sessionEnd(now, hard),
    }
  },
  // 계정의 끝나는 때는 갱신 토큰 기준(최대 6개월 뒤)이라 언제나 '갱신할 때가 됐다' 안쪽에 둔다.
  // 실제로 갱신할지는 refreshAfter(접근 토큰 발급 30분 뒤)로 정한다.
  async revoke(token) {
    // 갱신 토큰을 취소하면 거기서 나온 접근 토큰도 함께 끝난다.
    const bundle = unpackToken(token)
    const value = bundle?.r ?? token
    // 토큰은 주소(쿼리)가 아니라 본문으로 보낸다(주소는 접속 기록에 남을 수 있다).
    await fetch(endpoints.revoke, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: value }),
      signal: AbortSignal.timeout(15_000),
    })
  },
  refreshWithin: 3650 * DAY,
  refreshAfter: 30 * MINUTE,
  isTokenInvalid: (error) => error instanceof GoogleOAuthError && error.code === 'invalid_grant',
  explain,
}
