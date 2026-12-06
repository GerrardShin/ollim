import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { PROJECT_DIR } from '../server/context.ts'
import { BASE, setup } from './helpers.ts'

let env: Awaited<ReturnType<typeof setup>>
let writeKey = ''
let readKey = ''

before(async () => {
  env = await setup()
  writeKey = (await env.call<{ key: string }>('POST', '/api/keys', { name: '테스트 쓰기', scope: 'write' })).data.key
  readKey = (await env.call<{ key: string }>('POST', '/api/keys', { name: '테스트 읽기', scope: 'read' })).data.key
})

after(() => env.close())

/** 서버를 띄우지 않고 앱의 fetch로 MCP(Streamable HTTP)에 붙는다. */
async function httpClient(key: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: async (input, init) => env.app.fetch(new Request(input, init)),
  })
  const client = new Client({ name: 'ollim-test', version: '1.0.0' })
  await client.connect(transport)
  return client
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = result.content as { type: string; text: string }[]
  return content.map((c) => c.text).join('\n')
}

test('키가 없거나 틀리면 401', async () => {
  const response = await env.app.fetch(new Request(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ollim_wrong' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }))
  assert.equal(response.status, 401)
  assert.match(response.headers.get('www-authenticate') ?? '', /Bearer/)
})

test('쓰기 키는 도구 20개, 읽기 키는 조회 도구 11개만 보인다', async () => {
  const writer = await httpClient(writeKey)
  const reader = await httpClient(readKey)
  const all = (await writer.listTools()).tools
  const readable = (await reader.listTools()).tools
  // 쓰기 도구 9개: 게시물 만들기·고치기·지금 게시·직접 게시 완료 표시·지우기, 답장, 인박스 상태, 경쟁사 추가, 리포트
  assert.equal(all.length, 20)
  assert.equal(readable.length, 11)
  assert.ok(!readable.some((t) => t.name === 'create_post'))
  assert.ok(all.find((t) => t.name === 'delete_post')?.annotations?.destructiveHint)
  assert.equal(writer.getInstructions()?.includes('list_brands'), true)
  await writer.close()
  await reader.close()
})

test('조회 도구: 브랜드 → 성과 요약 → 최적 시간 → 게시물', async () => {
  const client = await httpClient(writeKey)
  const brands = JSON.parse(textOf(await client.callTool({ name: 'list_brands', arguments: {} })))
  assert.equal(brands.length, 2)
  const brandId = brands[0].brand_id
  const accountId = brands[0].accounts[0].account_id

  const overview = JSON.parse(textOf(await client.callTool({ name: 'get_analytics_overview', arguments: { brand_id: brandId, from: '2026-11-01', to: '2026-11-30' } })))
  assert.deepEqual(overview.period, { from: '2026-11-01', to: '2026-11-30' })
  assert.equal(overview.accounts.length, 6)
  assert.equal(typeof overview.totals.change.engagement_rate_pp, 'number')

  const best = JSON.parse(textOf(await client.callTool({ name: 'get_best_times', arguments: { account_id: accountId } })))
  assert.equal(best.top.length, 5)
  assert.match(best.top[0].when, /요일 \d{2}:00$/)

  const posts = JSON.parse(textOf(await client.callTool({ name: 'list_posts', arguments: { brand_id: brandId, sort: 'engagement_rate', limit: 3 } })))
  assert.equal(posts.posts.length, 3)
  assert.match(posts.posts[0].published_at, /\+09:00$/)

  const inbox = JSON.parse(textOf(await client.callTool({ name: 'get_inbox', arguments: { brand_id: brandId } })))
  assert.ok(inbox.items.length > 0)
  await client.close()
})

test('쓰기 도구: 초안 만들기 → 예약으로 고치기 → 목록 → 지우기, 잘못된 입력은 isError', async () => {
  const client = await httpClient(writeKey)
  const brands = JSON.parse(textOf(await client.callTool({ name: 'list_brands', arguments: {} })))
  const brand = brands[0]
  const x = brand.accounts.find((a: { network: string }) => a.network === 'x').account_id

  const created = JSON.parse(textOf(await client.callTool({
    name: 'create_post', arguments: { brand_id: brand.brand_id, account_ids: [x], text: 'MCP로 만든 초안 #신메뉴' },
  })))
  assert.equal(created.post.status, 'draft')

  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const updated = JSON.parse(textOf(await client.callTool({
    name: 'update_post', arguments: { post_id: created.post.post_id, mode: 'schedule', scheduled_at: `${tomorrow}T19:00` },
  })))
  assert.equal(updated.post.status, 'scheduled')
  assert.equal(updated.post.scheduled_at, `${tomorrow}T19:00:00+09:00`)

  const planned = JSON.parse(textOf(await client.callTool({ name: 'list_planned_posts', arguments: { brand_id: brand.brand_id, status: ['scheduled'] } })))
  assert.ok(planned.posts.some((p: { post_id: number }) => p.post_id === created.post.post_id))
  const activity = env.ctx.db.value<string>("SELECT actor FROM activity WHERE action = '게시물 수정' ORDER BY id DESC LIMIT 1")
  assert.equal(activity, 'MCP · 테스트 쓰기')

  const deleted = await client.callTool({ name: 'delete_post', arguments: { post_id: created.post.post_id } })
  assert.ok(!deleted.isError)

  const bad = await client.callTool({ name: 'create_post', arguments: { brand_id: brand.brand_id, account_ids: [x], text: '시각 없는 예약', mode: 'schedule' } })
  assert.equal(bad.isError, true)
  assert.match(textOf(bad), /scheduled_at/)
  await client.close()
})

test('프롬프트 3개', async () => {
  const client = await httpClient(readKey)
  const prompts = (await client.listPrompts()).prompts.map((p) => p.name).sort()
  assert.deepEqual(prompts, ['content_plan', 'inbox_triage', 'weekly_review'])
  const prompt = await client.getPrompt({ name: 'weekly_review', arguments: { brand: '카페 모락' } })
  assert.match((prompt.messages[0].content as { text: string }).text, /카페 모락/)
  await client.close()
})

test('stdio MCP: 데모 데이터로 실행하고, --read-only면 쓰기 도구가 없다', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ollim-stdio-'))
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string'))
  const connect = async (extra: string[]) => {
    const client = new Client({ name: 'ollim-stdio-test', version: '1.0.0' })
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--disable-warning=ExperimentalWarning', join(PROJECT_DIR, 'server', 'mcp-stdio.ts'), '--demo', ...extra],
      env: { ...env, DATA_DIR: dataDir },
      stderr: 'pipe',
    }))
    return client
  }
  const client = await connect([])
  assert.equal((await client.listTools()).tools.length, 20)
  const brands = JSON.parse(textOf(await client.callTool({ name: 'list_brands', arguments: {} })))
  assert.equal(brands[0].name, '카페 모락')
  await client.close()

  const reader = await connect(['--read-only'])
  assert.equal((await reader.listTools()).tools.length, 11)
  await reader.close()
})
