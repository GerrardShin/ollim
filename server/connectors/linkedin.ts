// LinkedIn 커넥터. 개인 프로필에 글·링크·사진을 올린다(Share on LinkedIn, w_member_social).
// 회사 페이지 게시와 지표는 LinkedIn의 별도 승인(Community Management API, r_member_social)이 필요해 하지 않는다.
//
// 공식 문서: https://learn.microsoft.com/en-us/linkedin/
// - 로그인: linkedin.com/oauth/v2/authorization → 코드 → 접근 토큰(60일). 갱신 토큰은 승인된 파트너에게만 주므로,
//   60일이 지나면 다시 연결해야 한다. 회원 ID는 OpenID Connect의 userinfo(sub)로 받는다.
// - 게시: POST /rest/posts(LinkedIn-Version 머리말). 사진은 Images API로 올린 뒤(initializeUpload → PUT) 글에 붙인다.
//   본문은 'little text' 형식이라 예약 글자를 역슬래시로 감싸고, #해시태그는 해시태그 틀로 바꾼다.

import { composedText } from '../networks.ts'
import type { SocialProvider } from '../social-oauth.ts'
import { ConnectorError } from './types.ts'
import type { LiveAccountRef, LiveConnector, PublishInput } from './types.ts'

const LABEL = 'LinkedIn'
/** 지금 쓰는 LinkedIn API 버전(YYYYMM). 버전마다 최소 1년 지원한다. */
export const LINKEDIN_VERSION = '202611'
const TIMEOUT = 30_000
const DAY = 86_400_000

interface Endpoints {
  authorize: string
  oauth: string
  api: string
}

const DEFAULT_ENDPOINTS: Endpoints = {
  authorize: 'https://www.linkedin.com/oauth/v2/authorization',
  oauth: 'https://www.linkedin.com',
  api: 'https://api.linkedin.com',
}

let endpoints: Endpoints = DEFAULT_ENDPOINTS

/** 테스트 전용: 진짜 LinkedIn 대신 가짜 서버를 쓴다. null이면 되돌린다. */
export function setLinkedInTestEndpoints(next: Partial<Endpoints> | null) {
  endpoints = next ? { ...DEFAULT_ENDPOINTS, ...next } : DEFAULT_ENDPOINTS
}

export class LinkedInApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT'
  token?: string
  json?: unknown
  form?: Record<string, string>
  bytes?: Buffer
  contentType?: string
  /** REST(/rest/…) 요청이면 버전 머리말을 붙인다 */
  rest?: boolean
}

async function linkedinRequest(base: string, path: string, options: RequestOptions = {}): Promise<{ data: any; headers: Headers }> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  if (options.rest) {
    headers['linkedin-version'] = LINKEDIN_VERSION
    headers['x-restli-protocol-version'] = '2.0.0'
  }
  let body: BodyInit | undefined
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.json)
  } else if (options.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded'
    body = new URLSearchParams(options.form)
  } else if (options.bytes) {
    headers['content-type'] = options.contentType ?? 'application/octet-stream'
    body = new Uint8Array(options.bytes)
  }
  let response: Response
  try {
    response = await fetch(new URL(path, base), { method: options.method ?? (body ? 'POST' : 'GET'), headers, body, signal: AbortSignal.timeout(TIMEOUT) })
  } catch (error) {
    throw new ConnectorError(`LinkedIn에 연결하지 못했습니다(${(error as Error).name === 'TimeoutError' ? '시간 초과' : '네트워크 오류'}).`)
  }
  const text = await response.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!response.ok) {
    throw new LinkedInApiError(
      response.status,
      String(data?.serviceErrorCode ?? data?.code ?? data?.error ?? ''),
      String(data?.message ?? data?.error_description ?? `HTTP ${response.status}`),
    )
  }
  return { data, headers: response.headers }
}

function explain(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error
  if (error instanceof LinkedInApiError) {
    if (error.status === 401) return new ConnectorError('LinkedIn 로그인이 끝났습니다(60일이 지났거나 LinkedIn에서 연결을 끊었습니다). 계정 연결 화면에서 다시 연결해 주세요.', true)
    if (error.status === 403) return new ConnectorError(`LinkedIn이 권한이 없다고 합니다. 다시 연결해 주세요. (${error.message})`, true)
    if (error.status === 429) return new ConnectorError('LinkedIn 요청 한도에 걸렸습니다(회원마다 하루 150번). 잠시 뒤에 다시 시도합니다.')
    return new ConnectorError(`LinkedIn이 요청을 받지 않았습니다: ${error.message}`)
  }
  return new ConnectorError(`LinkedIn 처리 중 오류가 났습니다: ${(error as Error)?.message ?? error}`)
}

