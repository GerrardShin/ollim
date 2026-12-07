// Meta Graph API(Instagram·Facebook) 공통 도구: 요청, 오류 풀이, 컨테이너 처리 대기, 시간 읽기.
// (Threads는 먼저 만든 threads.ts가 같은 일을 따로 한다.)

import { ConnectorError } from './types.ts'

const TIMEOUT = 20_000
export const DAY = 86_400_000

export class MetaApiError extends Error {
  status: number
  code: number | null
  subcode: number | null
  constructor(status: number, code: number | null, subcode: number | null, message: string) {
    super(message)
    this.status = status
    this.code = code
    this.subcode = subcode
  }

  /** 토큰이 끝났거나 권한이 없어 다시 연결해야 하는 오류인지(Graph API 오류 코드 190·102·10·200번대, HTTP 401) */
  get auth(): boolean {
    const code = this.code ?? 0
    return this.status === 401 || code === 190 || code === 102 || code === 10 || (code >= 200 && code < 300)
  }
}

export interface GraphOptions {
  method?: 'GET' | 'POST'
  params?: Record<string, string | number | boolean | undefined>
  token?: string
}

/**
 * Graph API를 부른다. GET은 주소 뒤에, POST는 본문(form)에 값을 넣는다. 토큰은 access_token 값으로 보낸다.
 * 오류 응답은 { error: { message, code, error_subcode } }와 { error_type, code, error_message } 두 모양을 모두 읽는다.
 */
export async function graphRequest<T>(label: string, base: string, path: string, options: GraphOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const values = new URLSearchParams()
  for (const [key, value] of Object.entries(options.params ?? {})) {
    if (value !== undefined && value !== '') values.set(key, String(value))
  }
  if (options.token) values.set('access_token', options.token)
  const url = new URL(path, base)
  const init: RequestInit = { method, headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT) }
  if (method === 'GET') for (const [key, value] of values) url.searchParams.set(key, value)
  else init.body = values
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (error) {
    throw new ConnectorError(`${label}에 연결하지 못했습니다(${(error as Error).name === 'TimeoutError' ? '시간 초과' : '네트워크 오류'}).`)
  }
  const data = (await response.json().catch(() => null)) as Record<string, any> | null
  if (data === null || typeof data !== 'object') {
    if (response.ok) throw new ConnectorError(`${label}가 알 수 없는 응답을 보냈습니다(HTTP ${response.status}).`)
    throw new MetaApiError(response.status, null, null, `HTTP ${response.status}`)
  }
  const nested = typeof data.error === 'object' && data.error ? data.error : null
  if (!response.ok || nested) {
    const code = Number(nested?.code ?? data.code)
    const subcode = Number(nested?.error_subcode)
    throw new MetaApiError(
      response.status,
      Number.isFinite(code) ? code : null,
      Number.isFinite(subcode) ? subcode : null,
      String(nested?.error_user_msg || nested?.message || data.error_message || `HTTP ${response.status}`),
    )
  }
  return data as T
}

/** Graph API 오류를 사람이 읽을 문장으로 바꾼다. 다시 연결해야 하는 오류면 auth가 true다. */
export function explainMeta(label: string, error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error
  if (error instanceof MetaApiError) {
    if (error.auth) return new ConnectorError(`${label} 로그인이 끝났거나 권한이 없습니다. 계정 연결 화면에서 다시 연결해 주세요. (${error.message})`, true)
    if ([4, 17, 32, 613, 80001].includes(error.code ?? 0) || error.status === 429 || error.subcode === 2207042) {
      return new ConnectorError(`${label} 요청 한도에 걸렸습니다. 잠시 뒤에 다시 시도합니다.`)
    }
    return new ConnectorError(`${label}가 요청을 받지 않았습니다: ${error.message}`)
  }
  return new ConnectorError(`${label} 처리 중 오류가 났습니다: ${(error as Error)?.message ?? error}`)
}

/** 응답의 id. 없으면 던진다(없는 id로 다음 요청을 보내지 않게). */
export function idOf(label: string, result: { id?: string | number } | null | undefined): string {
  if (result?.id === undefined || result.id === null || result.id === '') throw new ConnectorError(`${label}가 게시 번호를 돌려주지 않았습니다.`)
  return String(result.id)
}

/** '2026-12-07T12:00:00+0000'처럼 콜론 없는 시간대도 읽는다. */
export function parseMetaTime(value: string | undefined): number {
  if (!value) return Date.now()
  const time = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  return Number.isFinite(time) ? time : Date.now()
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 동시에 limit개까지만 돌린다(지표를 게시물마다 부르므로 한꺼번에 몰리지 않게). */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/**
 * 마지막 올리기 요청을 보낸다. 로그인 문제면 올라가지 않은 것이 확실하니 그대로 던지고,
 * 그 밖에는 처리됐는데 답만 못 받았을 수 있어 다시 시도하지 않는 오류로 바꾼다(같은 글이 두 번 올라가지 않게).
 */
export async function finalStep<T>(label: string, explain: (error: unknown) => ConnectorError, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const known = explain(error)
    if (known.auth) throw known
    throw new ConnectorError(
      `${label}에 올리는 마지막 단계에서 답을 받지 못했습니다(${known.message}). 같은 글이 두 번 올라가지 않도록 다시 시도하지 않았습니다. ${label}에서 실제로 올라갔는지 확인한 뒤 필요하면 다시 게시해 주세요.`,
      false,
      false,
    )
  }
}
