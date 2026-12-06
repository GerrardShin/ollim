// 비밀번호를 잊었을 때 임시 비밀번호를 메일로 받는 흐름 검사.
// 진짜 메일 서버 대신 setMailTransportForTests로 보낸 메일을 모으고, 쿠키를 들고 다니는 작은 '브라우저'로 따라간다.

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openContext } from '../server/context.ts'
import type { Ctx } from '../server/domain.ts'
import { hashPassword } from '../server/auth.ts'
import { setMailTransportForTests } from '../server/mailer.ts'
import type { OutgoingMail } from '../server/mailer.ts'
import { RESET_MINUTES, makeTempPassword } from '../server/password-reset.ts'
import type { AppState, MailStatus } from '../server/types.ts'
import { setup } from './helpers.ts'

const BASE = 'http://test.local'
const OWNER = { name: '주인장', email: 'owner@example.com', password: 'owner-password-1' }
const SMTP = { host: 'smtp.example.com', port: 465, security: 'ssl', user: 'robot@example.com', password: 'smtp-app-pass' }
const SMTP_ENV = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM']

let ctx: Ctx
let app: ReturnType<typeof createApp>
let dir: string
/** 보낸 메일(진짜로 보내지 않고 여기 모은다) */
const outbox: (OutgoingMail & { from: string })[] = []
/** 참이면 다음 메일 하나를 보내지 못한 것처럼 오류를 낸다 */
let failNext = false
let failures = 0

before(async () => {
  for (const name of SMTP_ENV) delete process.env[name]
  dir = mkdtempSync(join(tmpdir(), 'ollim-reset-'))
  process.env.DATA_DIR = dir
  process.env.OLLIM_KEY_STORE ??= 'file'
  ctx = await openContext({ demo: false, baseUrl: BASE })
  app = createApp(ctx, { secureCookie: false })
  setMailTransportForTests((mail) => {
    if (failNext) {
      failNext = false
      failures += 1
      throw new Error('메일 서버가 받지 않음(시험)')
    }
    outbox.push(mail)
  })
  const owner = new Browser()
  assert.equal((await owner.json('POST', '/api/setup', OWNER)).status, 200)
})

after(() => {
  setMailTransportForTests(null)
  ctx.db.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // 윈도에서는 파일 잠금이 늦게 풀릴 수 있다. 임시 폴더라 남아도 괜찮다.
  }
})

/** 쿠키를 기억하는 작은 브라우저 */
class Browser {
  readonly cookies = new Map<string, string>()

  async json<T = any>(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {}
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    if (method !== 'GET') headers['x-requested-with'] = 'ollim'
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await app.fetch(new Request(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }))
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';')
      const at = pair.indexOf('=')
      const name = pair.slice(0, at).trim()
      const value = pair.slice(at + 1)
      if (!value || attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute))) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    return { status: response.status, data: (await response.json()) as T }
  }
}

async function loggedIn(email: string, password: string) {
  const browser = new Browser()
  const result = await browser.json('POST', '/api/login', { email, password })
  assert.equal(result.status, 200, `${email} 로그인`)
  return browser
}

