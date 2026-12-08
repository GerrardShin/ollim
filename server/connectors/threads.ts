// Threads(Meta) 커넥터. 게시·지표 수집을 한다.
// 로그인은 Threads 로그인(OAuth)뿐이다. 로그인 흐름은 social-oauth.ts가 이 파일의 threadsProvider로 하고, 여기서는 받은 토큰으로 Graph API를 부른다.
//
// 공식 문서: https://developers.facebook.com/docs/threads
// - 게시는 두 단계다: 컨테이너 만들기(POST /{user-id}/threads) → 처리가 끝나면 올리기(POST /{user-id}/threads_publish).
// - 사진·동영상은 파일을 보내지 않고 공개 주소(image_url·video_url)를 넘긴다. Threads 서버가 그 주소에서 직접 받아 간다.
//   그래서 올림이 https 공개 주소(PUBLIC_URL)로 열려 있어야 첨부를 올릴 수 있다.
// - 글은 500자까지, 캐러셀은 2~20개, 프로필마다 24시간에 250건까지 올릴 수 있다.

import { composedText } from '../networks.ts'
import type { PostKind } from '../networks.ts'
import { ConnectorError } from './types.ts'
import type { SocialProvider } from '../social-oauth.ts'
import type { LiveAccountRef, LiveConnector, PostSnapshot, ProfileSnapshot, PublishInput, PublishMedia } from './types.ts'

const TIMEOUT = 20_000
/** Threads가 받는 사진·동영상 형식 */
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png'])
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime'])
export const THREADS_IMAGE_MAX = 8 * 1024 * 1024

interface Endpoints {
  graph: string
  authorize: string
  /** 컨테이너 상태를 다시 볼 때까지 기다리는 시간(ms). 사진·글 / 동영상 */
  pollMs: number
  videoPollMs: number
  /** 컨테이너 처리를 기다리는 최대 시간(ms). 사진·글 / 동영상 */
  waitMs: number
  videoWaitMs: number
  /** 한 번 게시하는 동안 기다리는 시간의 합 상한(ms). 게시 점유 시간(planner, 20분)보다 짧아야 한다. */
  totalWaitMs: number
}

const DEFAULT_ENDPOINTS: Endpoints = {
  graph: 'https://graph.threads.com',
  authorize: 'https://threads.com/oauth/authorize',
  pollMs: 3_000,
  videoPollMs: 10_000,
  waitMs: 2 * 60_000,
  videoWaitMs: 5 * 60_000,
  totalWaitMs: 15 * 60_000,
}

let endpoints: Endpoints = DEFAULT_ENDPOINTS

/** 테스트 전용: 진짜 Threads 대신 가짜 서버를 쓰고 기다리는 시간을 줄인다. null이면 되돌린다. */
export function setThreadsTestEndpoints(next: Partial<Endpoints> | null) {
  endpoints = next ? { ...DEFAULT_ENDPOINTS, ...next } : DEFAULT_ENDPOINTS
}

export const threadsEndpoints = () => endpoints

export class ThreadsApiError extends Error {
  status: number
  code: number | null
  type: string
  constructor(status: number, code: number | null, type: string, message: string) {
    super(message)
    this.status = status
    this.code = code
    this.type = type
  }

