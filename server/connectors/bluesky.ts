// Bluesky(AT Protocol) 커넥터. 게시·지표 수집·알림·답장을 한다.
// 로그인은 두 가지다. Bluesky 로그인(OAuth, 권장)이면 bluesky-oauth.ts가 여는 요청 통로(DPoP)를 쓰고,
// 앱 비밀번호면 핸들과 앱 비밀번호로 세션을 만든다.
// 공개 프로필과 게시물은 로그인 없이 public.api.bsky.app에서 읽는다(경쟁사 분석에도 쓴다).

import { normalizeHandle } from '../networks.ts'
import type { PostKind } from '../networks.ts'
import { ConnectorError } from './types.ts'
import type { InboxSnapshot, LiveAccountRef, LiveConnector, OAuthChannel, PostSnapshot, ProfileSnapshot, PublishInput } from './types.ts'

const PUBLIC_API = 'https://public.api.bsky.app'
export const DEFAULT_SERVICE = 'https://bsky.social'
const TIMEOUT = 20_000
const MAX_IMAGE_BYTES = 1_000_000
const APP_PASSWORD = /^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i

interface Session {
  accessJwt: string
  refreshJwt: string
  did: string
  handle: string
  pds: string
  expiresAt: number
}

class XrpcError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** 계정 id → 로그인 세션(이 프로세스 안에서만 보관) */
const sessions = new Map<number, Session>()

interface XrpcOptions {
  method?: 'GET' | 'POST'
  params?: Record<string, string | number | undefined>
  json?: unknown
  bytes?: Buffer
  contentType?: string
  token?: string
}

