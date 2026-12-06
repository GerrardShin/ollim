import { blueskyChannel } from '../bluesky-oauth.ts'
import type { AccountRow, Ctx } from '../domain.ts'
import type { Network } from '../networks.ts'
import { bluesky } from './bluesky.ts'
import type { LiveAccountRef, LiveConnector } from './types.ts'

/** 실제 연결을 지원하는 네트워크의 커넥터. 아직 없으면 null(데모로만 쓸 수 있다). */
export function liveConnector(network: Network): LiveConnector | null {
  return network === 'bluesky' ? bluesky : null
}

export function liveRef(ctx: Ctx, account: AccountRow): LiveAccountRef {
  const credentials = ctx.secrets.decryptJson<Record<string, string>>(account.credentials) ?? {}
  // Bluesky 로그인으로 연결한 계정은 저장해 둔 OAuth 로그인(DID별)으로 요청한다.
  const did = account.auth === 'oauth' ? credentials.did || account.external_id : ''
  return {
    id: account.id,
    handle: account.handle,
    externalId: account.external_id,
    credentials,
    ...(did && { oauth: () => blueskyChannel(ctx, did, credentials.client) }),
  }
}
