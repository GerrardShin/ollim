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
  /** 바깥에서 받아 갈 수 있는 파일 주소(올림 주소 + /media/…). Threads처럼 파일 대신 주소를 넘기는 네트워크가 쓴다. */
  url?: string
}

export interface PublishInput {
  text: string
  media: PublishMedia[]
  link: string
}

/** 게시 결과. notice는 성공했지만 사용자가 알아야 할 안내(예: TikTok에 나만 보기로 올림)다. 플래너가 활동 기록에 남긴다. */
export interface PublishResult {
  externalId: string
  url: string
  notice?: string
}

/** OAuth로 연결한 계정의 요청 통로. 인증(DPoP)·토큰 갱신은 이 안에서 처리하고, 실패하면 ConnectorError를 던진다. */
export interface OAuthChannel {
  did: string
  /** PDS 기준 경로(예: /xrpc/com.atproto.repo.createRecord)로 요청한다. */
  send(path: string, init: RequestInit): Promise<Response>
}

export interface LiveAccountRef {
  id: number
  handle: string
  externalId: string
  credentials: Record<string, string>
  /** 지금 저장된 팔로워 수(새로 못 받았을 때 그대로 두는 데 쓴다) */
  followers?: number
  /** Bluesky 로그인(OAuth)으로 연결한 계정이면 요청 통로를 연다. 앱 비밀번호 계정은 없다. */
  oauth?: () => Promise<OAuthChannel>
  /** Threads처럼 접근 토큰을 쓰는 OAuth 계정이면 쓸 수 있는 토큰을 준다(곧 끝나면 갱신한 뒤). */
  accessToken?: () => Promise<string>
}

/** 공식 API로 실제 계정과 연결하는 커넥터 */
export interface LiveConnector {
  /** 연결할 때 자격 증명을 확인하고 프로필을 받아 온다. 저장할 자격 증명을 돌려준다. */
  connect(handle: string, credentials: Record<string, string>): Promise<{ profile: ProfileSnapshot; credentials: Record<string, string> }>
  fetchAccount(account: LiveAccountRef): Promise<{ profile: ProfileSnapshot; posts: PostSnapshot[]; inbox: InboxSnapshot[] }>
  publish(account: LiveAccountRef, input: PublishInput): Promise<PublishResult>
  reply(account: LiveAccountRef, ref: string, text: string): Promise<{ externalId: string; url: string }>
  /** 로그인 없이 공개 프로필·게시물을 읽는다(경쟁사 분석용). 공개 API가 없는 네트워크(Threads)는 없다. */
  fetchPublic?(handle: string): Promise<{ profile: ProfileSnapshot; posts: PostSnapshot[] }>
}

/**
 * 커넥터 오류. auth가 true면 자격 증명 문제라 계정을 '오류' 상태로 바꾼다.
 * retry가 false면 다시 시도하지 않는다(예: 올리기 요청은 보냈는데 답을 못 받아, 다시 하면 같은 글이 두 번 올라갈 수 있을 때).
 */
export class ConnectorError extends Error {
  auth: boolean
  retry: boolean
  constructor(message: string, auth = false, retry = true) {
    super(message)
    this.auth = auth
    this.retry = retry
  }
}