/** base가 주소면 그 서버로 바로 보내고, OAuth 요청 통로면 그 통로로 보낸다(인증은 통로가 붙인다). */
async function xrpc<T>(base: string | OAuthChannel, nsid: string, options: XrpcOptions = {}): Promise<T> {
  const url = new URL(`/xrpc/${nsid}`, typeof base === 'string' ? base : 'https://pds.invalid')
  for (const [key, value] of Object.entries(options.params ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  const headers: Record<string, string> = { accept: 'application/json' }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  let body: BodyInit | undefined
  if (options.json !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.json)
  } else if (options.bytes) {
    headers['content-type'] = options.contentType ?? 'application/octet-stream'
    body = new Uint8Array(options.bytes)
  }
  const init: RequestInit = { method: options.method ?? (body ? 'POST' : 'GET'), headers, body, signal: AbortSignal.timeout(TIMEOUT) }
  let response: Response
  try {
    response = typeof base === 'string' ? await fetch(url, init) : await base.send(url.pathname + url.search, init)
  } catch (error) {
    if (error instanceof ConnectorError) throw error
    throw new ConnectorError(`Bluesky에 연결하지 못했습니다(${(error as Error).name === 'TimeoutError' ? '시간 초과' : '네트워크 오류'}).`)
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string }
  if (!response.ok) throw new XrpcError(response.status, data.error ?? `HTTP${response.status}`, data.message ?? '')
  return data as T
}

/** Bluesky 오류를 사람이 읽을 문장으로 바꾼다. oauth면 Bluesky 로그인으로 연결한 계정이다. */
function explain(error: unknown, oauth = false): ConnectorError {
  if (error instanceof ConnectorError) return error
  if (!(error instanceof XrpcError)) return new ConnectorError(`Bluesky 처리 중 오류가 났습니다: ${(error as Error).message}`)
  const relogin = oauth
    ? 'Bluesky 로그인이 끝났습니다. 계정 연결 화면에서 다시 연결해 주세요.'
    : 'Bluesky 로그인 정보가 맞지 않습니다. 핸들과 앱 비밀번호를 다시 확인해 주세요.'
  // OAuth 토큰에 그 일을 할 권한이 없을 때(Bluesky 쪽 권한 이름이 바뀌었거나 일부만 허락한 경우)
  if (error.code === 'ScopeMissingError' || (error.status === 403 && /scope/i.test(`${error.code} ${error.message}`))) {
    return new ConnectorError('Bluesky가 이 작업 권한을 주지 않았습니다. 계정 연결 화면에서 다시 연결해 주세요.', true)
  }
  switch (error.code) {
    case 'AuthenticationRequired':
    case 'InvalidToken':
    case 'ExpiredToken':
    case 'invalid_token':
      return new ConnectorError(relogin, true)
    case 'AuthFactorTokenRequired':
      return new ConnectorError('이 계정은 이메일 2단계 인증을 쓰고 있습니다. 일반 비밀번호 대신 앱 비밀번호를 넣어 주세요.', true)
    case 'AccountTakedown':
    case 'AccountDeactivated':
      return new ConnectorError('Bluesky 계정이 정지되었거나 비활성 상태입니다.', true)
    case 'RateLimitExceeded':
      return new ConnectorError('Bluesky 요청 한도를 넘었습니다. 잠시 뒤에 다시 시도해 주세요.')
    case 'InvalidRequest':
      if (/actor|profile|resolve/i.test(error.message)) return new ConnectorError('그 핸들의 Bluesky 계정을 찾지 못했습니다.')
      return new ConnectorError(`Bluesky가 요청을 거절했습니다: ${error.message}`)
    case 'BlobTooLarge':
      return new ConnectorError('이미지가 너무 큽니다. Bluesky는 장당 1MB까지 받습니다.')
    default:
      if (error.status === 401) return new ConnectorError(relogin, true)
      return new ConnectorError(`Bluesky 오류(${error.code}): ${error.message || '알 수 없는 오류'}`)
  }
}

/** 'name' 처럼 점이 없으면 bsky.social 핸들로 본다. */
export function normalizeBlueskyHandle(handle: string): string {
  const clean = normalizeHandle(handle).toLowerCase()
  return clean.includes('.') || clean.startsWith('did:') ? clean : `${clean}.bsky.social`
}

async function login(service: string, identifier: string, password: string): Promise<Session> {
  const data = await xrpc<{ accessJwt: string; refreshJwt: string; did: string; handle: string; didDoc?: { service?: { id: string; serviceEndpoint: string }[] } }>(
    service, 'com.atproto.server.createSession', { json: { identifier, password } },
  )
  const pds = data.didDoc?.service?.find((s) => s.id === '#atproto_pds')?.serviceEndpoint ?? service
  return { accessJwt: data.accessJwt, refreshJwt: data.refreshJwt, did: data.did, handle: data.handle, pds, expiresAt: Date.now() + 90 * 60_000 }
}

async function sessionFor(account: LiveAccountRef, fresh = false): Promise<Session> {
  const cached = sessions.get(account.id)
  if (cached && !fresh && cached.expiresAt > Date.now()) return cached
  if (cached && !fresh) {
    try {
      const data = await xrpc<{ accessJwt: string; refreshJwt: string; did: string; handle: string }>(
        cached.pds, 'com.atproto.server.refreshSession', { method: 'POST', token: cached.refreshJwt },
      )
      const next = { ...cached, ...data, expiresAt: Date.now() + 90 * 60_000 }
      sessions.set(account.id, next)
      return next
    } catch {
      // 갱신 토큰도 끝났으면 다시 로그인한다.
    }
  }
  const password = account.credentials.appPassword
  if (!password) throw new ConnectorError('저장된 앱 비밀번호가 없습니다. 계정을 다시 연결해 주세요.', true)
  try {
    const session = await login(account.credentials.service || DEFAULT_SERVICE, account.externalId || account.handle, password)
    sessions.set(account.id, session)
    return session
  } catch (error) {
    throw explain(error)
  }
}

/** 로그인한 계정으로 XRPC를 부르는 방법. 앱 비밀번호 세션과 Bluesky 로그인(OAuth)이 같은 모양을 쓴다. */
interface Caller {
  did: string
  handle: string
  call<T>(nsid: string, options?: XrpcOptions): Promise<T>
}

/** 로그인이 필요한 요청을 계정의 로그인 방식에 맞춰 보낸다. */
async function withAccount<T>(account: LiveAccountRef, run: (caller: Caller) => Promise<T>): Promise<T> {
  if (account.oauth) {
    // 토큰 갱신과 DPoP 재시도는 요청 통로가 맡는다.
    const channel = await account.oauth()
    try {
      return await run({ did: channel.did, handle: account.handle, call: (nsid, options) => xrpc(channel, nsid, options) })
    } catch (error) {
      throw explain(error, true)
    }
  }
  return withSession(account, (session) =>
    run({ did: session.did, handle: session.handle, call: (nsid, options) => xrpc(session.pds, nsid, { ...options, token: session.accessJwt }) }),
  )
}

/** 앱 비밀번호 세션으로 보내는 요청. 토큰이 만료됐으면 한 번 다시 로그인해서 재시도한다. */
async function withSession<T>(account: LiveAccountRef, run: (session: Session) => Promise<T>): Promise<T> {
  try {
    return await run(await sessionFor(account))
  } catch (error) {
    if (error instanceof XrpcError && ['ExpiredToken', 'InvalidToken'].includes(error.code)) {
      sessions.delete(account.id)
      try {
        return await run(await sessionFor(account, true))
      } catch (retry) {
        throw explain(retry)
      }
    }
    throw explain(error)
  }
}

// ───────────── 변환 ─────────────

interface BskyProfile {
  did: string
  handle: string
  displayName?: string
  avatar?: string
  followersCount?: number
  followsCount?: number
  postsCount?: number
}

interface BskyPost {
  uri: string
  cid: string
  author: { did: string; handle: string; displayName?: string; avatar?: string }
  record: { text?: string; createdAt?: string; reply?: { root?: { uri: string; cid: string }; parent?: { uri: string; cid: string } } }
  embed?: { $type?: string; images?: { thumb?: string }[]; external?: { thumb?: string }; thumbnail?: string; media?: { $type?: string; images?: { thumb?: string }[]; thumbnail?: string } }
  replyCount?: number
  repostCount?: number
  likeCount?: number
  quoteCount?: number
  bookmarkCount?: number
  indexedAt: string
}

function toProfile(p: BskyProfile): ProfileSnapshot {
  return {
    externalId: p.did,
    handle: p.handle,
    displayName: p.displayName ?? '',
    avatarUrl: p.avatar ?? '',
    followers: p.followersCount ?? 0,
    following: p.followsCount ?? 0,
    postsCount: p.postsCount ?? 0,
  }
}

/** at://did/app.bsky.feed.post/rkey → https://bsky.app/profile/did/post/rkey */
export function webUrl(uri: string, handle?: string): string {
  const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri)
  return match ? `https://bsky.app/profile/${handle ?? match[1]}/post/${match[2]}` : ''
}

