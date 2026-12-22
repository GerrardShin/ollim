// 소셜 네트워크별 규칙. 서버(검증)와 화면(작성기 글자 수 표시)이 함께 쓴다.
// Node 전용 API를 쓰지 않는 순수 코드만 둔다.

export const NETWORK_IDS = ['instagram', 'facebook', 'threads', 'x', 'linkedin', 'tiktok', 'youtube', 'bluesky', 'pinterest', 'naver_blog'] as const
export type Network = (typeof NETWORK_IDS)[number]

/** 개발자 앱을 등록해 소셜 로그인(OAuth)으로 연결하는 네트워크(Bluesky는 따로 bluesky-oauth.ts) */
export const SOCIAL_NETWORKS = ['threads', 'instagram', 'facebook', 'linkedin', 'youtube', 'tiktok', 'pinterest'] as const satisfies readonly Network[]
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number]
export const isSocialNetwork = (network: string): network is SocialNetwork => (SOCIAL_NETWORKS as readonly string[]).includes(network)

export const POST_KINDS = ['text', 'image', 'video', 'carousel', 'reel', 'story', 'link'] as const
export type PostKind = (typeof POST_KINDS)[number]

export const POST_KIND_LABELS: Record<PostKind, string> = {
  text: '글',
  image: '사진',
  video: '동영상',
  carousel: '캐러셀',
  reel: '릴스·쇼츠',
  story: '스토리',
  link: '링크',
}

export interface NetworkInfo {
  id: Network
  label: string
  /** 브랜드 색. 아이콘 배지에만 쓰고 차트 시리즈 색으로는 쓰지 않는다. */
  color: string
  /** 본문 최대 글자 수(X는 가중치 기준) */
  maxChars: number
  /** 게시에 꼭 필요한 첨부 */
  mediaRequired: 'none' | 'image' | 'video' | 'any'
  maxMedia: number
  /** 네트워크가 제공하는 지표. false면 화면에서 '제공 안 함'으로 보인다. */
  metrics: { impressions: boolean; reach: boolean; saves: boolean; videoViews: boolean }
  kinds: PostKind[]
  /**
   * 실제 연결: available = 지금 연결 가능, planned = 공식 API 앱 등록이 필요해 아직 데모로만 제공,
   * manual = 공식 글쓰기 API가 없어 올림은 글을 준비·예약만 하고, 붙여넣기와 발행은 사용자가 직접 한다(직접 게시).
   */
  live: 'available' | 'planned' | 'manual'
  liveNote: string
}

