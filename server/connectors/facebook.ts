// Facebook 페이지 커넥터(Pages API). 내가 관리하는 페이지에 게시하고 반응 지표를 가져온다.
// Facebook 개인 프로필에 쓰는 API는 Meta가 열어 두지 않아 페이지만 된다.
//
// 공식 문서: https://developers.facebook.com/docs/pages-api
// - 로그인: facebook.com/{버전}/dialog/oauth → 코드 → 사용자 토큰 → 긴 사용자 토큰(60일) → /me/accounts의 페이지 토큰.
//   긴 사용자 토큰으로 받은 페이지 토큰은 만료일이 없다(비밀번호를 바꾸거나 권한을 거두면 끝난다). 그래서 갱신하지 않는다.
//   Facebook 화면에서 고른 페이지마다 올림 계정이 하나씩 생긴다.
// - 게시: 글·링크는 POST /{page}/feed, 사진 한 장은 POST /{page}/photos(url),
//   여러 장은 사진마다 published=false로 올린 뒤 POST /{page}/feed에 attached_media로 묶는다.
//   사진은 파일 대신 공개 주소를 넘기므로 올림이 https 공개 주소여야 한다. 동영상은 아직 지원하지 않는다.

import { composedText } from '../networks.ts'
import type { PostKind } from '../networks.ts'
import type { SocialGrant, SocialProvider } from '../social-oauth.ts'
import { MetaApiError, explainMeta, finalStep, graphRequest, idOf, parseMetaTime } from './meta.ts'
import type { GraphOptions } from './meta.ts'
import { ConnectorError } from './types.ts'
import type { LiveAccountRef, LiveConnector, PostSnapshot, ProfileSnapshot, PublishInput } from './types.ts'

const LABEL = 'Facebook'
export const FACEBOOK_VERSION = 'v27.0'

interface Endpoints {
  authorize: string
  graph: string
}

const DEFAULT_ENDPOINTS: Endpoints = {
  authorize: `https://www.facebook.com/${FACEBOOK_VERSION}/dialog/oauth`,
  graph: 'https://graph.facebook.com',
}

let endpoints: Endpoints = DEFAULT_ENDPOINTS

/** 테스트 전용: 진짜 Facebook 대신 가짜 서버를 쓴다. null이면 되돌린다. */
export function setFacebookTestEndpoints(next: Partial<Endpoints> | null) {
  endpoints = next ? { ...DEFAULT_ENDPOINTS, ...next } : DEFAULT_ENDPOINTS
}

const graph = <T>(path: string, options?: GraphOptions) => graphRequest<T>(LABEL, endpoints.graph, `/${FACEBOOK_VERSION}${path}`, options)
const explain = (error: unknown) => explainMeta(LABEL, error)