async function tokenOf(account: LiveAccountRef): Promise<string> {
  if (!account.accessToken) throw new ConnectorError('LinkedIn 로그인 정보가 없습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
  return account.accessToken()
}

interface UserInfo {
  sub: string
  name?: string
  picture?: string
}

async function userInfo(token: string): Promise<UserInfo> {
  const { data } = await linkedinRequest(endpoints.api, '/v2/userinfo', { token })
  if (!data?.sub) throw new ConnectorError('LinkedIn 프로필을 읽지 못했습니다.')
  return data as UserInfo
}

/** 화면에 보일 핸들: 이름에서 공백을 뺀 것(LinkedIn은 일반 앱에 프로필 주소용 이름을 주지 않는다). */
const handleOf = (info: UserInfo) => (info.name ?? '').replace(/\s+/g, '').slice(0, 60) || `member-${info.sub.slice(0, 12)}`

// ───────────── 본문(little text) ─────────────

const RESERVED = /[\\|{}@[\]()<>#*_~]/g
const escapeLittle = (text: string) => text.replace(RESERVED, (char) => `\\${char}`)

/**
 * LinkedIn 본문 형식으로 바꾼다. 예약 글자는 역슬래시로 감싸고(그렇지 않으면 글이 잘리거나 거절된다),
 * #해시태그는 {hashtag|\#|태그} 틀로 바꿔 LinkedIn에서 해시태그로 보이게 한다.
 */
export function toLittleText(text: string): string {
  // 주소(https://…/#조각) 안의 #은 해시태그가 아니다. 주소 구간은 감싸기만 한다.
  return text
    .split(/(https?:\/\/\S+)/)
    .map((part, index) => (index % 2 === 1 ? escapeLittle(part) : hashtagsOf(part)))
    .join('')
}

function hashtagsOf(text: string): string {
  let out = ''
  let last = 0
  for (const match of text.matchAll(/(^|[^\p{L}\p{N}_&])#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu)) {
    const start = (match.index ?? 0) + match[1].length
    out += escapeLittle(text.slice(last, start)) + `{hashtag|\\#|${escapeLittle(match[2])}}`
    last = start + 1 + match[2].length
  }
  return out + escapeLittle(text.slice(last))
}

// ───────────── 게시 ─────────────

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif'])

export function linkedinMediaProblem(media: { kind: 'image' | 'video'; mime: string }): string | null {
  if (media.kind === 'video') return 'LinkedIn 동영상 게시는 아직 지원하지 않습니다. 사진만 올려 주세요.'
  if (!IMAGE_TYPES.has(media.mime)) return 'LinkedIn은 사진을 JPG·PNG·GIF로만 받습니다.'
  return null
}

async function uploadImage(token: string, owner: string, data: Buffer, mime: string): Promise<string> {
  const { data: init } = await linkedinRequest(endpoints.api, '/rest/images?action=initializeUpload', {
    token, rest: true, json: { initializeUploadRequest: { owner } },
  })
  const uploadUrl = init?.value?.uploadUrl
  const image = init?.value?.image
  if (!uploadUrl || !image) throw new ConnectorError('LinkedIn이 사진 올릴 곳을 알려 주지 않았습니다.')
  // 로그인 토큰을 함께 보내므로 LinkedIn 주소일 때만 올린다(테스트의 가짜 서버는 api 주소와 같은 곳).
  const target = new URL(uploadUrl)
  if (!(target.protocol === 'https:' && (target.hostname === 'linkedin.com' || target.hostname.endsWith('.linkedin.com'))) && target.origin !== new URL(endpoints.api).origin) {
    throw new ConnectorError('LinkedIn이 알려 준 사진 올릴 곳이 LinkedIn 주소가 아닙니다.')
  }
  await linkedinRequest(uploadUrl, '', { method: 'PUT', token, bytes: data, contentType: mime })
  return String(image)
}

export const linkedin: LiveConnector = {
  async connect() {
    throw new ConnectorError('LinkedIn은 계정 연결 화면의 LinkedIn 로그인으로 연결합니다.')
  },

  async fetchAccount(account) {
    try {
      const token = await tokenOf(account)
      const info = await userInfo(token)
      return {
        profile: {
          externalId: info.sub,
          handle: handleOf(info),
          displayName: info.name ?? '',
          avatarUrl: info.picture ?? '',
          // 팔로워 수와 게시물 지표는 LinkedIn이 일반 앱에 주지 않는다. 저장된 값을 그대로 둔다.
          followers: account.followers ?? 0,
          following: 0,
          postsCount: 0,
        },
        posts: [],
        inbox: [],
      }
    } catch (error) {
      throw explain(error)
    }
  },

  async publish(account, input: PublishInput) {
    for (const media of input.media) {
      const problem = linkedinMediaProblem(media)
      if (problem) throw new ConnectorError(problem)
    }
    if (input.media.length > 20) throw new ConnectorError('LinkedIn은 사진을 20장까지 올릴 수 있습니다.')
    try {
      const token = await tokenOf(account)
      const author = `urn:li:person:${account.externalId}`
      const commentary = toLittleText(composedText(input.text, input.link))
      if (!commentary.trim() && input.media.length === 0) throw new ConnectorError('LinkedIn에 올릴 문구가 없습니다.')
      const images: { id: string; altText?: string }[] = []
      for (const media of input.media) {
        images.push({ id: await uploadImage(token, author, media.data, media.mime), ...(media.alt && { altText: media.alt.slice(0, 4086) }) })
      }
      const content = images.length === 1 ? { media: images[0] } : images.length > 1 ? { multiImage: { images } } : undefined
      let headers: Headers
      let body: any
      try {
        ;({ headers, data: body } = await linkedinRequest(endpoints.api, '/rest/posts', {
          token,
          rest: true,
          json: {
            author,
            commentary,
            visibility: 'PUBLIC',
            distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
            lifecycleState: 'PUBLISHED',
            isReshareDisabledByAuthor: false,
            ...(content && { content }),
          },
        }))
      } catch (error) {
        // 로그인 문제나 요청 내용 문제(4xx)면 올라가지 않은 것이 확실하다. 한도(429)·시간 초과(408)만 다시 시도하고,
        // 나머지 4xx는 다시 해도 같으니 멈춘다. 그 밖(5xx·네트워크)은 올라갔을 수 있어 다시 시도하지 않는다.
        const known = explain(error)
        if (known.auth) throw known
        if (error instanceof LinkedInApiError && (error.status === 429 || error.status === 408)) throw known
        if (error instanceof LinkedInApiError && error.status >= 400 && error.status < 500) throw new ConnectorError(known.message, false, false)
        throw new ConnectorError(`LinkedIn에 올리는 마지막 단계에서 답을 받지 못했습니다(${known.message}). 같은 글이 두 번 올라가지 않도록 다시 시도하지 않았습니다. LinkedIn에서 확인한 뒤 필요하면 다시 게시해 주세요.`, false, false)
      }
      // 게시물 번호는 x-restli-id 머리말로 온다. 없으면 본문의 id를 쓰고, 그것도 없으면 겹치지 않는 임시 번호를 둔다
      // (번호가 비면 지표 목록에서 다음 글과 부딪혀 기록이 사라진다).
      const urn = headers.get('x-restli-id') ?? (typeof body?.id === 'string' ? body.id : '')
      return {
        externalId: urn || `linkedin-unknown-${Date.now()}`,
        url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : 'https://www.linkedin.com/in/me/recent-activity/all/',
      }
    } catch (error) {
      throw explain(error)
    }
  },

  async reply() {
    throw new ConnectorError('LinkedIn 답장은 지원하지 않습니다. LinkedIn에서 답장해 주세요.')
  },
}

// ───────────── 로그인(소셜 로그인 공통 흐름에 넘기는 LinkedIn 몫) ─────────────

/** LinkedIn 로그인. 권한: openid·profile(회원 ID·이름·사진), w_member_social(내 이름으로 글 올리기). */
export const linkedinProvider: SocialProvider = {
  network: 'linkedin',
  label: LABEL,
  idLabel: 'LinkedIn Client ID',
  secretLabel: 'LinkedIn Client Secret',
  env: { id: 'LINKEDIN_CLIENT_ID', secret: 'LINKEDIN_CLIENT_SECRET' },
  idPattern: /^[A-Za-z0-9]{8,40}$/,
  secretPattern: /^[A-Za-z0-9._=~+/-]{8,120}$/,
  scope: ['openid', 'profile', 'w_member_social'],
  metaCallbacks: false,
  endedMessage: 'LinkedIn 로그인이 끝났습니다(LinkedIn은 60일만 유지합니다). 계정 연결 화면에서 다시 연결해 주세요.',
  authorizeUrl({ appId }, redirectUri, state) {
    const url = new URL(endpoints.authorize)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', appId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)
    url.searchParams.set('scope', this.scope.join(' '))
    return url.href
  },
  async exchange(app, code, redirectUri) {
    const { data } = await linkedinRequest(endpoints.oauth, '/oauth/v2/accessToken', {
      form: { grant_type: 'authorization_code', code, client_id: app.appId, client_secret: app.appSecret, redirect_uri: redirectUri },
    })
    if (!data?.access_token) throw new ConnectorError('LinkedIn이 토큰을 돌려주지 않았습니다.')
    const info = await userInfo(data.access_token)
    const expiresAt = Date.now() + (Number(data.expires_in) > 0 ? Number(data.expires_in) * 1000 : 60 * DAY)
    return [{ externalId: info.sub, handle: handleOf(info), displayName: info.name ?? '', avatarUrl: info.picture ?? '', token: data.access_token, expiresAt }]
  },
  isTokenInvalid: (error) => error instanceof LinkedInApiError && error.status === 401,
  explain,
}
