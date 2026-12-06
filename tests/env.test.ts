// 실제 모드 설정 파일(.env) 읽기와 '이 PC에서만 들어올 수 있는지' 판단
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { isLocalOnly, loadLocalEnv } from '../server/context.ts'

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
