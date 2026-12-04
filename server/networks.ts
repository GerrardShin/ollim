// 소셜 네트워크별 규칙. 서버(검증)와 화면(작성기 글자 수 표시)이 함께 쓴다.
// Node 전용 API를 쓰지 않는 순수 코드만 둔다.

export const NETWORK_IDS = ['instagram', 'facebook', 'threads', 'x', 'linkedin', 'tiktok', 'youtube', 'bluesky', 'pinterest'] as const
export type Network = (typeof NETWORK_IDS)[number]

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
  /** 실제 연결: available = 지금 연결 가능, planned = 공식 API 앱 등록이 필요해 아직 데모로만 제공 */
  live: 'available' | 'planned'
  liveNote: string
}

export const NETWORKS: Record<Network, NetworkInfo> = {
  instagram: {
    id: 'instagram', label: 'Instagram', color: '#E4405F', maxChars: 2200, mediaRequired: 'any', maxMedia: 10,
    metrics: { impressions: true, reach: true, saves: true, videoViews: true },
    kinds: ['image', 'carousel', 'reel', 'story', 'video'],
    live: 'planned', liveNote: 'Meta 개발자 앱(Instagram Graph API)과 비즈니스·크리에이터 계정이 필요합니다.',
  },
  facebook: {
    id: 'facebook', label: 'Facebook', color: '#0866FF', maxChars: 63206, mediaRequired: 'none', maxMedia: 10,
    metrics: { impressions: true, reach: true, saves: false, videoViews: true },
    kinds: ['text', 'image', 'video', 'link', 'reel'],
    live: 'planned', liveNote: 'Meta 개발자 앱과 페이지 관리 권한 심사가 필요합니다.',
  },
  threads: {
    id: 'threads', label: 'Threads', color: '#101010', maxChars: 500, mediaRequired: 'none', maxMedia: 10,
    metrics: { impressions: true, reach: false, saves: false, videoViews: true },
    kinds: ['text', 'image', 'video', 'carousel'],
    live: 'planned', liveNote: 'Meta 개발자 앱(Threads API) 등록이 필요합니다.',
  },
  x: {
    id: 'x', label: 'X', color: '#101010', maxChars: 280, mediaRequired: 'none', maxMedia: 4,
    metrics: { impressions: true, reach: false, saves: true, videoViews: true },
    kinds: ['text', 'image', 'video', 'link'],
    live: 'planned', liveNote: 'X API 유료 요금제(Basic 이상)와 개발자 앱이 필요합니다.',
  },
  linkedin: {
    id: 'linkedin', label: 'LinkedIn', color: '#0A66C2', maxChars: 3000, mediaRequired: 'none', maxMedia: 9,
    metrics: { impressions: true, reach: true, saves: false, videoViews: true },
    kinds: ['text', 'image', 'video', 'link', 'carousel'],
    live: 'planned', liveNote: 'LinkedIn 개발자 앱과 Community Management API 승인이 필요합니다.',
  },
  tiktok: {
    id: 'tiktok', label: 'TikTok', color: '#101010', maxChars: 2200, mediaRequired: 'video', maxMedia: 1,
    metrics: { impressions: true, reach: true, saves: true, videoViews: true },
    kinds: ['video'],
    live: 'planned', liveNote: 'TikTok 개발자 앱(Content Posting API) 승인이 필요합니다.',
  },
  youtube: {
    id: 'youtube', label: 'YouTube', color: '#FF0000', maxChars: 5000, mediaRequired: 'video', maxMedia: 1,
    metrics: { impressions: true, reach: false, saves: false, videoViews: true },
    kinds: ['video'],
    live: 'planned', liveNote: 'Google Cloud 프로젝트(YouTube Data API)와 OAuth 동의 화면 설정이 필요합니다.',
  },
  bluesky: {
    id: 'bluesky', label: 'Bluesky', color: '#1185FE', maxChars: 300, mediaRequired: 'none', maxMedia: 4,
    metrics: { impressions: false, reach: false, saves: false, videoViews: false },
    kinds: ['text', 'image', 'link'],
    live: 'available', liveNote: '핸들과 앱 비밀번호만 있으면 바로 연결됩니다.',
  },
  pinterest: {
    id: 'pinterest', label: 'Pinterest', color: '#BD081C', maxChars: 500, mediaRequired: 'image', maxMedia: 1,
    metrics: { impressions: true, reach: false, saves: true, videoViews: false },
    kinds: ['image', 'video'],
    live: 'planned', liveNote: 'Pinterest 개발자 앱(Standard 접근 권한)이 필요합니다.',
  },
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
    case 'youtube': return `https://www.youtube.com/@${h}`
    case 'bluesky': return `https://bsky.app/profile/${h}`
    case 'pinterest': return `https://www.pinterest.com/${h}/`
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
