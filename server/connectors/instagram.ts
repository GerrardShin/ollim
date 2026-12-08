// Instagram 커넥터(Instagram 로그인을 쓰는 Instagram API). 비즈니스·크리에이터(전문) 계정에 게시하고 지표를 가져온다.
//
// 공식 문서: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login
// - 로그인: instagram.com/oauth/authorize → 코드 → api.instagram.com 짧은 토큰(1시간) → graph.instagram.com 긴 토큰(60일, 24시간 뒤부터 갱신).
// - 게시: 컨테이너 만들기(POST /{ig-id}/media) → 처리 대기(status_code) → 올리기(POST /{ig-id}/media_publish).
//   사진은 JPEG만, 동영상은 릴스(MP4·MOV)로 올린다. 파일 대신 공개 주소를 넘기므로 올림이 https 공개 주소여야 한다.
// - 글만 올릴 수는 없다(사진이나 동영상이 꼭 있어야 한다). 캡션은 2,200자, 캐러셀은 올림에서 10개까지.

import { composedText } from '../networks.ts'
import type { PostKind } from '../networks.ts'
import type { AppConfig, SocialGrant, SocialProvider } from '../social-oauth.ts'
import { DAY, MetaApiError, explainMeta, finalStep, graphRequest, idOf, mapLimit, parseMetaTime, sleep } from './meta.ts'
import type { GraphOptions } from './meta.ts'
import { ConnectorError } from './types.ts'
import type { LiveAccountRef, LiveConnector, PostSnapshot, ProfileSnapshot, PublishInput, PublishMedia } from './types.ts'

const LABEL = 'Instagram'
export const INSTAGRAM_VERSION = 'v27.0'

interface Endpoints {
  authorize: string
  /** 통합 로그인(Facebook Login for Business 구성)의 인가 화면과 API */
  facebookAuthorize: string
  facebookGraph: string
  /** 코드 → 짧은 토큰 */
  oauth: string
  graph: string
  pollMs: number
  videoPollMs: number
  waitMs: number
  videoWaitMs: number
  totalWaitMs: number
}

const DEFAULT_ENDPOINTS: Endpoints = {
  authorize: 'https://www.instagram.com/oauth/authorize',
  facebookAuthorize: 'https://www.facebook.com/dialog/oauth',
  facebookGraph: 'https://graph.facebook.com',
  oauth: 'https://api.instagram.com',
  graph: 'https://graph.instagram.com',
  pollMs: 3_000,
  videoPollMs: 10_000,
  waitMs: 2 * 60_000,
  videoWaitMs: 5 * 60_000,
  totalWaitMs: 15 * 60_000,
}

let endpoints: Endpoints = DEFAULT_ENDPOINTS

/** 테스트 전용: 진짜 Instagram 대신 가짜 서버를 쓰고 기다리는 시간을 줄인다. null이면 되돌린다. */
export function setInstagramTestEndpoints(next: Partial<Endpoints> | null) {
  endpoints = next ? { ...DEFAULT_ENDPOINTS, ...next } : DEFAULT_ENDPOINTS
}

/**
 * Graph API를 부른다. base를 주지 않으면 Instagram 로그인 방식(graph.instagram.com)이다.
 * 통합 로그인으로 연결한 계정은 graph.facebook.com을 쓴다(baseOf). 토큰 교환 경로에는 버전을 붙이지 않는다.
 */
const graph = <T>(path: string, options?: GraphOptions, base = endpoints.graph) =>
  graphRequest<T>(LABEL, base, path.startsWith('/v') || path.startsWith('/access_token') || path.startsWith('/refresh_access_token') ? path : `/${INSTAGRAM_VERSION}${path}`, options)

/** 통합 로그인(Facebook Login for Business 구성)으로 연결한 계정인지 */
const isUnified = (account: LiveAccountRef) => account.credentials.api === 'facebook'
/** 계정을 어느 방식으로 연결했는지: 통합 로그인이면 graph.facebook.com */
const baseOf = (account: LiveAccountRef) => (isUnified(account) ? endpoints.facebookGraph : endpoints.graph)