  /** 토큰이 끝났거나 권한이 없어 다시 연결해야 하는 오류인지(Graph API 오류 코드 190·102·10·200번대, HTTP 401) */
  get auth(): boolean {
    const code = this.code ?? 0
    return this.status === 401 || code === 190 || code === 102 || code === 10 || (code >= 200 && code < 300)
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST'
  params?: Record<string, string | number | boolean | undefined>
  token?: string
}

/**
 * Graph API를 부른다. GET은 주소 뒤에, POST는 본문(form)에 값을 넣는다. 토큰은 access_token 값으로 보낸다.
 * 오류 응답은 { error: { message, type, code } }와 { error_type, code, error_message } 두 모양을 모두 읽는다.
 */
export async function threadsRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const values = new URLSearchParams()
  for (const [key, value] of Object.entries(options.params ?? {})) {
    if (value !== undefined && value !== '') values.set(key, String(value))
  }
  if (options.token) values.set('access_token', options.token)
  const url = new URL(path, endpoints.graph)
  const init: RequestInit = { method, headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) }
  if (method === 'GET') {
    for (const [key, value] of values) url.searchParams.set(key, value)
  } else {
    init.body = values
  }
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    throw new ConnectorError(`Threads에 연결하지 못했습니다(${(error as Error).name === 'TimeoutError' ? '시간 초과' : '네트워크 오류'}).`)
  }
  const data = (await response.json().catch(() => null)) as Record<string, any> | null
  if (data === null || typeof data !== 'object') {
    if (response.ok) throw new ConnectorError(`Threads가 알 수 없는 응답을 보냈습니다(HTTP ${response.status}).`)
    throw new ThreadsApiError(response.status, null, '', `HTTP ${response.status}`)
  }
  const nested = typeof data.error === 'object' && data.error ? data.error : null
  if (!response.ok || nested) {
    const code = Number(nested?.code ?? data.code)
    throw new ThreadsApiError(
      response.status,
      Number.isFinite(code) ? code : null,
      String(nested?.type ?? data.error_type ?? ''),
      String(nested?.error_user_msg || nested?.message || data.error_message || `HTTP ${response.status}`),
    )
  }
  return data as T
}

/** Threads 오류를 사람이 읽을 문장으로 바꾼다. 다시 연결해야 하는 오류면 auth가 true다. */
export function explainThreads(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error
  if (error instanceof ThreadsApiError) {
    if (error.auth) {
      return new ConnectorError(`Threads 로그인이 끝났거나 권한이 없습니다. 계정 연결 화면에서 다시 연결해 주세요. (${error.message})`, true)
    }
    if (error.code === 4 || error.code === 17 || error.code === 32 || error.code === 613 || error.status === 429) {
      return new ConnectorError('Threads 요청 한도에 걸렸습니다. 잠시 뒤에 다시 시도합니다.')
    }
    return new ConnectorError(`Threads가 요청을 받지 않았습니다: ${error.message}`)
  }
  return new ConnectorError(`Threads 처리 중 오류가 났습니다: ${(error as Error)?.message ?? error}`)
}

