// 비밀 열쇠 보관 방식: Windows DPAPI 잠금, 예전 평문 열쇠 옮기기, 환경 변수·평문 파일 방식
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { KEY_FILE, SEALED_KEY_FILE, Secrets } from '../server/secrets.ts'

const windowsOnly = process.platform === 'win32' ? {} : { skip: 'Windows에서만 DPAPI를 쓴다' }
const savedEnv = { secret: process.env.OLLIM_SECRET, store: process.env.OLLIM_KEY_STORE }
const dirs: string[] = []

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ollim-key-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  delete process.env.OLLIM_SECRET
  delete process.env.OLLIM_KEY_STORE
})

after(() => {
  for (const [name, value] of [['OLLIM_SECRET', savedEnv.secret], ['OLLIM_KEY_STORE', savedEnv.store]] as const) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

test('Windows에서는 새 열쇠를 Windows 계정으로 잠가 두고 평문 열쇠 파일은 만들지 않는다', windowsOnly, () => {
  const dir = tempDir()
  const first = Secrets.load(dir)
  assert.equal(first.store, 'dpapi')
  assert.equal(existsSync(join(dir, KEY_FILE)), false)
  assert.match(readFileSync(join(dir, SEALED_KEY_FILE), 'utf8'), /^dpapi:v1:[A-Za-z0-9+/=]+$/)

  // 다시 켜도 같은 열쇠를 풀어 쓴다.
  const blob = first.encrypt('비밀값')
  const again = Secrets.load(dir)
  assert.equal(again.store, 'dpapi')
  assert.equal(again.decrypt(blob), '비밀값')
})

test('예전 평문 열쇠는 같은 열쇠 그대로 잠그고 평문 파일을 지운다', windowsOnly, () => {
  const dir = tempDir()
  const oldKey = randomBytes(32)
  writeFileSync(join(dir, KEY_FILE), oldKey.toString('hex'))
  const blob = new Secrets(oldKey).encrypt('앱 비밀번호')

  const loaded = Secrets.load(dir)
  assert.equal(loaded.store, 'dpapi')
  assert.equal(loaded.decrypt(blob), '앱 비밀번호', '옮긴 뒤에도 예전에 잠근 값을 풀 수 있어야 한다')
  assert.equal(existsSync(join(dir, KEY_FILE)), false, '평문 열쇠 파일은 지워야 한다')

  // 잠근 파일에는 열쇠가 어떤 모양으로도 그대로 들어 있지 않다.
  const sealed = readFileSync(join(dir, SEALED_KEY_FILE), 'utf8')
  assert.equal(sealed.includes(oldKey.toString('hex')), false)
  assert.equal(sealed.includes(oldKey.toString('base64')), false)
})

test('잠근 열쇠와 다른 평문 열쇠 파일은 지우지 않고 잠근 열쇠를 쓴다', windowsOnly, (t) => {
  const dir = tempDir()
  const sealedKey = Secrets.load(dir)
  const blob = sealedKey.encrypt('지금 값')
  writeFileSync(join(dir, KEY_FILE), randomBytes(32).toString('hex'))
  const warn = t.mock.method(console, 'warn', () => {})

  const loaded = Secrets.load(dir)
  assert.equal(loaded.store, 'dpapi')
  assert.equal(loaded.decrypt(blob), '지금 값')
  assert.equal(existsSync(join(dir, KEY_FILE)), true, '다른 열쇠가 든 파일은 남겨 둔다')
  assert.equal(warn.mock.callCount(), 1)
})

test('웹 서버와 MCP가 동시에 처음 켜져도 둘이 같은 열쇠를 쓴다', windowsOnly, async () => {
  const dir = tempDir()
  const moduleUrl = new URL('../server/secrets.ts', import.meta.url).href
  const script = `import { Secrets } from ${JSON.stringify(moduleUrl)}; process.stdout.write(Secrets.load(process.env.KEY_DIR).encrypt(process.env.WORD))`
  const run = (word: string) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script],
        { env: { ...process.env, KEY_DIR: dir, WORD: word } },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      )
    })
  const [web, mcp] = await Promise.all([run('웹 서버'), run('MCP')])
  const loaded = Secrets.load(dir)
  assert.equal(loaded.decrypt(web), '웹 서버')
  assert.equal(loaded.decrypt(mcp), 'MCP')
})

test('잠근 열쇠를 풀 수 없으면 새 열쇠를 만들지 않고 까닭을 알려 준다', windowsOnly, () => {
  const dir = tempDir()
  const broken = `dpapi:v1:${randomBytes(200).toString('base64')}`
  writeFileSync(join(dir, SEALED_KEY_FILE), broken)

  assert.throws(() => Secrets.load(dir), /같은 Windows 계정에서만 풀립니다/)
  assert.equal(readFileSync(join(dir, SEALED_KEY_FILE), 'utf8'), broken, '풀지 못한 파일을 덮어쓰면 안 된다')
  assert.equal(existsSync(join(dir, KEY_FILE)), false)
})

test('OLLIM_KEY_STORE=file이면 예전처럼 평문 열쇠 파일을 쓴다', () => {
  process.env.OLLIM_KEY_STORE = 'file'
  const dir = tempDir()
  const first = Secrets.load(dir)
  assert.equal(first.store, 'file')
  assert.match(readFileSync(join(dir, KEY_FILE), 'utf8'), /^[0-9a-f]{64}$/)
  assert.equal(existsSync(join(dir, SEALED_KEY_FILE)), false)
  assert.equal(Secrets.load(dir).decrypt(first.encrypt('그대로')), '그대로')
})

test('OLLIM_SECRET이 있으면 열쇠 파일을 만들지 않는다', () => {
  process.env.OLLIM_SECRET = 'only-for-tests'
  const dir = tempDir()
  const secrets = Secrets.load(dir)
  assert.equal(secrets.store, 'env')
  assert.equal(existsSync(join(dir, KEY_FILE)), false)
  assert.equal(existsSync(join(dir, SEALED_KEY_FILE)), false)
  assert.equal(Secrets.load(dir).decrypt(secrets.encrypt('환경 변수')), '환경 변수')
})