async function tokenOf(account: LiveAccountRef): Promise<string> {
  if (!account.accessToken) throw new ConnectorError('Facebook 로그인 정보가 없습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
  return account.accessToken()
}

interface FacebookPage {
  id: string
  name?: string
  username?: string
  access_token?: string
  tasks?: string[]
  picture?: { data?: { url?: string } }
  followers_count?: number
  fan_count?: number
}

const PAGE_FIELDS = 'id,name,username,picture{url},followers_count,fan_count'

function pageProfile(page: FacebookPage): ProfileSnapshot {
  return {
    externalId: String(page.id),
    // 페이지 사용자 이름이 없으면 페이지 ID를 핸들로 쓴다(facebook.com/{ID}로도 열린다).
    handle: page.username || String(page.id),
    displayName: page.name ?? '',
    avatarUrl: page.picture?.data?.url ?? '',
    followers: page.followers_count ?? page.fan_count ?? 0,
    following: 0,
    postsCount: 0,
  }
}

interface FacebookPost {
  id: string
  message?: string
  created_time?: string
  permalink_url?: string
  full_picture?: string
  shares?: { count?: number }
  reactions?: { summary?: { total_count?: number } }
  comments?: { summary?: { total_count?: number } }
  attachments?: { data?: { media_type?: string; type?: string }[] }
}

function kindOf(post: FacebookPost): PostKind {
  const attachment = post.attachments?.data?.[0]
  const type = `${attachment?.media_type ?? ''} ${attachment?.type ?? ''}`.toLowerCase()
  if (type.includes('album')) return 'carousel'
  if (type.includes('video')) return 'video'
  if (type.includes('photo')) return 'image'
  if (type.includes('share') || type.includes('link')) return 'link'
  return post.full_picture ? 'image' : 'text'
}

function postSnapshot(post: FacebookPost): PostSnapshot {
  return {
    externalId: post.id,
    url: post.permalink_url ?? `https://www.facebook.com/${post.id}`,
    text: post.message ?? '',
    kind: kindOf(post),
    thumbnail: post.full_picture ?? '',
    publishedAt: parseMetaTime(post.created_time),
    likes: post.reactions?.summary?.total_count ?? 0,
    comments: post.comments?.summary?.total_count ?? 0,
    shares: post.shares?.count ?? 0,
    saves: 0,
    // 페이지 게시물 노출 지표는 Meta가 자주 바꾸고 따로 권한이 필요해 가져오지 않는다.
    impressions: null,
    reach: null,
    videoViews: null,
    clicks: 0,
  }
}

/** 사진을 Facebook이 받아 갈 수 있는지(형식·크기·공개 주소). 동영상은 아직 지원하지 않는다. */
export function facebookMediaProblem(media: { kind: 'image' | 'video'; mime?: string; size?: number; url?: string }): string | null {
  if (media.kind === 'video') return 'Facebook 페이지 동영상 게시는 아직 지원하지 않습니다. 사진만 올려 주세요.'
  if (media.mime && !['image/jpeg', 'image/png', 'image/gif'].includes(media.mime)) return 'Facebook은 사진을 JPG·PNG·GIF로만 받습니다.'
  if (media.size !== undefined && media.size > 10 * 1024 * 1024) return 'Facebook은 사진 한 장에 10MB까지 받습니다.'
  if (media.url !== undefined && !/^https:\/\//.test(media.url)) {
    return 'Facebook에 사진을 올리려면 올림이 https 공개 주소(PUBLIC_URL)로 열려 있어야 합니다. Facebook 서버가 그 주소에서 파일을 받아 갑니다.'
  }
  return null
}

export const facebook: LiveConnector = {
  async connect() {
    throw new ConnectorError('Facebook 페이지는 계정 연결 화면의 Facebook 로그인으로 연결합니다.')
  },

  async fetchAccount(account) {
    try {
      const token = await tokenOf(account)
      const page = await graph<FacebookPage>(`/${account.externalId}`, { token, params: { fields: PAGE_FIELDS } })
      const fields = 'id,message,created_time,permalink_url,full_picture,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),attachments{media_type,type}'
      const list = await graph<{ data: FacebookPost[] }>(`/${account.externalId}/published_posts`, { token, params: { fields, limit: 25 } })
      return { profile: pageProfile(page), posts: (list.data ?? []).filter((p) => p.id).map(postSnapshot), inbox: [] }
    } catch (error) {
      throw explain(error)
    }
  },

  async publish(account, input: PublishInput) {
    for (const media of input.media) {
      const problem = facebookMediaProblem({ kind: media.kind, mime: media.mime, size: media.data.length, url: media.url ?? '' })
      if (problem) throw new ConnectorError(problem)
    }
    try {
      const token = await tokenOf(account)
      const pageId = account.externalId
      let postId: string
      if (input.media.length === 0) {
        // 링크는 link 값으로 넘기면 Facebook이 미리보기 카드를 만든다.
        const message = input.text
        if (!message.trim() && !input.link) throw new ConnectorError('Facebook에 올릴 문구가 없습니다.')
        postId = await finalStep(LABEL, explain, async () =>
          idOf(LABEL, await graph<{ id: string }>(`/${pageId}/feed`, { method: 'POST', token, params: { message, link: input.link || undefined } })),
        )
      } else if (input.media.length === 1) {
        const message = composedText(input.text, input.link)
        postId = await finalStep(LABEL, explain, async () => {
          const result = await graph<{ id: string; post_id?: string }>(`/${pageId}/photos`, { method: 'POST', token, params: { url: input.media[0].url, message } })
          return result.post_id ?? idOf(LABEL, result)
        })
      } else {
        // 사진마다 게시하지 않은 채로 올려 두고, 한 글에 묶어 올린다.
        const photoIds: string[] = []
        for (const media of input.media) {
          const photo = await graph<{ id: string }>(`/${pageId}/photos`, { method: 'POST', token, params: { url: media.url, published: false } })
          photoIds.push(idOf(LABEL, photo))
        }
        const params: Record<string, string> = { message: composedText(input.text, input.link) }
        photoIds.forEach((id, index) => {
          params[`attached_media[${index}]`] = JSON.stringify({ media_fbid: id })
        })
        postId = await finalStep(LABEL, explain, async () => idOf(LABEL, await graph<{ id: string }>(`/${pageId}/feed`, { method: 'POST', token, params })))
      }
      const permalink = await graph<{ permalink_url?: string }>(`/${postId}`, { token, params: { fields: 'permalink_url' } })
        .then((r) => r.permalink_url ?? '')
        .catch(() => '')
      return { externalId: postId, url: permalink || `https://www.facebook.com/${postId}` }
    } catch (error) {
      throw explain(error)
    }
  },

  async reply() {
    throw new ConnectorError('Facebook 댓글 답장은 아직 지원하지 않습니다. Facebook에서 답장해 주세요.')
  },
}

// ───────────── 로그인(소셜 로그인 공통 흐름에 넘기는 Facebook 몫) ─────────────

/** Facebook 로그인. 권한: pages_show_list(관리하는 페이지 목록), pages_read_engagement(페이지 내용·반응), pages_manage_posts(페이지 글 올리기). */
export const facebookProvider: SocialProvider = {
  network: 'facebook',
  label: LABEL,
  idLabel: 'Facebook 앱 ID',
  secretLabel: 'Facebook 앱 시크릿 코드',
  env: { id: 'FACEBOOK_APP_ID', secret: 'FACEBOOK_APP_SECRET' },
  idPattern: /^\d{5,25}$/,
  secretPattern: /^[A-Za-z0-9]{16,64}$/,
  scope: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
  metaCallbacks: true,
  endedMessage: 'Facebook 페이지 연결이 끝났습니다(Facebook 비밀번호를 바꿨거나, 페이지 권한을 거뒀거나, 올림 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.',
  authorizeUrl({ appId }, redirectUri, state) {
    const url = new URL(endpoints.authorize)
    url.searchParams.set('client_id', appId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', this.scope.join(','))
    return url.href
  },
  async exchange(app, code, redirectUri) {
    const short = await graph<{ access_token: string }>('/oauth/access_token', {
      params: { client_id: app.appId, client_secret: app.appSecret, redirect_uri: redirectUri, code },
    })
    // 긴 사용자 토큰으로 받은 페이지 토큰은 만료일이 없다.
    const long = await graph<{ access_token: string }>('/oauth/access_token', {
      params: { grant_type: 'fb_exchange_token', client_id: app.appId, client_secret: app.appSecret, fb_exchange_token: short.access_token },
    })
    const me = await graph<{ id: string }>('/me', { token: long.access_token, params: { fields: 'id' } })
    const pages = await graph<{ data: FacebookPage[] }>('/me/accounts', {
      token: long.access_token,
      params: { fields: `${PAGE_FIELDS},access_token,tasks`, limit: 100 },
    })
    return (pages.data ?? [])
      // 글을 쓸 수 있는 페이지만(작업 권한 정보가 없으면 받아 둔다).
      .filter((page) => page.access_token && (!page.tasks || page.tasks.includes('CREATE_CONTENT') || page.tasks.includes('MANAGE')))
      .map((page): SocialGrant => ({ ...pageProfile(page), token: page.access_token as string, expiresAt: null, extra: { person_id: String(me.id) } }))
  },
  isTokenInvalid: (error) => error instanceof MetaApiError && error.code === 190,
  explain,
}