async function tokenOf(account: LiveAccountRef): Promise<string> {
  if (!account.accessToken) throw new ConnectorError('Threads 로그인 정보가 없습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
  return account.accessToken()
}

// ───────────── 프로필·지표 ─────────────

interface ThreadsMe {
  id: string
  username: string
  name?: string
  threads_profile_picture_url?: string
}

/** 토큰 주인의 프로필. 팔로워 수는 따로(인사이트) 받는다. */
export async function threadsProfile(token: string): Promise<ProfileSnapshot> {
  const me = await threadsRequest<ThreadsMe>('/v1.0/me', { token, params: { fields: 'id,username,name,threads_profile_picture_url' } })
  if (!me.id || !me.username) throw new ConnectorError('Threads 프로필을 읽지 못했습니다.')
  return {
    externalId: String(me.id),
    handle: me.username,
    displayName: me.name ?? '',
    avatarUrl: me.threads_profile_picture_url ?? '',
    followers: 0,
    following: 0,
    postsCount: 0,
  }
}

interface InsightRow {
  name: string
  values?: { value: number }[]
  total_value?: { value: number }
}

const insightValue = (rows: InsightRow[], name: string): number | null => {
  const row = rows.find((r) => r.name === name)
  const value = row?.total_value?.value ?? row?.values?.at(-1)?.value
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 팔로워 수(threads_manage_insights 권한). 권한이 없는 등으로 못 받으면 null, 토큰 문제면 던진다. */
async function followersOf(token: string, userId: string): Promise<number | null> {
  try {
    const result = await threadsRequest<{ data: InsightRow[] }>(`/v1.0/${userId}/threads_insights`, { token, params: { metric: 'followers_count' } })
    return insightValue(result.data ?? [], 'followers_count')
  } catch (error) {
    if (error instanceof ThreadsApiError && error.code === 190) throw error
    return null
  }
}

interface ThreadsMedia {
  id: string
  media_type: string
  media_url?: string
  thumbnail_url?: string
  permalink?: string
  text?: string
  timestamp?: string
}

const KIND: Record<string, PostKind> = { TEXT_POST: 'text', IMAGE: 'image', VIDEO: 'video', CAROUSEL_ALBUM: 'carousel', AUDIO: 'video' }

/** '2026-12-07T12:00:00+0000'처럼 콜론 없는 시간대도 읽는다. */
export function parseThreadsTime(value: string | undefined): number {
  if (!value) return Date.now()
  const time = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  return Number.isFinite(time) ? time : Date.now()
}

/** 동시에 limit개까지만 돌린다(인사이트를 게시물마다 부르므로 한꺼번에 몰리지 않게). */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

async function postSnapshot(token: string, media: ThreadsMedia): Promise<PostSnapshot> {
  const kind = KIND[media.media_type] ?? 'text'
  let rows: InsightRow[] = []
  try {
    rows = (await threadsRequest<{ data: InsightRow[] }>(`/v1.0/${media.id}/insights`, { token, params: { metric: 'views,likes,replies,reposts,quotes,shares' } })).data ?? []
  } catch {
    // 지표를 못 받은 글도 목록에는 남긴다(권한이 없거나 아주 오래된 글).
  }
  const views = insightValue(rows, 'views')
  return {
    externalId: media.id,
    url: media.permalink ?? '',
    text: media.text ?? '',
    kind,
    thumbnail: kind === 'video' ? media.thumbnail_url ?? '' : media.media_url ?? '',
    publishedAt: parseThreadsTime(media.timestamp),
    likes: insightValue(rows, 'likes') ?? 0,
    comments: insightValue(rows, 'replies') ?? 0,
    shares: (insightValue(rows, 'reposts') ?? 0) + (insightValue(rows, 'quotes') ?? 0) + (insightValue(rows, 'shares') ?? 0),
    saves: 0,
    impressions: views,
    reach: null,
    videoViews: kind === 'video' ? views : null,
    clicks: 0,
  }
}

// ───────────── 게시 ─────────────

interface ContainerStatus {
  status?: 'EXPIRED' | 'ERROR' | 'FINISHED' | 'IN_PROGRESS' | 'PUBLISHED'
  error_message?: string
}

const CONTAINER_ERRORS: Record<string, string> = {
  FAILED_DOWNLOADING_VIDEO: 'Threads가 동영상 파일을 받아 가지 못했습니다.',
  FAILED_PROCESSING_VIDEO: 'Threads가 동영상을 처리하지 못했습니다.',
  INVALID_ASPEC_RATIO: '사진·동영상 비율이 Threads 규칙에 맞지 않습니다.',
  INVALID_ASPECT_RATIO: '사진·동영상 비율이 Threads 규칙에 맞지 않습니다.',
  INVALID_DURATION: '동영상 길이가 Threads 규칙에 맞지 않습니다(5분 이하).',
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 컨테이너 처리가 끝날 때까지 기다린다. 실패하거나 너무 오래 걸리면 던진다. */
async function waitReady(token: string, containerId: string, video: boolean, overall: number): Promise<void> {
  const deadline = Math.min(overall, Date.now() + (video ? endpoints.videoWaitMs : endpoints.waitMs))
  for (let first = true; ; first = false) {
    if (!first) await sleep(video ? endpoints.videoPollMs : endpoints.pollMs)
    const { status, error_message } = await threadsRequest<ContainerStatus>(`/v1.0/${containerId}`, { token, params: { fields: 'status,error_message' } })
    if (status === 'FINISHED' || status === 'PUBLISHED' || status === undefined) return
    if (status === 'ERROR') {
      throw new ConnectorError(`Threads가 첨부를 처리하지 못했습니다: ${CONTAINER_ERRORS[error_message ?? ''] ?? error_message ?? '알 수 없는 오류'}`)
    }
    if (status === 'EXPIRED') throw new ConnectorError('Threads 게시 준비가 만료됐습니다. 다시 시도합니다.')
    if (Date.now() > deadline) throw new ConnectorError('Threads가 첨부 처리를 제때 끝내지 못했습니다. 잠시 뒤에 다시 시도합니다.')
  }
}

/** 첨부를 Threads가 받아 갈 수 있는지 미리 확인한다(형식·크기·공개 주소). */
export function threadsMediaProblem(media: Pick<PublishMedia, 'kind' | 'mime' | 'url'> & { size?: number }): string | null {
  if (media.kind === 'image' && !IMAGE_TYPES.has(media.mime)) return 'Threads는 사진을 JPG·PNG로만 받습니다.'
  if (media.kind === 'video' && !VIDEO_TYPES.has(media.mime)) return 'Threads는 동영상을 MP4·MOV로만 받습니다.'
  if (media.kind === 'image' && media.size !== undefined && media.size > THREADS_IMAGE_MAX) return 'Threads는 사진 한 장에 8MB까지 받습니다.'
  if (media.url !== undefined && !/^https:\/\//.test(media.url)) {
    return 'Threads에 사진·동영상을 올리려면 올림이 https 공개 주소(PUBLIC_URL)로 열려 있어야 합니다. Threads 서버가 그 주소에서 파일을 받아 갑니다.'
  }
  return null
}

/** 응답의 id. 없으면 던진다(없는 id로 다음 요청을 보내지 않게). */
function idOf(result: { id?: string | number }): string {
  if (result?.id === undefined || result.id === null || result.id === '') throw new ConnectorError('Threads가 게시 준비 번호를 돌려주지 않았습니다.')
  return String(result.id)
}

function mediaParams(media: PublishMedia): Record<string, string> {
  const url = media.url as string
  return media.kind === 'video'
    ? { media_type: 'VIDEO', video_url: url, ...(media.alt && { alt_text: media.alt.slice(0, 1000) }) }
    : { media_type: 'IMAGE', image_url: url, ...(media.alt && { alt_text: media.alt.slice(0, 1000) }) }
}

export const threads: LiveConnector = {
  async connect() {
    throw new ConnectorError('Threads는 계정 연결 화면의 Threads 로그인으로 연결합니다.')
  },

  async fetchAccount(account) {
    try {
      const token = await tokenOf(account)
      const profile = await threadsProfile(token)
      const followers = (await followersOf(token, profile.externalId)) ?? account.followers ?? 0
      const list = await threadsRequest<{ data: ThreadsMedia[] }>(`/v1.0/${profile.externalId}/threads`, {
        token,
        params: { fields: 'id,media_type,media_url,thumbnail_url,permalink,text,timestamp', limit: 25 },
      })
      // 다른 사람 글을 다시 올린 것(REPOST_FACADE)은 내 게시물 지표에 넣지 않는다.
      const own = (list.data ?? []).filter((m) => m.id && m.media_type !== 'REPOST_FACADE')
      const posts = await mapLimit(own, 4, (media) => postSnapshot(token, media))
      return { profile: { ...profile, followers }, posts, inbox: [] }
    } catch (error) {
      throw explainThreads(error)
    }
  },

  async publish(account, input: PublishInput) {
    for (const media of input.media) {
      const problem = threadsMediaProblem({ kind: media.kind, mime: media.mime, url: media.url ?? '', size: media.data.length })
      if (problem) throw new ConnectorError(problem)
    }
    if (input.media.length > 20) throw new ConnectorError('Threads 캐러셀은 20개까지 올릴 수 있습니다.')
    try {
      const token = await tokenOf(account)
      const userId = account.externalId
      const text = composedText(input.text, input.link)
      const video = input.media.some((m) => m.kind === 'video')
      const overall = Date.now() + endpoints.totalWaitMs
      let creationId: string
      if (input.media.length === 0) {
        if (!text.trim()) throw new ConnectorError('Threads에 올릴 문구가 없습니다.')
        creationId = idOf(await threadsRequest<{ id: string }>(`/v1.0/${userId}/threads`, {
          method: 'POST', token, params: { media_type: 'TEXT', text, ...(input.link && { link_attachment: input.link }) },
        }))
      } else if (input.media.length === 1) {
        creationId = idOf(await threadsRequest<{ id: string }>(`/v1.0/${userId}/threads`, {
          method: 'POST', token, params: { ...mediaParams(input.media[0]), text },
        }))
      } else {
        const children: string[] = []
        for (const media of input.media) {
          const item = await threadsRequest<{ id: string }>(`/v1.0/${userId}/threads`, {
            method: 'POST', token, params: { ...mediaParams(media), is_carousel_item: true },
          })
          await waitReady(token, idOf(item), media.kind === 'video', overall)
          children.push(idOf(item))
        }
        creationId = idOf(await threadsRequest<{ id: string }>(`/v1.0/${userId}/threads`, {
          method: 'POST', token, params: { media_type: 'CAROUSEL', children: children.join(','), text },
        }))
      }
      await waitReady(token, creationId, video, overall)
      let publishedId: string
      try {
        publishedId = idOf(await threadsRequest<{ id: string }>(`/v1.0/${userId}/threads_publish`, { method: 'POST', token, params: { creation_id: creationId } }))
      } catch (error) {
        // 로그인 문제면 올라가지 않은 것이 확실하다. 그 밖에는 Threads가 처리했는데 답만 못 받았을 수 있어 다시 시도하지 않는다.
        const known = explainThreads(error)
        if (known.auth) throw known
        throw new ConnectorError(`Threads에 올리는 마지막 단계에서 답을 받지 못했습니다(${known.message}). 같은 글이 두 번 올라가지 않도록 다시 시도하지 않았습니다. Threads에서 실제로 올라갔는지 확인한 뒤 필요하면 다시 게시해 주세요.`, false, false)
      }
      // 올라간 뒤에는 주소를 못 받아도 실패로 치지 않는다(다시 시도하면 같은 글이 두 번 올라간다).
      const permalink = await threadsRequest<{ permalink?: string }>(`/v1.0/${publishedId}`, { token, params: { fields: 'permalink' } })
        .then((r) => r.permalink ?? '')
        .catch(() => '')
      return { externalId: publishedId, url: permalink || `https://www.threads.com/@${encodeURIComponent(account.handle)}` }
    } catch (error) {
      throw explainThreads(error)
    }
  },

  async reply() {
    throw new ConnectorError('Threads 답장은 아직 지원하지 않습니다. Threads 앱에서 답장해 주세요.')
  },
}

// ───────────── 로그인(소셜 로그인 공통 흐름에 넘기는 Threads 몫) ─────────────

const DAY = 86_400_000

/**
 * Threads 로그인. 인가 화면(threads.com/oauth/authorize) → 코드 → 짧은 토큰(1시간) → 긴 토큰(60일).
 * 긴 토큰은 발급 24시간 뒤부터 갱신할 수 있고, 갱신하면 다시 60일이 된다.
 * 권한: threads_basic(프로필·내 글), threads_content_publish(글 올리기), threads_manage_insights(팔로워·지표).
 */
export const threadsProvider: SocialProvider = {
  network: 'threads',
  label: 'Threads',
  idLabel: 'Threads 앱 ID',
  secretLabel: 'Threads 앱 시크릿',
  env: { id: 'THREADS_APP_ID', secret: 'THREADS_APP_SECRET' },
  idPattern: /^\d{5,25}$/,
  secretPattern: /^[A-Za-z0-9]{16,64}$/,
  scope: ['threads_basic', 'threads_content_publish', 'threads_manage_insights'],
  metaCallbacks: true,
  endedMessage: 'Threads 로그인이 끝났습니다(60일 넘게 갱신하지 못했거나 Threads에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.',
  authorizeUrl({ appId }, redirectUri, state) {
    const url = new URL(endpoints.authorize)
    url.searchParams.set('client_id', appId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('scope', this.scope.join(','))
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('state', state)
    return url.href
  },
  async exchange(app, code, redirectUri) {
    const short = await threadsRequest<{ access_token: string }>('/oauth/access_token', {
      method: 'POST',
      params: { client_id: app.appId, client_secret: app.appSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri },
    })
    const long = await threadsRequest<{ access_token: string; expires_in?: number }>('/access_token', {
      params: { grant_type: 'th_exchange_token', client_secret: app.appSecret, access_token: short.access_token },
    })
    const profile = await threadsProfile(long.access_token)
    const expiresAt = Date.now() + (Number(long.expires_in) > 0 ? Number(long.expires_in) * 1000 : 60 * DAY)
    return [{ ...profile, token: long.access_token, expiresAt }]
  },
  async refresh(_app, token) {
    const refreshed = await threadsRequest<{ access_token: string; expires_in?: number }>('/refresh_access_token', {
      params: { grant_type: 'th_refresh_token', access_token: token },
    })
    return { token: refreshed.access_token, expiresAt: Date.now() + (Number(refreshed.expires_in) > 0 ? Number(refreshed.expires_in) * 1000 : 60 * DAY) }
  },
  refreshWithin: 30 * DAY,
  refreshAfter: DAY,
  isTokenInvalid: (error) => error instanceof ThreadsApiError && error.code === 190,
  explain: explainThreads,
}