function kindOf(embed: BskyPost['embed']): { kind: PostKind; thumbnail: string } {
  const type = embed?.$type ?? ''
  const media = type.startsWith('app.bsky.embed.recordWithMedia') ? embed?.media : embed
  const mediaType = media?.$type ?? type
  if (mediaType.startsWith('app.bsky.embed.images')) return { kind: 'image', thumbnail: media?.images?.[0]?.thumb ?? '' }
  if (mediaType.startsWith('app.bsky.embed.video')) return { kind: 'video', thumbnail: media?.thumbnail ?? '' }
  if (type.startsWith('app.bsky.embed.external')) return { kind: 'link', thumbnail: embed?.external?.thumb ?? '' }
  return { kind: 'text', thumbnail: '' }
}

function toPost(post: BskyPost): PostSnapshot {
  const indexed = Date.parse(post.indexedAt)
  const created = Date.parse(post.record.createdAt ?? '')
  // createdAt은 쓰는 앱이 정한 값이라 미래거나 엉뚱할 수 있다. 그럴 땐 서버가 받은 시각을 쓴다.
  const publishedAt = Number.isFinite(created) && created <= indexed + 86_400_000 ? created : indexed
  const { kind, thumbnail } = kindOf(post.embed)
  return {
    externalId: post.uri,
    url: webUrl(post.uri, post.author.handle),
    text: post.record.text ?? '',
    kind,
    thumbnail,
    publishedAt,
    likes: post.likeCount ?? 0,
    comments: post.replyCount ?? 0,
    shares: (post.repostCount ?? 0) + (post.quoteCount ?? 0),
    saves: post.bookmarkCount ?? 0,
    impressions: null,
    reach: null,
    videoViews: null,
    clicks: 0,
  }
}