export const NETWORKS: Record<Network, NetworkInfo> = {
  instagram: {
    id: 'instagram', label: 'Instagram', color: '#E4405F', maxChars: 2200, mediaRequired: 'any', maxMedia: 10,
    metrics: { impressions: true, reach: true, saves: true, videoViews: true },
    kinds: ['image', 'carousel', 'reel', 'story', 'video'],
    live: 'planned', liveNote: '관리자가 Instagram 앱(Meta 개발자 앱)을 등록하면 Instagram 로그인으로 실제 연결됩니다. 비즈니스·크리에이터 계정이 필요합니다.',
  },
  facebook: {
    id: 'facebook', label: 'Facebook', color: '#0866FF', maxChars: 63206, mediaRequired: 'none', maxMedia: 10,
    metrics: { impressions: true, reach: true, saves: false, videoViews: true },
    kinds: ['text', 'image', 'video', 'link', 'reel'],
    live: 'planned', liveNote: '관리자가 Facebook 앱(Meta 개발자 앱)을 등록하면 Facebook 로그인으로 내가 관리하는 페이지를 실제로 연결합니다.',
  },
  threads: {
    id: 'threads', label: 'Threads', color: '#101010', maxChars: 500, mediaRequired: 'none', maxMedia: 10,
    metrics: { impressions: true, reach: false, saves: false, videoViews: true },
    kinds: ['text', 'image', 'video', 'carousel'],
    live: 'planned', liveNote: '관리자가 Meta 개발자 앱(Threads API)을 등록하면 Threads 로그인으로 실제 연결됩니다.',
  },
  x: {
    id: 'x', label: 'X', color: '#101010', maxChars: 280, mediaRequired: 'none', maxMedia: 4,
    metrics: { impressions: true, reach: false, saves: true, videoViews: true },
    kinds: ['text', 'image', 'video', 'link'],
    live: 'planned', liveNote: 'X는 자동 게시에 사용료(API 유료 요금제)가 들어 지원하지 않습니다.',
  },
  linkedin: {
    id: 'linkedin', label: 'LinkedIn', color: '#0A66C2', maxChars: 3000, mediaRequired: 'none', maxMedia: 9,
    metrics: { impressions: true, reach: true, saves: false, videoViews: true },
    kinds: ['text', 'image', 'video', 'link', 'carousel'],
    live: 'planned', liveNote: '관리자가 LinkedIn 개발자 앱을 등록하면 LinkedIn 로그인으로 개인 프로필에 실제로 올립니다(회사 페이지는 별도 승인 필요).',
  },
  tiktok: {
    id: 'tiktok', label: 'TikTok', color: '#101010', maxChars: 2200, mediaRequired: 'video', maxMedia: 1,
    // TikTok Display API는 도달·저장 수를 주지 않는다.
    metrics: { impressions: true, reach: false, saves: false, videoViews: true },
    kinds: ['video'],
    live: 'planned', liveNote: '관리자가 TikTok 개발자 앱(Login Kit·Content Posting API)을 등록하면 TikTok 로그인으로 실제 연결됩니다. 감사 전에는 나만 보기로만 올라갑니다.',
  },
  youtube: {
    id: 'youtube', label: 'YouTube', color: '#FF0000', maxChars: 5000, mediaRequired: 'video', maxMedia: 1,
    metrics: { impressions: true, reach: false, saves: false, videoViews: true },
    kinds: ['video'],
    live: 'planned', liveNote: '관리자가 Google Cloud OAuth 클라이언트(YouTube Data API)를 등록하면 Google 로그인으로 내 채널에 실제로 올립니다.',
  },
  bluesky: {
    id: 'bluesky', label: 'Bluesky', color: '#1185FE', maxChars: 300, mediaRequired: 'none', maxMedia: 4,
    metrics: { impressions: false, reach: false, saves: false, videoViews: false },
    kinds: ['text', 'image', 'link'],
    live: 'available', liveNote: 'Bluesky에 로그인하면 바로 자동 게시로 연결됩니다.',
  },
  pinterest: {
    id: 'pinterest', label: 'Pinterest', color: '#BD081C', maxChars: 500, mediaRequired: 'image', maxMedia: 1,
    metrics: { impressions: true, reach: false, saves: true, videoViews: false },
    kinds: ['image'],
    live: 'planned', liveNote: '관리자가 Pinterest 개발자 앱을 등록하면 Pinterest 로그인으로 실제 연결됩니다(체험 접근은 sandbox, 공개 핀은 Standard 승인 필요).',
  },
  naver_blog: {
    // 네이버는 블로그 본문 글자 수 상한을 공식 문서로 밝히지 않는다. 근거 없는 숫자를 지어내지 않도록
    // 올림이 한 글에 받는 문구 상한(normalizeInput의 70,000자)과 같은 넉넉한 내부 상한만 둔다.
    // 첨부 개수도 같은 까닭으로 올림의 첨부 상한(10개)을 그대로 쓴다.
    id: 'naver_blog', label: '네이버 블로그', color: '#03C75A', maxChars: 70_000, mediaRequired: 'none', maxMedia: 10,
    metrics: { impressions: false, reach: false, saves: false, videoViews: false },
    kinds: ['text', 'image', 'link'],
    live: 'manual',
    liveNote: '네이버 블로그는 공식 글쓰기 API가 없습니다. 올림은 글을 예약·정리해 두고, 붙여넣기와 발행은 네이버에서 직접 합니다(직접 게시).',
  },
}

