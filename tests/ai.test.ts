// 앱 안의 AI에서 Claude·Grok 고르기와 Grok(xAI Responses API) 연동 검사.
// 진짜 xAI 대신 https://api.x.ai/v1/responses 만 흉내 낸다(fetch 바꿔치기). 키도 가짜 값이다.

import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import type { ActivityRow, AiStatus, Brand, ComposeResult } from '../server/types.ts'
import { setup } from './helpers.ts'

const XAI_URL = 'https://api.x.ai/v1/responses'
const FAKE_XAI_KEY = 'xai-test0000000000000000000000000000'
const ENV_NAMES = ['ANTHROPIC_API_KEY', 'XAI_API_KEY', 'OLLIM_AI_PROVIDER', 'OLLIM_AI_MODEL', 'OLLIM_GROK_MODEL']

let env: Awaited<ReturnType<typeof setup>>
let cafe: Brand
const savedEnv: Record<string, string | undefined> = {}
const realFetch = globalThis.fetch

interface Captured {
  headers: Headers
  body: Record<string, any>
}
let calls: Captured[] = []
/** 다음 xAI 요청들에 돌려줄 응답. 앞에서부터 하나씩 쓰고, 마지막 것은 계속 쓴다. */
let replies: (() => Response)[] = []

const okReply = (payload: unknown, extra: Record<string, unknown> = {}) => () =>
  Response.json({
    id: 'resp_test',
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }] },
    ],
    ...extra,
  })

before(async () => {
  for (const name of ENV_NAMES) {
    savedEnv[name] = process.env[name]
    delete process.env[name]
  }
  env = await setup()
  cafe = (await env.call<Brand[]>('GET', '/api/brands')).data[0]
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url !== XAI_URL) return realFetch(input, init)
    calls.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) })
    const reply = replies.length > 1 ? replies.shift()! : replies[0]
    return reply()
  }) as typeof fetch
})

beforeEach(() => {
  calls = []
  replies = []
})

after(() => {
  globalThis.fetch = realFetch
  for (const name of ENV_NAMES) {
    if (savedEnv[name] === undefined) delete process.env[name]
    else process.env[name] = savedEnv[name]
  }
  env.close()
})

const status = async () => (await env.call<AiStatus>('GET', '/api/ai/status')).data
const xAccount = () => cafe.accounts.find((a) => a.network === 'x')!
const composeX = () => env.call<ComposeResult & { error?: string }>('POST', '/api/ai/compose', { brand_id: cafe.id, brief: '겨울 신메뉴 소개', account_ids: [xAccount().id] })

test('기본은 Claude이고, 키가 없으면 꺼져 있으며 Claude·Grok 두 제공자를 고를 수 있다', async () => {
  const s = await status()
  assert.equal(s.provider, 'claude')
  assert.equal(s.available, false)
  assert.equal(s.model, 'claude-opus-5-5')
  assert.deepEqual(s.providers.map((p) => p.id), ['claude', 'grok'])
  const grok = s.providers.find((p) => p.id === 'grok')!
  assert.deepEqual(grok.models.map((m) => m.id), ['grok-4.7', 'grok-4.3'])
  assert.equal(grok.key_env, 'XAI_API_KEY')
  assert.equal(grok.available, false)
})

test('xAI 키: 형식 검사, 암호화 저장, 키가 Grok에만 있으면 Grok을 쓴다', async () => {
  assert.equal((await env.call('PUT', '/api/ai/key', { provider: 'grok', apiKey: 'xai with space' })).status, 400)
  assert.equal((await env.call('PUT', '/api/ai/key', { provider: 'grok', apiKey: 'short' })).status, 400)
  const saved = await env.call<AiStatus>('PUT', '/api/ai/key', { provider: 'grok', apiKey: FAKE_XAI_KEY })
  assert.equal(saved.status, 200)
  // 고른 적이 없고 Claude 키가 없으므로 키가 있는 Grok을 쓴다.
  assert.equal(saved.data.provider, 'grok')
  assert.equal(saved.data.available, true)
  assert.equal(saved.data.model, 'grok-4.7')
  assert.equal(saved.data.source, 'settings')
  // 키는 그 사용자의 설정에 암호문으로만 남는다(올림 전체 설정에는 없다).
  const me = env.ctx.db.value<number>('SELECT id FROM users ORDER BY id LIMIT 1')!
  assert.equal(env.ctx.db.setting('xai_api_key'), undefined)
  const stored = env.ctx.db.userSetting(me, 'xai_api_key')!
  assert.ok(stored.startsWith('v1:') && !stored.includes(FAKE_XAI_KEY))
  // 상태 응답 어디에도 키가 나가지 않는다.
  assert.ok(!JSON.stringify(saved.data).includes(FAKE_XAI_KEY))
})

test('제공자·모델 고르기: 목록에 없는 모델은 거절하고, Claude로 바꾸면 Claude 키가 필요하다', async () => {
  const picked = await env.call<AiStatus>('PUT', '/api/ai/settings', { provider: 'grok', model: 'grok-4.3' })
  assert.equal(picked.status, 200)
  assert.equal(picked.data.model, 'grok-4.3')
  assert.equal(picked.data.model_label, 'Grok 4.3')
  assert.equal((await env.call('PUT', '/api/ai/settings', { provider: 'grok', model: 'gpt-5' })).status, 400)
  assert.equal((await env.call('PUT', '/api/ai/settings', { provider: 'gemini' })).status, 400)

  const claude = await env.call<AiStatus>('PUT', '/api/ai/settings', { provider: 'claude' })
  assert.equal(claude.data.provider, 'claude')
  assert.equal(claude.data.available, false)
  const blocked = await composeX()
  assert.equal(blocked.status, 400)
  assert.match(blocked.data.error!, /Claude API 키/)
  // Grok으로 되돌리면 전에 고른 모델이 그대로 남아 있다.
  assert.equal((await env.call<AiStatus>('PUT', '/api/ai/settings', { provider: 'grok' })).data.model, 'grok-4.3')
})