/** 공개 프로필(로그인 없이). Bluesky 로그인으로 연결할 때 핸들·이름을 채우는 데도 쓴다. */
export async function blueskyProfile(actor: string): Promise<ProfileSnapshot> {
  try {
    return toProfile(await xrpc<BskyProfile>(PUBLIC_API, 'app.bsky.actor.getProfile', { params: { actor } }))
  } catch (error) {
    throw explain(error)
  }
}

/** 작성자 본인 글(답글·리포스트 제외)을 최대 200개까지 */
async function publicPosts(actor: string, did: string): Promise<PostSnapshot[]> {
  const out: PostSnapshot[] = []
  let cursor: string | undefined
  try {
    for (let page = 0; page < 2; page++) {
      const data = await xrpc<{ cursor?: string; feed: { post: BskyPost; reason?: { $type?: string } }[] }>(
        PUBLIC_API, 'app.bsky.feed.getAuthorFeed', { params: { actor, limit: 100, filter: 'posts_no_replies', cursor } },
      )
      for (const item of data.feed) {
        if (item.reason?.$type?.includes('reasonRepost')) continue
        if (item.post.author.did !== did) continue
        out.push(toPost(item.post))
      }
      if (!data.cursor || data.feed.length === 0) break
      cursor = data.cursor
    }
  } catch (error) {
    throw explain(error)
  }
  return out
}

// ───────────── 본문 꾸밈(링크·해시태그) ─────────────

const encoder = new TextEncoder()
const byteOffset = (text: string, index: number) => encoder.encode(text.slice(0, index)).length

/** 링크와 해시태그를 Bluesky facet으로 표시한다. 위치는 UTF-8 바이트 기준이어야 한다. */
export function buildFacets(text: string) {
  const facets: { index: { byteStart: number; byteEnd: number }; features: Record<string, string>[] }[] = []
  for (const match of text.matchAll(/https?:\/\/[^\s]+/g)) {
    const uri = match[0].replace(/[.,;:!?)\]}'"]+$/, '')
    const start = match.index ?? 0
    facets.push({
      index: { byteStart: byteOffset(text, start), byteEnd: byteOffset(text, start + uri.length) },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri }],
    })
  }
  for (const match of text.matchAll(/(^|\s)#([^\s#]+)/gu)) {
    const tag = match[2].replace(/[\p{P}]+$/u, '')
    if (!tag || /^\d+$/.test(tag) || tag.length > 64) continue
    const start = (match.index ?? 0) + match[1].length
    facets.push({
      index: { byteStart: byteOffset(text, start), byteEnd: byteOffset(text, start + 1 + tag.length) },
      features: [{ $type: 'app.bsky.richtext.facet#tag', tag }],
    })
  }
  return facets
}

// ───────────── 커넥터 ─────────────

interface Notification {
  uri: string
  cid: string
  author: { did: string; handle: string; displayName?: string; avatar?: string }
  reason: string
  reasonSubject?: string
  record: { text?: string; reply?: { root?: { uri: string; cid: string }; parent?: { uri: string; cid: string } } }
  indexedAt: string
}