/** 직접 게시만 되는 네트워크인지(공식 글쓰기 API가 없어 사용자가 붙여넣고 발행한다) */
export function isManualNetwork(network: Network): boolean {
  return NETWORKS[network].live === 'manual'
}

interface ManualInfo {
  /** 프로필·게시물 주소로 받을 도메인(하위 도메인 포함) */
  hosts: string[]
  /** 글을 올리러 갈 주소. 글을 미리 채워 주는 공식 공유 주소가 있으면 그 주소에 글을 넣는다 */
  compose: (handle: string, text: string) => string
  /** compose가 글을 미리 채워 주는지(Threads·X의 공식 웹 인텐트) */
  prefill?: boolean
}

/**
 * 직접 게시를 쓸 수 있는 네트워크. 올림은 그 네트워크에 접속하지 않고, 예약 시각이 되면 '직접 게시 대기'로 알린 뒤
 * 사용자가 글을 복사하고 사진을 받아 직접 올린다. 개발자 앱 심사가 없어도 누구나 쓸 수 있다.
 * Bluesky는 심사 없이 자동 게시가 되므로 뺀다.
 */
const MANUAL: Partial<Record<Network, ManualInfo>> = {
  naver_blog: { hosts: ['blog.naver.com'], compose: (handle) => naverWriteUrl(handle) },
  instagram: { hosts: ['instagram.com'], compose: () => 'https://www.instagram.com/' },
  facebook: { hosts: ['facebook.com'], compose: (handle) => `https://www.facebook.com/${encodeURIComponent(handle)}` },
  threads: { hosts: ['threads.com', 'threads.net'], compose: (_, text) => `https://www.threads.com/intent/post?text=${encodeURIComponent(text)}`, prefill: true },
  x: { hosts: ['x.com', 'twitter.com'], compose: (_, text) => `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`, prefill: true },
  linkedin: { hosts: ['linkedin.com'], compose: () => 'https://www.linkedin.com/feed/' },
  tiktok: { hosts: ['tiktok.com'], compose: () => 'https://www.tiktok.com/upload' },
  youtube: { hosts: ['youtube.com', 'youtu.be'], compose: () => 'https://studio.youtube.com/' },
  pinterest: { hosts: ['pinterest.com', 'pin.it'], compose: () => 'https://www.pinterest.com/pin-creation-tool/' },
}

/** 직접 게시 계정으로 추가할 수 있는 네트워크인지 */
export const canPublishManually = (network: Network): boolean => !!MANUAL[network]

/** 직접 게시할 때 여는 주소. 글이 미리 채워지면 prefilled가 true */
export function manualCompose(network: Network, handle: string, text: string): { url: string; prefilled: boolean } {
  const info = MANUAL[network]
  if (!info) return { url: profileUrl(network, handle), prefilled: false }
  const url = info.compose(handle, text)
  // 아주 긴 글을 주소에 넣으면 열리지 않는 브라우저가 있어, 그때는 글 없이 연다(글은 복사해 붙여넣는다).
  if (info.prefill && url.length > 6000) return { url: info.compose(handle, ''), prefilled: false }
  return { url, prefilled: !!info.prefill }
}

const hostMatches = (host: string, allowed: string[]) => allowed.some((name) => host === name || host.endsWith(`.${name}`))

/**
 * 직접 게시 계정의 아이디를 정리한다. 프로필 주소를 붙여넣어도 아이디만 남긴다. 규칙에 맞지 않으면 null.
 */