/** 메일은 답을 보낸 뒤 따로 보낸다. 조건이 맞을 때까지 잠깐씩 기다린다. */
async function until(check: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`기다렸지만 일어나지 않음: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function tempFrom(mail: OutgoingMail): string {
  const found = /임시 비밀번호: (\S+)/.exec(mail.text)
  assert.ok(found, '메일에 임시 비밀번호가 있어야 한다')
  return found[1]
}

const resetRow = (email: string) =>
  ctx.db.get<{ code_hash: string; expires_at: number }>(
    'SELECT r.code_hash, r.expires_at FROM password_resets r JOIN users u ON u.id = r.user_id WHERE u.email = ?',
    email,
  )

test('임시 비밀번호는 헷갈리는 글자 없이 4글자씩 4묶음이고 매번 다르다', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 200; i++) {
    const temp = makeTempPassword()
    assert.match(temp, /^[A-HJ-NP-Za-km-z2-9]{4}(-[A-HJ-NP-Za-km-z2-9]{4}){3}$/)
    seen.add(temp)
  }
  assert.equal(seen.size, 200)
})

test('메일 설정이 없으면 비밀번호 초기화가 꺼져 있고 요청도 받지 않는다', async () => {
  const state = (await new Browser().json<AppState>('GET', '/api/state')).data
  assert.deepEqual(state.password_reset, { enabled: false, minutes: RESET_MINUTES })
  assert.equal((await new Browser().json('POST', '/api/password-reset', { email: OWNER.email })).status, 400)
  assert.equal(outbox.length, 0)
})

test('메일 보내기 설정: 로그인해야 보이고, 비밀번호는 암호화해 숨기며, 비워 두면 그대로 둔다', async () => {
  assert.equal((await new Browser().json('GET', '/api/mail')).status, 401)
  assert.equal((await new Browser().json('PUT', '/api/mail', SMTP)).status, 401)
  const owner = await loggedIn(OWNER.email, OWNER.password)

  assert.equal((await owner.json('PUT', '/api/mail', { ...SMTP, host: 'smtp example.com' })).status, 400)
  assert.equal((await owner.json('PUT', '/api/mail', { ...SMTP, user: 'robot', from: 'not-an-email' })).status, 400)
  assert.equal((await owner.json('PUT', '/api/mail', { ...SMTP, password: undefined })).status, 400, '처음에는 비밀번호가 있어야 한다')

  const saved = await owner.json<MailStatus>('PUT', '/api/mail', SMTP)
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.data, {
    enabled: true, source: 'settings', host: 'smtp.example.com', port: 465, security: 'ssl',
    user: 'robot@example.com', from: 'robot@example.com', password_set: true, password_unreadable: false, last_error: null,
  })
  // SMTP 비밀번호는 암호문으로만 남고 응답에도 없다.
  const stored = ctx.db.setting('smtp_password') ?? ''
  assert.ok(stored && !stored.includes(SMTP.password))
  assert.equal(JSON.stringify(saved.data).includes(SMTP.password), false)

  // 비밀번호를 비우고 저장하면 저장해 둔 비밀번호를 그대로 쓴다.
  const kept = await owner.json<MailStatus>('PUT', '/api/mail', { ...SMTP, port: 587, security: 'starttls', password: undefined, from: 'noreply@example.com' })
  assert.equal(kept.status, 200)
  assert.equal(kept.data.password_set, true)
  assert.equal(kept.data.port, 587)
  assert.equal(kept.data.from, 'noreply@example.com')
  assert.equal(ctx.db.setting('smtp_password'), stored)
  assert.equal((await new Browser().json<AppState>('GET', '/api/state')).data.password_reset.enabled, true)

  // 시험 메일은 본문에 다른 주소를 넣어도 로그인한 사람 자신에게만 간다.
  assert.equal((await owner.json('POST', '/api/mail/test', { to: 'someone-else@example.com' })).status, 200)
  const test = outbox.at(-1)!
  assert.equal(test.to, OWNER.email)
  assert.equal(test.from, 'noreply@example.com')
  assert.match(test.subject, /시험 메일/)
})

test('환경 변수(SMTP_*)로 정하면 그것을 쓰고 화면에서는 바꾸거나 지울 수 없다', async () => {
  const owner = await loggedIn(OWNER.email, OWNER.password)
  process.env.SMTP_HOST = 'smtp.env.example'
  process.env.SMTP_USER = 'env@example.com'
  process.env.SMTP_PASSWORD = 'env-only-pass'
  try {
    const status = (await owner.json<MailStatus>('GET', '/api/mail')).data
    assert.equal(status.source, 'env')
    assert.equal(status.host, 'smtp.env.example')
    assert.equal(status.port, 465)
    assert.equal(status.from, 'env@example.com')
    assert.equal((await owner.json('PUT', '/api/mail', SMTP)).status, 409)
    assert.equal((await owner.json('DELETE', '/api/mail')).status, 409)
  } finally {
    delete process.env.SMTP_HOST
    delete process.env.SMTP_USER
    delete process.env.SMTP_PASSWORD
  }
  assert.equal((await owner.json<MailStatus>('GET', '/api/mail')).data.source, 'settings')
})

test('가입하지 않은 이메일도 같은 답을 주지만 메일은 보내지 않는다', async () => {
  const before = outbox.length
  const result = await new Browser().json('POST', '/api/password-reset', { email: 'nobody@example.com' })
  assert.equal(result.status, 200)
  assert.deepEqual(result.data, { ok: true })
  await pause(200)
  assert.equal(outbox.length, before)
})

test('임시 비밀번호로 로그인하면 새 비밀번호부터 정해야 하고, 임시 비밀번호는 한 번만 쓸 수 있다', async () => {
  const before = outbox.length
  // 지금 비밀번호로 들어와 있는 다른 기기
  const otherDevice = await loggedIn(OWNER.email, OWNER.password)

  const result = await new Browser().json('POST', '/api/password-reset', { email: 'Owner@Example.com' })
  assert.deepEqual(result, { status: 200, data: { ok: true } })
  await until(() => outbox.length > before, '임시 비밀번호 메일')
  const mail = outbox.at(-1)!
  assert.equal(mail.to, OWNER.email)
  assert.match(mail.subject, /임시 비밀번호/)
  assert.ok(mail.text.includes(BASE), '메일에 올림 주소가 있어야 한다')
  const temp = tempFrom(mail)
  // DB에는 해시만 둔다.
  const row = resetRow(OWNER.email)!
  assert.ok(row && !row.code_hash.includes(temp))
  assert.ok(row.expires_at > Date.now() + (RESET_MINUTES - 1) * 60_000)

  // 임시 비밀번호를 쓰기 전까지 지금 비밀번호도 그대로 된다(남이 요청해도 주인이 잠기지 않는다).
  await loggedIn(OWNER.email, OWNER.password)

  const browser = new Browser()
  const login = await browser.json('POST', '/api/login', { email: OWNER.email, password: temp })
  assert.deepEqual(login, { status: 200, data: { ok: true, must_change_password: true } })
  assert.equal((await browser.json<AppState>('GET', '/api/state')).data.user?.must_change_password, true)
  // 새 비밀번호를 정하기 전에는 다른 기능을 쓸 수 없다.
  assert.equal((await browser.json('GET', '/api/brands')).status, 403)
  assert.equal((await browser.json('GET', '/api/mail')).status, 403)
  assert.equal((await browser.json('PUT', '/api/mail', SMTP)).status, 403)
  // 임시 비밀번호는 이미 썼으므로 다시 쓸 수 없다.
  assert.equal((await new Browser().json('POST', '/api/login', { email: OWNER.email, password: temp })).status, 401)

  // 지금 비밀번호 없이 새 비밀번호를 정한다.
  assert.equal((await browser.json('POST', '/api/me/password', { current: '', next: 'short' })).status, 400)
  assert.equal((await browser.json('POST', '/api/me/password', { current: '', next: 'owner-password-2' })).status, 200)
  const state = (await browser.json<AppState>('GET', '/api/state')).data
  assert.equal(state.user?.email, OWNER.email)
  assert.equal(state.user?.must_change_password, false)
  assert.equal((await browser.json('GET', '/api/brands')).status, 200)

  // 옛 비밀번호는 더 이상 안 되고, 다른 기기의 로그인도 끝난다.
  assert.equal((await new Browser().json('POST', '/api/login', { email: OWNER.email, password: OWNER.password })).status, 401)
  assert.equal((await otherDevice.json('GET', '/api/brands')).status, 401)
  await loggedIn(OWNER.email, 'owner-password-2')
  OWNER.password = 'owner-password-2'

  const actions = ctx.db.all<{ action: string }>('SELECT action FROM activity ORDER BY id').map((item) => item.action)
  for (const action of ['임시 비밀번호 메일 보냄', '임시 비밀번호로 로그인', '새 비밀번호 정하기']) assert.ok(actions.includes(action), action)
})

test(`임시 비밀번호는 ${RESET_MINUTES}분이 지나면 쓸 수 없다`, async () => {
  const before = outbox.length
  await new Browser().json('POST', '/api/password-reset', { email: OWNER.email })
  await until(() => outbox.length > before, '임시 비밀번호 메일')
  const temp = tempFrom(outbox.at(-1)!)
  ctx.db.run('UPDATE password_resets SET expires_at = ?', Date.now() - 1)
  assert.equal((await new Browser().json('POST', '/api/login', { email: OWNER.email, password: temp })).status, 401)
  assert.equal(resetRow(OWNER.email), undefined, '끝난 임시 비밀번호는 지운다')
})

test('같은 이메일로 한 시간에 세 번까지만 받고, 비밀번호를 직접 바꾸면 남은 임시 비밀번호를 지운다', async () => {
  ctx.db.run("DELETE FROM login_attempts WHERE key LIKE 'reset:%'")
  ctx.db.run('INSERT INTO users (email, name, pw_hash, created_at) VALUES (?, ?, ?, ?)', 'second@example.com', '둘째', await hashPassword('second-password-1'), Date.now())
  const sent = () => outbox.filter((mail) => mail.to === 'second@example.com').length

  for (let i = 0; i < 3; i++) assert.equal((await new Browser().json('POST', '/api/password-reset', { email: 'second@example.com' })).status, 200)
  assert.equal((await new Browser().json('POST', '/api/password-reset', { email: 'second@example.com' })).status, 429)
  // 가입하지 않은 이메일도 똑같이 센다(429 여부로 가입을 알 수 없게).
  for (let i = 0; i < 3; i++) assert.equal((await new Browser().json('POST', '/api/password-reset', { email: 'ghost@example.com' })).status, 200)
  assert.equal((await new Browser().json('POST', '/api/password-reset', { email: 'ghost@example.com' })).status, 429)
  await until(() => sent() === 3, '둘째에게 간 메일 3통')
  const latest = tempFrom(outbox.filter((mail) => mail.to === 'second@example.com').at(-1)!)
  assert.ok(resetRow('second@example.com'))

  const second = await loggedIn('second@example.com', 'second-password-1')
  assert.equal((await second.json('POST', '/api/me/password', { current: 'second-password-1', next: 'second-password-2' })).status, 200)
  assert.equal(resetRow('second@example.com'), undefined)
  assert.equal((await new Browser().json('POST', '/api/login', { email: 'second@example.com', password: latest })).status, 401)
})

test('메일을 보내지 못해도 같은 답을 주고, 보내지 못한 임시 비밀번호는 남기지 않는다', async () => {
  ctx.db.run("DELETE FROM login_attempts WHERE key LIKE 'reset:%'")
  const logged: unknown[] = []
  const realError = console.error
  console.error = (...args: unknown[]) => void logged.push(args)
  try {
    failNext = true
    const result = await new Browser().json('POST', '/api/password-reset', { email: OWNER.email })
    assert.deepEqual(result, { status: 200, data: { ok: true } })
    await until(() => failures === 1 && logged.length === 1, '보내기 실패 처리')
  } finally {
    console.error = realError
  }
  assert.equal(resetRow(OWNER.email), undefined)
  const actions = ctx.db.all<{ action: string }>('SELECT action FROM activity ORDER BY id DESC LIMIT 5').map((item) => item.action)
  assert.ok(actions.includes('임시 비밀번호 메일 실패'))
  // 비밀번호 찾기 화면은 실패를 드러내지 않으므로 설정 화면에서 볼 수 있게 남는다.
  const owner = await loggedIn(OWNER.email, OWNER.password)
  const failed = (await owner.json<MailStatus>('GET', '/api/mail')).data.last_error
  assert.ok(failed && Date.now() - failed.at < 60_000)
  assert.match(failed.message, /메일을 보내지 못했습니다/)
  // 다음에 보내는 데 성공하면 지운다.
  assert.equal((await owner.json('POST', '/api/mail/test')).status, 200)
  assert.equal((await owner.json<MailStatus>('GET', '/api/mail')).data.last_error, null)
})

/** 비어 있는 포트를 하나 얻어 바로 닫는다. 거기로 붙으면 연결이 거절된다. */
async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise((resolve) => server.close(resolve))
  return port
}

const keepOutbox = () => setMailTransportForTests((mail) => void outbox.push(mail))

test('저장할 때 진짜 메일 서버(nodemailer)에 로그인해 보고, 안 되면 저장하지 않는다', async () => {
  const owner = await loggedIn(OWNER.email, OWNER.password)
  const before = ctx.db.setting('smtp_host')
  const port = await closedPort()
  setMailTransportForTests(null)
  try {
    const result = await owner.json<{ error: string }>('PUT', '/api/mail', { ...SMTP, host: '127.0.0.1', port })
    assert.equal(result.status, 400)
    assert.match(result.data.error, /메일 서버에 연결하지 못했습니다/)
    assert.equal(result.data.error.includes(SMTP.password), false)
  } finally {
    keepOutbox()
  }
  assert.equal(ctx.db.setting('smtp_host'), before, '로그인이 안 되면 설정을 바꾸지 않는다')
})

test('진짜 메일 서버(nodemailer)로 보내다 실패하면 이유를 알려 주고 설정 화면에 남긴다', async () => {
  const owner = await loggedIn(OWNER.email, OWNER.password)
  assert.equal((await owner.json('PUT', '/api/mail', { ...SMTP, host: '127.0.0.1', port: await closedPort() })).status, 200)
  setMailTransportForTests(null)
  try {
    const result = await owner.json<{ error: string }>('POST', '/api/mail/test')
    assert.equal(result.status, 400)
    assert.match(result.data.error, /메일 서버에 연결하지 못했습니다/)
    assert.equal(result.data.error.includes(SMTP.password), false)
  } finally {
    keepOutbox()
  }
  assert.match((await owner.json<MailStatus>('GET', '/api/mail')).data.last_error?.message ?? '', /연결하지 못했습니다/)
})

test('Gmail은 앱 비밀번호의 띄어쓰기를 빼고, 계정 비밀번호를 넣으면 앱 비밀번호를 쓰라고 알려 준다', async () => {
  const owner = await loggedIn(OWNER.email, OWNER.password)
  const logins: { host: string; user: string; password: string }[] = []
  setMailTransportForTests(
    (mail) => void outbox.push(mail),
    (login) => {
      logins.push(login)
      // Gmail처럼 앱 비밀번호가 아니면 거절한다.
      if (login.password !== 'abcdefghijklmnop') {
        throw Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted.'), { code: 'EAUTH' })
      }
    },
  )
  const gmail = { host: 'smtp.gmail.com', port: 465, security: 'ssl', user: 'sender@example.com' }
  try {
    const before = ctx.db.setting('smtp_host')
    const rejected = await owner.json<{ error: string }>('PUT', '/api/mail', { ...gmail, password: 'Account-Pass-12!' })
    assert.equal(rejected.status, 400)
    assert.match(rejected.data.error, /Gmail이 로그인을 거절했습니다/)
    assert.match(rejected.data.error, /앱 비밀번호\(영어 소문자 16자리\)/)
    assert.equal(rejected.data.error.includes('Account-Pass-12!'), false)
    assert.equal(ctx.db.setting('smtp_host'), before)

    // 화면에 4글자씩 띄어 보이는 앱 비밀번호를 그대로 붙여 넣어도 된다.
    const saved = await owner.json<MailStatus>('PUT', '/api/mail', { ...gmail, password: 'abcd efgh ijkl mnop' })
    assert.equal(saved.status, 200)
    assert.equal(logins.at(-1)?.password, 'abcdefghijklmnop')
    assert.equal(ctx.secrets.decryptJson<string>(ctx.db.setting('smtp_password')!), 'abcdefghijklmnop')
    assert.equal(saved.data.host, 'smtp.gmail.com')
    assert.equal(saved.data.last_error, null)
  } finally {
    keepOutbox()
  }
})

test('메일 설정을 지우면 비밀번호 초기화도 꺼진다', async () => {
  const owner = await loggedIn(OWNER.email, OWNER.password)
  const removed = await owner.json<MailStatus>('DELETE', '/api/mail')
  assert.equal(removed.status, 200)
  assert.equal(removed.data.enabled, false)
  assert.equal(ctx.db.setting('smtp_password'), undefined)
  assert.equal((await new Browser().json<AppState>('GET', '/api/state')).data.password_reset.enabled, false)
  assert.equal((await owner.json('POST', '/api/mail/test')).status, 400)
})

test('체험 모드에서는 비밀번호 초기화와 메일 보내기를 쓰지 않는다', async () => {
  const demo = await setup()
  try {
    assert.equal((await demo.call<AppState>('GET', '/api/state')).data.password_reset.enabled, false)
    assert.equal((await demo.call('POST', '/api/password-reset', { email: 'demo@example.com' })).status, 400)
    assert.equal((await demo.call('PUT', '/api/mail', SMTP)).status, 400)
    assert.equal((await demo.call('POST', '/api/mail/test')).status, 400)
  } finally {
    demo.close()
  }
})
