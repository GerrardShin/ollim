import { blueskyChannel } from '../bluesky-oauth.ts'
import type { AccountRow, Ctx } from '../domain.ts'
import type { Network } from '../networks.ts'
import { bluesky } from './bluesky.ts'
import { facebook, facebookProvider } from './facebook.ts'
import { instagram, instagramProvider } from './instagram.ts'
import { linkedin, linkedinProvider } from './linkedin.ts'
import { pinterest, pinterestProvider } from './pinterest.ts'
import { threads, threadsProvider } from './threads.ts'
import { tiktok, tiktokProvider } from './tiktok.ts'
import { youtube, youtubeProvider } from './youtube.ts'
import { socialAccessToken } from '../social-oauth.ts'
import { registerSocialProvider, socialProvider } from '../social-registry.ts'
import type { LiveAccountRef, LiveConnector } from './types.ts'

// 소셜 로그인(개발자 앱 + OAuth)으로 연결하는 네트워크
for (const provider of [threadsProvider, instagramProvider, facebookProvider, linkedinProvider, youtubeProvider, tiktokProvider, pinterestProvider]) {
  registerSocialProvider(provider)
}

const CONNECTORS: Partial<Record<Network, LiveConnector>> = { bluesky, threads, instagram, facebook, linkedin, youtube, tiktok, pinterest }

/** 실제 연결을 지원하는 네트워크의 커넥터. 아직 없으면 null(데모로만 쓸 수 있다). */
export function liveConnector(network: Network): LiveConnector | null {
  return CONNECTORS[network] ?? null
}

export function liveRef(ctx: Ctx, account: AccountRow): LiveAccountRef {
  const credentials = ctx.secrets.decryptJson<Record<string, string>>(account.credentials) ?? {}
  const base = { id: account.id, handle: account.handle, externalId: account.external_id, credentials, followers: account.followers }
  // 소셜 로그인 네트워크는 계정마다 저장한 접근 토큰을 쓴다(갱신할 수 있으면 끝나기 전에 갱신한다).
  const provider = socialProvider(account.network)
  if (provider) return { ...base, accessToken: () => socialAccessToken(ctx, provider, account.id) }
  // Bluesky 로그인으로 연결한 계정은 저장해 둔 OAuth 로그인(DID별)으로 요청한다.
  const did = account.auth === 'oauth' ? credentials.did || account.external_id : ''
  return { ...base, ...(did && { oauth: () => blueskyChannel(ctx, did, credentials.client) }) }
}