export function normalizeManualHandle(network: Network, value: string): string | null {
  if (network === 'naver_blog') return normalizeNaverBlogId(value)
  const info = MANUAL[network]
  if (!info) return null
  let id = value.trim()
  if (id.includes('/')) {
    try {
      const url = new URL(/^https?:\/\//i.test(id) ? id : `https://${id}`)
      if (!hostMatches(url.hostname.toLowerCase(), info.hosts)) return null
      const parts = url.pathname.split('/').filter(Boolean)
      // linkedin.com/in/이름, youtube.com/channel/UC…처럼 종류가 앞에 붙는 주소는 그다음이 아이디다.
      if (parts.length > 1 && /^(in|company|channel|c|user|p|pages)$/i.test(parts[0])) parts.shift()
      // facebook.com/profile.php?id=숫자
      id = (network === 'facebook' && url.searchParams.get('id')) || decodeURIComponent(parts[0] ?? '')
    } catch {
      return null
    }
  }
  id = id.replace(/^@+/, '')
  return /^[\p{L}\p{N}._-]{1,100}$/u.test(id) ? id : null
}

/** 직접 게시 완료 때 받는 게시 주소인지(그 네트워크의 https 주소만) */
export function isManualPostUrl(network: Network, value: string): boolean {
  if (network === 'naver_blog') return isNaverBlogPostUrl(value)
  const info = MANUAL[network]
  if (!info || !/^https:\/\//i.test(value)) return false
  try {
    return hostMatches(new URL(value).hostname.toLowerCase(), info.hosts)
  } catch {
    return false
  }
}

/** 경쟁사 비교를 할 수 있는 네트워크. 직접 게시 네트워크는 공개 지표를 가져올 수 없어 뺀다. */
export const COMPETITOR_NETWORK_IDS: Network[] = NETWORK_IDS.filter((network) => !isManualNetwork(network))

/** 네이버 블로그 아이디(blog.naver.com/ 뒤의 글자): 영문·숫자·_·- 만. 길이는 넉넉한 안전 상한만 둔다. */
const NAVER_BLOG_ID = /^[A-Za-z0-9_-]{1,50}$/

/**
 * 네이버 블로그 아이디를 정리한다. 'https://blog.naver.com/아이디'나 '@아이디'처럼 넣어도 아이디만 남긴다.
 * 규칙에 맞지 않으면 null.
 */
export function normalizeNaverBlogId(value: string): string | null {
  let id = value.trim().replace(/^@+/, '')
  // 글 주소(예: m.blog.naver.com/PostView.naver?blogId=아이디&logNo=…)는 blogId 값이 아이디다.
  const fromQuery = id.match(/^(?:https?:\/\/)?(?:m\.)?blog\.naver\.com\/[^?#\s]*\?(?:[^#\s]*&)?blogId=([^&#\s]+)/i)
  if (fromQuery) return NAVER_BLOG_ID.test(fromQuery[1]) ? fromQuery[1] : null
  const fromUrl = id.match(/^(?:https?:\/\/)?(?:m\.)?blog\.naver\.com\/([^/?#\s]+)(?:[/?#].*)?$/i)
  if (fromUrl) id = fromUrl[1]
  return NAVER_BLOG_ID.test(id) ? id : null
}

/** 네이버 블로그 글쓰기 화면 주소(사용자가 새 탭으로 연다. 올림은 이 주소에 접속하지 않는다) */
export function naverWriteUrl(blogId: string): string {
  return `https://blog.naver.com/${encodeURIComponent(blogId)}?Redirect=Write&`
}

/** 네이버 블로그 게시 주소인지(PC·모바일 주소만) */
export function isNaverBlogPostUrl(value: string): boolean {
  if (!/^https:\/\/(m\.)?blog\.naver\.com\//.test(value)) return false
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}

/** 게시할 문구(링크가 본문에 없으면 끝에 붙인다. 게시할 때도, 직접 게시 복사 화면에서도 똑같이 붙인다) */
export function composedText(text: string, link: string): string {
  return link && !text.includes(link) ? `${text}\n\n${link}`.trim() : text
}

/**
 * 블로그 글 나누기: 첫 줄은 제목, 나머지는 본문. 본문은 앞쪽 빈 줄과 끝 공백만 떼고
 * 문단·빈 줄·해시태그는 그대로 둔다.
 */
export function splitTitleBody(text: string): { title: string; body: string } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const title = (lines[0] ?? '').trim()
  const rest = lines.slice(1)
  while (rest.length && !rest[0].trim()) rest.shift()
  return { title, body: rest.join('\n').replace(/\s+$/, '') }
}

/** 본문에 나온 순서대로 해시태그를 뽑는다(대소문자 유지, # 제외). 네이버 태그 칸에 넣을 때 쓴다. */
export function hashtagsInOrder(text: string): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const match of text.matchAll(/(?:^|[^\p{L}\p{N}_&])#([\p{L}\p{N}_]{1,64})/gu)) {
    const tag = match[1]
    if (/^\d+$/.test(tag) || seen.has(tag.toLowerCase())) continue
    seen.add(tag.toLowerCase())
    tags.push(tag)
  }
  return tags
}

export function isNetwork(value: unknown): value is Network {
  return typeof value === 'string' && (NETWORK_IDS as readonly string[]).includes(value)
}

/** 앞에 붙은 @와 공백을 떼어 낸다. */
export function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^@+/, '')
}

export function profileUrl(network: Network, handle: string): string {
  const h = encodeURIComponent(normalizeHandle(handle))
  switch (network) {
    case 'instagram': return `https://www.instagram.com/${h}/`
    case 'facebook': return `https://www.facebook.com/${h}`
    case 'threads': return `https://www.threads.com/@${h}`
    case 'x': return `https://x.com/${h}`
    case 'linkedin': return `https://www.linkedin.com/company/${h}/`
    case 'tiktok': return `https://www.tiktok.com/@${h}`
    // customUrl이 없는 채널은 채널 ID(UC…)를 핸들로 쓴다.
    case 'youtube': return /^UC[\w-]{22}$/.test(normalizeHandle(handle)) ? `https://www.youtube.com/channel/${h}` : `https://www.youtube.com/@${h}`
    case 'bluesky': return `https://bsky.app/profile/${h}`
    case 'pinterest': return `https://www.pinterest.com/${h}/`
    case 'naver_blog': return `https://blog.naver.com/${h}`
  }
}

// X(트위터)는 한글·이모지 같은 글자를 2자로 센다(twitter-text 가중치 규칙).
const X_LIGHT_RANGES: [number, number][] = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]]
const URL_PATTERN = /https?:\/\/[^\s]+/g
const segmenter = new Intl.Segmenter('ko', { granularity: 'grapheme' })

function graphemeCount(text: string): number {
  let count = 0
  for (const _ of segmenter.segment(text)) count++
  return count
}

/** 네트워크가 세는 방식으로 글자 수를 센다. */
export function countChars(network: Network, text: string): number {
  if (network === 'x') {
    let total = 0
    const rest = text.replace(URL_PATTERN, () => {
      total += 23
      return ''
    })
    for (const ch of rest) {
      const code = ch.codePointAt(0) ?? 0
      total += X_LIGHT_RANGES.some(([a, b]) => code >= a && code <= b) ? 1 : 2
    }
    return total
  }
  if (network === 'bluesky' || network === 'threads') return graphemeCount(text)
  return [...text].length
}

/** 본문에서 해시태그를 뽑는다(소문자, # 제외). */
export function extractHashtags(text: string): string[] {
  const tags = new Set<string>()
  for (const match of text.matchAll(/(?:^|[^\p{L}\p{N}_&])#([\p{L}\p{N}_]{1,64})/gu)) {
    if (!/^\d+$/.test(match[1])) tags.add(match[1].toLowerCase())
  }
  return [...tags]
}
