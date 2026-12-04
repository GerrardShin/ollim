import type { PostKind } from '../networks.ts'
import type { InboxKind } from '../types.ts'

/** 소셜 네트워크에서 받아 온 프로필 */
export interface ProfileSnapshot {
  externalId: string
  handle: string
  displayName: string
  avatarUrl: string
  followers: number
  following: number
  postsCount: number
}

export interface PostSnapshot {
  externalId: string
  url: string
  text: string
  kind: PostKind
  thumbnail: string
  publishedAt: number
  likes: number
  comments: number
  shares: number
  saves: number
  impressions: number | null
  reach: number | null
  videoViews: number | null
  clicks: number
}

export interface InboxSnapshot {
  externalId: string
  kind: InboxKind
  authorHandle: string
  authorName: string
  authorAvatar: string
  text: string
  postUrl: string
  postExcerpt: string
  receivedAt: number
  /** 답장할 때 필요한 원본 정보(JSON 문자열) */
  ref: string
}

export interface PublishMedia {
  kind: 'image' | 'video'
  mime: string
  data: Buffer
  alt: string
}

export interface PublishInput {
  text: string
  media: PublishMedia[]
  link: string
}

export interface LiveAccountRef {
  id: number
  handle: string
  externalId: string
  credentials: Record<string, string>
}

/** 공식 API로 실제 계정과 연결하는 커넥터 */
export interface LiveConnector {
  /** 연결할 때 자격 증명을 확인하고 프로필을 받아 온다. 저장할 자격 증명을 돌려준다. */
  connect(handle: string, credentials: Record<string, string>): Promise<{ profile: ProfileSnapshot; credentials: Record<string, string> }>
  fetchAccount(account: LiveAccountRef): Promise<{ profile: ProfileSnapshot; posts: PostSnapshot[]; inbox: InboxSnapshot[] }>
  publish(account: LiveAccountRef, input: PublishInput): Promise<{ externalId: string; url: string }>
  reply(account: LiveAccountRef, ref: string, text: string): Promise<{ externalId: string; url: string }>
  /** 로그인 없이 공개 프로필·게시물을 읽는다(경쟁사 분석용) */
  fetchPublic(handle: string): Promise<{ profile: ProfileSnapshot; posts: PostSnapshot[] }>
}

/** 커넥터 오류. auth가 true면 자격 증명 문제라 계정을 '오류' 상태로 바꾼다. */
export class ConnectorError extends Error {
  auth: boolean
  constructor(message: string, auth = false) {
    super(message)
    this.auth = auth
  }
}