test('Grok으로 문구 초안: Responses API 요청 모양(strict JSON 스키마, store:false)과 결과', async () => {
  replies = [okReply({ drafts: [{ account_id: xAccount().id, text: '  겨울 한정 메뉴가 나왔어요 #신메뉴  ' }], note: '' })]
  const result = await composeX()
  assert.equal(result.status, 200, JSON.stringify(result.data))
  assert.deepEqual(result.data.drafts, [{ account_id: xAccount().id, network: 'x', text: '겨울 한정 메뉴가 나왔어요 #신메뉴' }])

  assert.equal(calls.length, 1)
  const { headers, body } = calls[0]
  assert.equal(headers.get('authorization'), `Bearer ${FAKE_XAI_KEY}`)
  assert.equal(body.model, 'grok-4.3')
  assert.equal(body.store, false)
  assert.deepEqual(body.reasoning, { effort: 'low' })
  assert.equal(body.max_output_tokens, 8000)
  assert.deepEqual(body.input.map((m: { role: string }) => m.role), ['system', 'user'])
  assert.match(body.input[1].content, /겨울 신메뉴 소개/)
  const format = body.text.format
  assert.equal(format.type, 'json_schema')
  assert.equal(format.strict, true)
  assert.equal(format.schema.$schema, undefined)
  assert.deepEqual(format.schema.required, ['drafts', 'note'])
  assert.equal(format.schema.additionalProperties, false)

  // 활동 기록에 어떤 모델이 썼는지 남는다.
  const activity = (await env.call<ActivityRow[]>('GET', '/api/activity?limit=5')).data
  assert.ok(activity.some((a) => a.actor === 'AI · Grok 4.3' && a.action === '문구 초안 작성'))
})

test('Grok 응답 문제를 알맞은 한국어 안내로 바꾼다', async () => {
  const cases: [string, () => Response, number, RegExp][] = [
    ['키 오류', () => Response.json({ code: 'unauthorized', error: 'Incorrect API key provided' }, { status: 401 }), 400, /xAI API 키가 올바르지 않습니다/],
    ['모델 없음', () => Response.json({ error: { message: 'model not found' } }, { status: 404 }), 400, /grok-4\.3.*찾을 수 없습니다/],
    ['한도', () => Response.json({ error: 'rate limited' }, { status: 429 }), 429, /한도/],
    ['잘못된 요청', () => Response.json({ error: { message: 'invalid schema' } }, { status: 400 }), 400, /invalid schema/],
    ['길이 초과', okReply('{"drafts":', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }), 502, /끊겼습니다/],
    ['거절', () => Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }), 422, /처리하지 않았습니다/],
    ['JSON 아님', okReply('초안입니다'), 502, /해석하지 못했습니다/],
    ['형식 다름', okReply({ drafts: [] }), 502, /형식과 달랐습니다/],
  ]
  for (const [name, reply, code, message] of cases) {
    replies = [reply]
    const result = await composeX()
    assert.equal(result.status, code, name)
    assert.match(result.data.error!, message, name)
    // 오류 안내에 키가 섞여 나가지 않는다.
    assert.ok(!result.data.error!.includes(FAKE_XAI_KEY), name)
  }
})

test('xAI 서버 오류(5xx)는 잠깐 쉬었다가 다시 보낸다', async () => {
  replies = [() => Response.json({ error: 'overloaded' }, { status: 503 }), okReply({ drafts: [{ account_id: xAccount().id, text: '다시 보내서 성공' }], note: '' })]
  const result = await composeX()
  assert.equal(result.status, 200)
  assert.equal(calls.length, 2)
  assert.equal(result.data.drafts[0].text, '다시 보내서 성공')
})

test('환경 변수로 제공자·모델·키를 정하면 화면에서 바꿀 수 없다고 알린다', async () => {
  process.env.OLLIM_AI_PROVIDER = 'grok'
  process.env.OLLIM_GROK_MODEL = 'grok-4.7'
  process.env.XAI_API_KEY = FAKE_XAI_KEY
  try {
    const s = await status()
    assert.equal(s.provider_locked, true)
    assert.equal(s.source, 'env')
    const grok = s.providers.find((p) => p.id === 'grok')!
    assert.equal(grok.model_locked, true)
    assert.equal(grok.model, 'grok-4.7')
    assert.equal((await env.call('PUT', '/api/ai/settings', { provider: 'claude' })).status, 409)
    assert.equal((await env.call('PUT', '/api/ai/settings', { provider: 'grok', model: 'grok-4.3' })).status, 409)
  } finally {
    delete process.env.OLLIM_AI_PROVIDER
    delete process.env.OLLIM_GROK_MODEL
    delete process.env.XAI_API_KEY
  }
})

test('xAI 키를 지우면 Grok은 꺼지고, 고른 제공자는 그대로다', async () => {
  const removed = await env.call<AiStatus>('DELETE', '/api/ai/key?provider=grok')
  assert.equal(removed.status, 200)
  assert.equal(removed.data.provider, 'grok')
  assert.equal(removed.data.available, false)
  assert.equal(env.ctx.db.setting('xai_api_key'), undefined)
  assert.equal((await env.call('DELETE', '/api/ai/key?provider=gemini')).status, 400)
})
