// 실제 모드 설정 파일(.env) 읽기와 '이 PC에서만 들어올 수 있는지' 판단
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isLocalOnly, loadLocalEnv } from '../server/context.ts'
import { setup } from './helpers.ts'

test('이 PC만: 127.0.0.1에서 듣더라도 PUBLIC_URL이 바깥 주소(터널)면 아니다', () => {
  assert.equal(isLocalOnly('127.0.0.1'), true)
  assert.equal(isLocalOnly('127.0.0.1', 'http://localhost:4400'), true)
  assert.equal(isLocalOnly('localhost', 'http://127.0.0.1:4400'), true)
  assert.equal(isLocalOnly('127.0.0.1', 'https://ollim.example.com'), false)
  assert.equal(isLocalOnly('0.0.0.0'), false)
  assert.equal(isLocalOnly('127.0.0.1', '주소 아님'), false)
})

test('.env: 실제 모드에서만 읽고, 이미 정한 환경 변수가 이긴다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ollim-env-'))
  const file = join(dir, '.env')
  writeFileSync(file, 'OLLIM_TEST_FROM_FILE=file\nOLLIM_TEST_BOTH=file\n')
  process.env.OLLIM_TEST_BOTH = 'shell'
  try {
    assert.equal(loadLocalEnv(true, file), false, '체험 모드는 읽지 않는다')
    assert.equal(process.env.OLLIM_TEST_FROM_FILE, undefined)
    assert.equal(loadLocalEnv(false, file), true)
    assert.equal(process.env.OLLIM_TEST_FROM_FILE, 'file')
    assert.equal(process.env.OLLIM_TEST_BOTH, 'shell', '이미 정한 값은 바꾸지 않는다')
    assert.equal(loadLocalEnv(false, join(dir, 'missing.env')), false)
  } finally {
    delete process.env.OLLIM_TEST_FROM_FILE
    delete process.env.OLLIM_TEST_BOTH
    rmSync(dir, { recursive: true, force: true })
  }
})

test('https 주소로 올렸으면 http로 온 요청은 https로 보내고, 상태를 바꾸는 요청은 받지 않는다', async () => {
  const web = await setup({ baseUrl: 'https://ollim.example.com' })
  try {
    const viaHttp = (method: string, path: string) =>
      web.app.fetch(new Request(`http://ollim.example.com${path}`, { method, headers: { 'x-forwarded-proto': 'http', 'x-requested-with': 'ollim' }, redirect: 'manual' }))
    const page = await viaHttp('GET', '/connections?tab=1')
    assert.equal(page.status, 301)
    assert.equal(page.headers.get('location'), 'https://ollim.example.com/connections?tab=1')
    // Host를 바꿔 보내도 PUBLIC_URL로만 보낸다(다른 사이트로 넘기는 데 쓰이지 않게).
    const spoofed = await web.app.fetch(new Request('http://evil.example/login', { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' }))
    assert.equal(spoofed.headers.get('location'), 'https://ollim.example.com/login')
    assert.equal((await viaHttp('POST', '/api/login')).status, 403, '비밀번호를 http로 받지 않는다')
    const viaHttps = await web.app.fetch(new Request('https://ollim.example.com/api/state', { headers: { 'x-forwarded-proto': 'https' } }))
    assert.equal(viaHttps.status, 200)
  } finally {
    web.close()
  }
  // 이 PC 주소(http)로 쓰는 경우에는 아무것도 바꾸지 않는다.
  const local = await setup()
  try {
    const response = await local.app.fetch(new Request('http://test.local/api/state', { headers: { 'x-forwarded-proto': 'http' } }))
    assert.equal(response.status, 200)
  } finally {
    local.close()
  }
})