const PROFILE_FIELDS = 'username,name,profile_picture_url,followers_count,follows_count,media_count'
const explain = (error: unknown) => explainMeta(LABEL, error)

async function tokenOf(account: LiveAccountRef): Promise<string> {
  if (!account.accessToken) throw new ConnectorError('Instagram 로그인 정보가 없습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
  return account.accessToken()
}

// ───────────── 프로필·지표 ─────────────

interface InstagramMe {
  id?: string
  user_id?: string | number
  username: string
  name?: string
  profile_picture_url?: string
  followers_count?: number
  follows_count?: number
  media_count?: number
}

export async function instagramProfile(token: string): Promise<ProfileSnapshot & { appScopedId: string }> {
  const me = await graph<InstagramMe>('/me', { token, params: { fields: 'id,user_id,username,name,profile_picture_url,followers_count,follows_count,media_count' } })
  const externalId = String(me.user_id ?? me.id ?? '')
  if (!externalId || !me.username) throw new ConnectorError('Instagram 프로필을 읽지 못했습니다.')
  return {
    externalId,
    appScopedId: String(me.id ?? externalId),
    handle: me.username,
    displayName: me.name ?? '',
    avatarUrl: me.profile_picture_url ?? '',
    followers: me.followers_count ?? 0,
    following: me.follows_count ?? 0,
    postsCount: me.media_count ?? 0,
  }
}

/** 통합 로그인 계정의 프로필(토큰 주인이 사람이 아니라 시스템 사용자라 /me 대신 계정 ID로 읽는다) */
async function unifiedProfile(token: string, igId: string): Promise<ProfileSnapshot> {
  const ig = await graph<InstagramMe & { id: string }>(`/${igId}`, { token, params: { fields: `id,${PROFILE_FIELDS}` } }, endpoints.facebookGraph)
  if (!ig.id || !ig.username) throw new ConnectorError('Instagram 프로필을 읽지 못했습니다.')
  return {
    externalId: String(ig.id),
    handle: ig.username,
    displayName: ig.name ?? '',
    avatarUrl: ig.profile_picture_url ?? '',
    followers: ig.followers_count ?? 0,
    following: ig.follows_count ?? 0,
    postsCount: ig.media_count ?? 0,
  }
}

interface InstagramMedia {
  id: string
  caption?: string
  media_type?: string
  media_product_type?: string
  media_url?: string
  thumbnail_url?: string
  permalink?: string
  timestamp?: string
  like_count?: number
  comments_count?: number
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

function kindOf(media: InstagramMedia): PostKind {
  if (media.media_product_type === 'REELS') return 'reel'
  if (media.media_product_type === 'STORY') return 'story'
  if (media.media_type === 'CAROUSEL_ALBUM') return 'carousel'
  if (media.media_type === 'VIDEO') return 'video'
  return 'image'
}

async function postSnapshot(token: string, media: InstagramMedia, base: string): Promise<PostSnapshot> {
  const kind = kindOf(media)
  let rows: InsightRow[] = []
  // 캐러셀은 지표를 주지 않는다.
  if (kind !== 'carousel') {
    try {
      rows = (await graph<{ data: InsightRow[] }>(`/${media.id}/insights`, { token, params: { metric: 'views,reach,saved,shares' } }, base)).data ?? []
    } catch {
      // 지표를 못 받은 글도 목록에는 남긴다(권한이 없거나 아주 오래된 글).
    }
  }
  const views = insightValue(rows, 'views')
  const video = kind === 'reel' || kind === 'video'
  return {
    externalId: media.id,
    url: media.permalink ?? '',
    text: media.caption ?? '',
    kind,
    thumbnail: video ? media.thumbnail_url ?? '' : media.media_url ?? '',
    publishedAt: parseMetaTime(media.timestamp),
    likes: media.like_count ?? 0,
    comments: media.comments_count ?? 0,
    shares: insightValue(rows, 'shares') ?? 0,
    saves: insightValue(rows, 'saved') ?? 0,
    impressions: views,
    reach: insightValue(rows, 'reach'),
    videoViews: video ? views : null,
    clicks: 0,
  }
}

// ───────────── 게시 ─────────────

const CONTAINER_ERRORS: Record<string, string> = {
  ERROR: 'Instagram이 첨부를 처리하지 못했습니다. 사진은 JPEG(가로세로 4:5~1.91:1, 8MB 이하), 동영상은 MP4·MOV(3초~15분)인지 확인해 주세요.',
  EXPIRED: 'Instagram 게시 준비가 만료됐습니다. 다시 시도합니다.',
}

async function waitReady(token: string, containerId: string, video: boolean, overall: number, base: string): Promise<void> {
  const deadline = Math.min(overall, Date.now() + (video ? endpoints.videoWaitMs : endpoints.waitMs))
  for (let first = true; ; first = false) {
    if (!first) await sleep(video ? endpoints.videoPollMs : endpoints.pollMs)
    const { status_code } = await graph<{ status_code?: string }>(`/${containerId}`, { token, params: { fields: 'status_code' } }, base)
    if (status_code === 'FINISHED' || status_code === 'PUBLISHED' || status_code === undefined) return
    if (status_code === 'ERROR' || status_code === 'EXPIRED') throw new ConnectorError(CONTAINER_ERRORS[status_code])
    if (Date.now() > deadline) throw new ConnectorError('Instagram이 첨부 처리를 제때 끝내지 못했습니다. 잠시 뒤에 다시 시도합니다.')
  }
}

/** 첨부를 Instagram이 받아 갈 수 있는지 미리 확인한다(형식·크기·공개 주소). */
export function instagramMediaProblem(media: Pick<PublishMedia, 'kind' | 'mime' | 'url'> & { size?: number }): string | null {
  if (media.kind === 'image' && media.mime !== 'image/jpeg') return 'Instagram은 사진을 JPG(JPEG)로만 받습니다.'
  if (media.kind === 'video' && !['video/mp4', 'video/quicktime'].includes(media.mime)) return 'Instagram은 동영상을 MP4·MOV로만 받습니다.'
  if (media.kind === 'image' && media.size !== undefined && media.size > 8 * 1024 * 1024) return 'Instagram은 사진 한 장에 8MB까지 받습니다.'
  if (media.url !== undefined && !/^https:\/\//.test(media.url)) {
    return 'Instagram에 사진·동영상을 올리려면 올림이 https 공개 주소(PUBLIC_URL)로 열려 있어야 합니다. Instagram 서버가 그 주소에서 파일을 받아 갑니다.'
  }
  return null
}

export const instagram: LiveConnector = {
  async connect() {
    throw new ConnectorError('Instagram은 계정 연결 화면의 Instagram 로그인으로 연결합니다.')
  },

  async fetchAccount(account) {
    try {
      const token = await tokenOf(account)
      const base = baseOf(account)
      const profile = isUnified(account)
        ? await unifiedProfile(token, account.externalId)
        : (({ appScopedId: _ignored, ...rest }) => rest)(await instagramProfile(token))
      const list = await graph<{ data: InstagramMedia[] }>(`/${profile.externalId}/media`, {
        token,
        params: { fields: 'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count', limit: 25 },
      }, base)
      const posts = await mapLimit((list.data ?? []).filter((m) => m.id), 4, (media) => postSnapshot(token, media, base))
      return { profile, posts, inbox: [] }
    } catch (error) {
      throw explain(error)
    }
  },

  async publish(account, input: PublishInput) {
    if (input.media.length === 0) throw new ConnectorError('Instagram에는 사진이나 동영상이 꼭 있어야 합니다.')
    if (input.media.length > 10) throw new ConnectorError('Instagram 캐러셀은 올림에서 10개까지 올릴 수 있습니다.')
    for (const media of input.media) {
      const problem = instagramMediaProblem({ kind: media.kind, mime: media.mime, url: media.url ?? '', size: media.data.length })
      if (problem) throw new ConnectorError(problem)
    }
    try {
      const token = await tokenOf(account)
      const userId = account.externalId
      const base = baseOf(account)
      const caption = composedText(input.text, input.link)
      const overall = Date.now() + endpoints.totalWaitMs
      const create = (params: Record<string, string | boolean | undefined>) => graph<{ id: string }>(`/${userId}/media`, { method: 'POST', token, params }, base).then((r) => idOf(LABEL, r))
      const alt = (media: PublishMedia): { alt_text?: string } => (media.kind === 'image' && media.alt ? { alt_text: media.alt.slice(0, 1000) } : {})
      let creationId: string
      let video = false
      if (input.media.length === 1) {
        const media = input.media[0]
        video = media.kind === 'video'
        creationId = await create(video
          ? { media_type: 'REELS', video_url: media.url as string, caption }
          : { image_url: media.url as string, caption, ...alt(media) })
      } else {
        const children: string[] = []
        for (const media of input.media) {
          const id = await create(media.kind === 'video'
            ? { media_type: 'VIDEO', video_url: media.url as string, is_carousel_item: true }
            : { image_url: media.url as string, is_carousel_item: true, ...alt(media) })
          await waitReady(token, id, media.kind === 'video', overall, base)
          children.push(id)
        }
        creationId = await create({ media_type: 'CAROUSEL', children: children.join(','), caption })
      }
      await waitReady(token, creationId, video, overall, base)
      const publishedId = await finalStep(LABEL, explain, async () =>
        idOf(LABEL, await graph<{ id: string }>(`/${userId}/media_publish`, { method: 'POST', token, params: { creation_id: creationId } }, base)),
      )
      // 올라간 뒤에는 주소를 못 받아도 실패로 치지 않는다(다시 시도하면 같은 글이 두 번 올라간다).
      const permalink = await graph<{ permalink?: string }>(`/${publishedId}`, { token, params: { fields: 'permalink' } }, base)
        .then((r) => r.permalink ?? '')
        .catch(() => '')
      return { externalId: publishedId, url: permalink || `https://www.instagram.com/${encodeURIComponent(account.handle)}/` }
    } catch (error) {
      throw explain(error)
    }
  },

  async reply() {
    throw new ConnectorError('Instagram 답장은 아직 지원하지 않습니다. Instagram 앱에서 답장해 주세요.')
  },
}

// ───────────── 로그인(소셜 로그인 공통 흐름에 넘기는 Instagram 몫) ─────────────

const expiryOf = (expiresIn: unknown) => Date.now() + (Number(expiresIn) > 0 ? Number(expiresIn) * 1000 : 60 * DAY)

/**
 * 통합 로그인: 코드 → 비즈니스 통합 시스템 사용자 토큰(만료 없음). 구성에서 고른 Instagram 계정마다 올림 계정을 하나씩 만든다.
 * 토큰 주인은 시스템 사용자라 /me/assigned_instagram_accounts로 계정을 찾는다.
 */
async function exchangeUnified(app: AppConfig, code: string, redirectUri: string): Promise<SocialGrant[]> {
  const fb = <T>(path: string, options?: GraphOptions) => graph<T>(path, options, endpoints.facebookGraph)
  const { access_token: token } = await fb<{ access_token: string }>('/oauth/access_token', {
    params: { client_id: app.appId, client_secret: app.appSecret, redirect_uri: redirectUri, code },
  })
  if (!token) throw new ConnectorError('Instagram(통합 로그인)이 토큰을 돌려주지 않았습니다.')
  const business = await fb<{ client_business_id?: string }>('/me', { token, params: { fields: 'client_business_id' } }).catch(() => ({}) as { client_business_id?: string })
  const assigned = await fb<{ data: { id: string }[] }>('/me/assigned_instagram_accounts', { token, params: { fields: 'id,username', limit: 100 } })
  const grants: SocialGrant[] = []
  for (const { id } of assigned.data ?? []) {
    const profile = await unifiedProfile(token, String(id))
    grants.push({
      ...profile,
      token,
      expiresAt: null,
      extra: { api: 'facebook', ...(business.client_business_id && { business_id: String(business.client_business_id) }) },
    })
  }
  return grants
}

/**
 * Instagram 로그인. 권한: instagram_business_basic(프로필·내 게시물), instagram_business_content_publish(게시),
 * instagram_business_manage_insights(지표).
 */
export const instagramProvider: SocialProvider = {
  network: 'instagram',
  label: LABEL,
  idLabel: 'Instagram 앱 ID',
  secretLabel: 'Instagram 앱 시크릿',
  env: { id: 'INSTAGRAM_APP_ID', secret: 'INSTAGRAM_APP_SECRET' },
  idPattern: /^\d{5,25}$/,
  secretPattern: /^[A-Za-z0-9]{16,64}$/,
  scope: ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_insights'],
  metaCallbacks: true,
  endedMessage: 'Instagram 로그인이 끝났습니다(60일 넘게 갱신하지 못했거나 Instagram에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.',
  configScope: ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'],
  configField: {
    label: '로그인 구성 ID',
    env: 'INSTAGRAM_CONFIG_ID',
    pattern: /^\d{5,25}$/,
    hint: "통합 로그인(API setup with Unified login)에서 만든 구성의 ID입니다. 넣으면 Meta 앱 ID·앱 시크릿 코드와 함께 통합 로그인으로 연결합니다. 비우면 Instagram 로그인 방식(Instagram 앱 ID·시크릿)입니다.",
  },
  authorizeUrl({ appId, configId }, redirectUri, state) {
    if (configId) {
      // 통합 로그인: 권한은 구성에 정해 두므로 scope를 보내지 않는다.
      const url = new URL(endpoints.facebookAuthorize)
      url.searchParams.set('client_id', appId)
      url.searchParams.set('config_id', configId)
      url.searchParams.set('redirect_uri', redirectUri)
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('state', state)
      return url.href
    }
    const url = new URL(endpoints.authorize)
    url.searchParams.set('client_id', appId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', this.scope.join(','))
    url.searchParams.set('state', state)
    return url.href
  },
  async exchange(app, code, redirectUri) {
    if (app.configId) return exchangeUnified(app, code, redirectUri)
    const raw = await graphRequest<{ data?: { access_token: string }[]; access_token?: string }>(LABEL, endpoints.oauth, '/oauth/access_token', {
      method: 'POST',
      params: { client_id: app.appId, client_secret: app.appSecret, grant_type: 'authorization_code', redirect_uri: redirectUri, code },
    })
    // 문서 예시는 data 배열로 감싸지만, 평평한 모양으로 오는 경우도 받아 준다.
    const short = raw.data?.[0]?.access_token ?? raw.access_token
    if (!short) throw new ConnectorError('Instagram이 토큰을 돌려주지 않았습니다.')
    const long = await graph<{ access_token: string; expires_in?: number }>('/access_token', {
      params: { grant_type: 'ig_exchange_token', client_secret: app.appSecret, access_token: short },
    })
    const { appScopedId, ...profile } = await instagramProfile(long.access_token)
    return [{ ...profile, token: long.access_token, expiresAt: expiryOf(long.expires_in), extra: { person_id: appScopedId } }]
  },
  async refresh(_app, token) {
    const refreshed = await graph<{ access_token: string; expires_in?: number }>('/refresh_access_token', {
      params: { grant_type: 'ig_refresh_token', access_token: token },
    })
    return { token: refreshed.access_token, expiresAt: expiryOf(refreshed.expires_in) }
  },
  refreshWithin: 30 * DAY,
  refreshAfter: DAY,
  isTokenInvalid: (error) => error instanceof MetaApiError && error.code === 190,
  explain,
}