export const bluesky: LiveConnector = {
  async connect(handle, credentials) {
    const identifier = normalizeBlueskyHandle(handle)
    const appPassword = (credentials.appPassword ?? '').trim()
    const service = (credentials.service || DEFAULT_SERVICE).trim().replace(/\/+$/, '')
    if (!APP_PASSWORD.test(appPassword)) {
      throw new ConnectorError('앱 비밀번호(xxxx-xxxx-xxxx-xxxx 모양)를 넣어 주세요. Bluesky 설정 > 개인정보 및 보안 > 앱 비밀번호에서 만들 수 있습니다.', true)
    }
    if (!/^https:\/\//.test(service)) throw new ConnectorError('서비스 주소는 https:// 로 시작해야 합니다.')
    let session: Session
    try {
      session = await login(service, identifier, appPassword)
    } catch (error) {
      throw explain(error)
    }
    const profile = await blueskyProfile(session.did).catch(() => ({
      externalId: session.did, handle: session.handle, displayName: '', avatarUrl: '', followers: 0, following: 0, postsCount: 0,
    }))
    return { profile, credentials: { appPassword, service } }
  },

  async fetchAccount(account) {
    return withAccount(account, async (caller) => {
      const profile = await blueskyProfile(caller.did)
      const posts = await publicPosts(caller.did, caller.did)
      const data = await caller.call<{ notifications: Notification[] }>('app.bsky.notification.listNotifications', { params: { limit: 50 } })
      const inbox: InboxSnapshot[] = data.notifications
        .filter((n) => ['reply', 'mention', 'quote'].includes(n.reason) && n.author.did !== caller.did)
        .map((n) => ({
          externalId: n.uri,
          kind: n.reason === 'reply' ? 'comment' : 'mention',
          authorHandle: n.author.handle,
          authorName: n.author.displayName ?? '',
          authorAvatar: n.author.avatar ?? '',
          text: n.record.text ?? '',
          postUrl: webUrl(n.reason === 'reply' ? n.record.reply?.parent?.uri ?? n.uri : n.uri),
          postExcerpt: '',
          receivedAt: Date.parse(n.indexedAt),
          ref: JSON.stringify({ uri: n.uri, cid: n.cid, rootUri: n.record.reply?.root?.uri, rootCid: n.record.reply?.root?.cid }),
        }))
      return { profile, posts, inbox }
    })
  },

  async publish(account, input: PublishInput) {
    if (input.media.some((m) => m.kind === 'video')) throw new ConnectorError('Bluesky 동영상 게시는 아직 지원하지 않습니다. 사진만 올려 주세요.')
    const tooBig = input.media.find((m) => m.data.length > MAX_IMAGE_BYTES)
    if (tooBig) throw new ConnectorError('Bluesky는 사진 한 장에 1MB까지 받습니다. 사진 크기를 줄여 주세요.')
    const text = input.link && !input.text.includes(input.link) ? `${input.text}\n\n${input.link}`.trim() : input.text
    return withAccount(account, async (caller) => {
      const images = []
      for (const media of input.media.slice(0, 4)) {
        const { blob } = await caller.call<{ blob: unknown }>('com.atproto.repo.uploadBlob', { bytes: media.data, contentType: media.mime })
        images.push({ alt: media.alt, image: blob })
      }
      const facets = buildFacets(text)
      const record: Record<string, unknown> = {
        $type: 'app.bsky.feed.post',
        text,
        createdAt: new Date().toISOString(),
        ...(/[가-힣]/.test(text) && { langs: ['ko'] }),
        ...(facets.length && { facets }),
        ...(images.length && { embed: { $type: 'app.bsky.embed.images', images } }),
      }
      const created = await caller.call<{ uri: string; cid: string }>('com.atproto.repo.createRecord', {
        json: { repo: caller.did, collection: 'app.bsky.feed.post', record },
      })
      return { externalId: created.uri, url: webUrl(created.uri, caller.handle) }
    })
  },

  async reply(account, ref, text) {
    let target: { uri: string; cid: string; rootUri?: string; rootCid?: string }
    try {
      target = JSON.parse(ref)
    } catch {
      throw new ConnectorError('답장할 원본 글 정보를 찾지 못했습니다.')
    }
    return withAccount(account, async (caller) => {
      const facets = buildFacets(text)
      const record = {
        $type: 'app.bsky.feed.post',
        text,
        createdAt: new Date().toISOString(),
        ...(facets.length && { facets }),
        reply: {
          root: { uri: target.rootUri ?? target.uri, cid: target.rootCid ?? target.cid },
          parent: { uri: target.uri, cid: target.cid },
        },
      }
      const created = await caller.call<{ uri: string; cid: string }>('com.atproto.repo.createRecord', {
        json: { repo: caller.did, collection: 'app.bsky.feed.post', record },
      })
      return { externalId: created.uri, url: webUrl(created.uri, caller.handle) }
    })
  },

  async fetchPublic(handle) {
    const profile = await blueskyProfile(normalizeBlueskyHandle(handle))
    return { profile, posts: await publicPosts(profile.externalId, profile.externalId) }
  },
}
