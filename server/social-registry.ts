// 소셜 로그인 네트워크 등록부. 아무것도 가져오지 않는 작은 모듈로 둬서, 어느 파일을 먼저 불러와도
// 등록부가 초기화되기 전에 쓰이는 일(모듈 순환)이 없게 한다. 등록은 connectors/index.ts가 한다.

import type { SocialNetwork } from './networks.ts'
import type { SocialProvider } from './social-oauth.ts'

const providers = new Map<SocialNetwork, SocialProvider>()

export function registerSocialProvider(provider: SocialProvider) {
  providers.set(provider.network, provider)
}

export function socialProvider(network: string): SocialProvider | null {
  return providers.get(network as SocialNetwork) ?? null
}

export const socialProviders = () => [...providers.values()]
