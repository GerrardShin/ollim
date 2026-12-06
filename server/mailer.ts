// 메일 보내기(SMTP). 비밀번호를 잊었을 때 임시 비밀번호를 보내는 데 쓴다.
// 설정은 화면(설정 > 내 계정 > 메일 보내기)에서 넣거나 SMTP_* 환경 변수로 준다. 환경 변수가 있으면 그것이 이긴다.
// SMTP 비밀번호는 다른 비밀값처럼 AES-256-GCM으로 암호화해 저장하고 화면과 API에 다시 보여 주지 않는다.
// 화면에서 저장할 때는 먼저 메일 서버에 로그인해 보고, 안 되면 저장하지 않는다(틀린 설정이 조용히 남지 않게).
// 보내다 실패하면 그때와 이유를 남겨 설정 화면에 보여 준다. 비밀번호 찾기 화면은 일부러 실패를 드러내지 않기 때문이다.

import { createTransport } from 'nodemailer'
import { AppError, logActivity } from './domain.ts'
import type { Ctx } from './domain.ts'
import type { MailInput, MailSecurity, MailStatus } from './types.ts'

export interface OutgoingMail {
  to: string
  subject: string
  text: string
}

/** 메일 서버 로그인에 쓰는 값. 비밀번호가 들어 있으니 밖으로 내보내지 않는다 */
interface MailConfig {
  host: string
  port: number
  security: MailSecurity
  user: string
  password: string
  from: string
}

type TestTransport = (mail: OutgoingMail & { from: string }) => Promise<void> | void
type TestVerify = (login: { host: string; port: number; user: string; password: string }) => Promise<void> | void
let testTransport: TestTransport | null = null
let testVerify: TestVerify | null = null

/**
 * 테스트 전용: 메일을 실제로 보내지 않고 함수로 받는다. null이면 원래대로 보낸다.
 * verify를 주면 저장할 때의 로그인 확인도 그 함수로 대신한다(주지 않으면 통과로 본다).
 */
export function setMailTransportForTests(transport: TestTransport | null, verify: TestVerify | null = null) {
  testTransport = transport
  testVerify = verify
}

const KEYS = { host: 'smtp_host', port: 'smtp_port', security: 'smtp_security', user: 'smtp_user', password: 'smtp_password', from: 'smtp_from' } as const
/** 마지막으로 보내지 못한 때와 이유(JSON). 보내는 데 성공하거나 설정을 다시 저장하면 지운다 */
const LAST_ERROR = 'smtp_last_error'
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/
const GMAIL_HOSTS = new Set(['smtp.gmail.com', 'smtp.googlemail.com'])

const defaultPort = (security: MailSecurity) => (security === 'ssl' ? 465 : 587)

/** Gmail 앱 비밀번호는 4글자씩 띄어 보여 주므로 붙여 넣은 띄어쓰기를 뺀다(앱 비밀번호에는 띄어쓰기가 없다). */
function cleanPassword(host: string, password: string): string {
  return GMAIL_HOSTS.has(host.toLowerCase()) ? password.replace(/\s+/g, '') : password
}

function fromEnv(): MailConfig | null {
  const host = process.env.SMTP_HOST?.trim()
  if (!host) return null
  const security: MailSecurity = process.env.SMTP_SECURITY === 'starttls' ? 'starttls' : 'ssl'
  const user = process.env.SMTP_USER?.trim() ?? ''
  return {
    host,
    port: Number(process.env.SMTP_PORT) || defaultPort(security),
    security,
    user,
    password: cleanPassword(host, process.env.SMTP_PASSWORD ?? ''),
    from: process.env.SMTP_FROM?.trim() || user,
  }
}

function fromSettings(ctx: Ctx): { config: MailConfig | null; unreadable: boolean } {
  const host = ctx.db.setting(KEYS.host)
  if (!host) return { config: null, unreadable: false }
  const security: MailSecurity = ctx.db.setting(KEYS.security) === 'starttls' ? 'starttls' : 'ssl'
  const blob = ctx.db.setting(KEYS.password) ?? ''
  const password = blob ? ctx.secrets.decryptJson<string>(blob) : ''
  const user = ctx.db.setting(KEYS.user) ?? ''
  return {
    config: {
      host,
      port: Number(ctx.db.setting(KEYS.port)) || defaultPort(security),
      security,
      user,
      password: password ?? '',
      from: ctx.db.setting(KEYS.from) || user,
    },
    unreadable: Boolean(blob) && password === null,
  }
}

function active(ctx: Ctx): { config: MailConfig | null; source: MailStatus['source']; unreadable: boolean } {
  const env = fromEnv()
  if (env) return { config: env, source: 'env', unreadable: false }
  const saved = fromSettings(ctx)
  return { config: saved.config, source: saved.config ? 'settings' : null, unreadable: saved.unreadable }
}

function lastError(ctx: Ctx): MailStatus['last_error'] {
  const raw = ctx.db.setting(LAST_ERROR)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { at?: unknown; message?: unknown }
    return typeof parsed.at === 'number' && typeof parsed.message === 'string' ? { at: parsed.at, message: parsed.message } : null
  } catch {
    return null
  }
}

export function mailStatus(ctx: Ctx): MailStatus {
  const { config, source, unreadable } = active(ctx)
  return {
    enabled: Boolean(config && EMAIL.test(config.from)) && !unreadable,
    source,
    host: config?.host ?? null,
    port: config?.port ?? null,
    security: config?.security ?? null,
    user: config?.user || null,
    from: config?.from || null,
    password_set: Boolean(config?.password),
    password_unreadable: unreadable,
    last_error: lastError(ctx),
  }
}

/** 저장하기 전에 메일 서버에 로그인해 본다(메일은 보내지 않는다). 안 되면 이유를 담아 400. */
export async function saveMailConfig(ctx: Ctx, input: MailInput, actor: string): Promise<MailStatus> {
  if (ctx.demo) throw new AppError(400, '체험 모드에서는 메일 보내기를 설정할 수 없습니다.')
  if (fromEnv()) throw new AppError(409, '환경 변수(SMTP_HOST 등)로 정해 둔 설정이라 화면에서 바꿀 수 없습니다.')
  const host = input.host.trim().toLowerCase()
  const user = input.user.trim()
  const from = (input.from ?? '').trim() || user
  if (!HOST.test(host) || host.length > 253) throw new AppError(400, 'SMTP 서버 주소를 확인해 주세요(예: smtp.gmail.com).')
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new AppError(400, '포트는 1~65535 사이 숫자여야 합니다.')
  if (!EMAIL.test(from)) throw new AppError(400, '보내는 사람 주소를 이메일 모양으로 넣어 주세요(비우면 사용자 이름을 씁니다).')
  const typed = cleanPassword(host, input.password ?? '')
  const saved = fromSettings(ctx)
  // 비밀번호를 비우면 저장해 둔 것을 그대로 쓴다. 풀 수 없으면 다시 넣어야 한다.
  if (user && !typed && saved.unreadable) throw new AppError(400, '저장해 둔 SMTP 비밀번호를 풀 수 없습니다. 비밀번호를 다시 넣어 주세요.')
  const password = user ? typed || (saved.config?.password ?? '') : ''
  if (user && !password) throw new AppError(400, 'SMTP 비밀번호(앱 비밀번호)를 넣어 주세요.')
  await verifyLogin({ host, port: input.port, security: input.security, user, password, from })
  ctx.db.tx(() => {
    ctx.db.setSetting(KEYS.host, host)
    ctx.db.setSetting(KEYS.port, String(input.port))
    ctx.db.setSetting(KEYS.security, input.security)
    ctx.db.setSetting(KEYS.user, user)
    ctx.db.setSetting(KEYS.from, from === user ? null : from)
    if (typed) ctx.db.setSetting(KEYS.password, ctx.secrets.encryptJson(typed))
    if (!user) ctx.db.setSetting(KEYS.password, null)
    // 새 설정으로 로그인이 됐으니 지난 실패 기록은 지운다.
    ctx.db.setSetting(LAST_ERROR, null)
  })
  logActivity(ctx, actor, '메일 보내기 설정', `${host}:${input.port}`)
  return mailStatus(ctx)
}

export function removeMailConfig(ctx: Ctx, actor: string): MailStatus {
  if (fromEnv()) throw new AppError(409, '환경 변수(SMTP_HOST 등)로 정해 둔 설정이라 화면에서 지울 수 없습니다.')
  ctx.db.tx(() => {
    for (const key of [...Object.values(KEYS), LAST_ERROR]) ctx.db.setSetting(key, null)
  })
  logActivity(ctx, actor, '메일 보내기 설정 삭제')
  return mailStatus(ctx)
}

/** SMTP 오류를 사람이 읽을 문장으로 바꾼다. 비밀번호는 오류 문장에 들어가지 않는다. */
function explain(error: unknown, host: string): string {
  const code = (error as { code?: string })?.code ?? ''
  const detail = String((error as Error)?.message ?? '').replace(/\s+/g, ' ').slice(0, 200)
  if (code === 'EAUTH') {
    if (GMAIL_HOSTS.has(host.toLowerCase())) {
      return `Gmail이 로그인을 거절했습니다. Google 계정 비밀번호가 아니라, 2단계 인증을 켠 뒤 만든 앱 비밀번호(영어 소문자 16자리)를 넣어야 합니다. 사용자 이름은 그 Gmail 주소 전체입니다. (${detail})`
    }
    if (host.toLowerCase() === 'smtp.naver.com') {
      return `네이버가 로그인을 거절했습니다. 네이버 메일 환경설정에서 SMTP를 켰는지, 2단계 인증을 쓰면 애플리케이션 비밀번호를 넣었는지 확인해 주세요. (${detail})`
    }
    return `메일 서버 로그인에 실패했습니다. 사용자 이름과 앱 비밀번호를 확인해 주세요. (${detail})`
  }
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED'].includes(code)) {
    return `메일 서버에 연결하지 못했습니다. 서버 주소·포트·보안 방식을 확인해 주세요. (${detail})`
  }
  if (code === 'EENVELOPE') return `메일 서버가 받는 사람이나 보내는 사람 주소를 거절했습니다. (${detail})`
  return `메일을 보내지 못했습니다. (${detail})`
}

function transportFor(config: MailConfig) {
  return createTransport({
    host: config.host,
    port: config.port,
    secure: config.security === 'ssl',
    requireTLS: config.security === 'starttls',
    auth: config.user ? { user: config.user, pass: config.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  })
}

// 502를 쓰지 않는다. 앞단 프록시(Cloudflare 등)가 자기 오류 화면으로 바꿔 이유가 사라질 수 있다.
async function verifyLogin(config: MailConfig): Promise<void> {
  const transport = testTransport ? null : transportFor(config)
  try {
    if (transport) await transport.verify()
    else await testVerify?.({ host: config.host, port: config.port, user: config.user, password: config.password })
  } catch (error) {
    throw new AppError(400, explain(error, config.host))
  } finally {
    transport?.close()
  }
}

export async function sendMail(ctx: Ctx, mail: OutgoingMail): Promise<void> {
  if (ctx.demo) throw new AppError(400, '체험 모드에서는 메일을 보내지 않습니다.')
  const { config, unreadable } = active(ctx)
  if (!config || unreadable) throw new AppError(400, '메일 보내기 설정이 없습니다. 설정 > 내 계정 > 메일 보내기에서 넣어 주세요.')
  const transport = testTransport ? null : transportFor(config)
  try {
    if (transport) await transport.sendMail({ from: config.from, to: mail.to, subject: mail.subject, text: mail.text })
    else await testTransport!({ ...mail, from: config.from })
  } catch (error) {
    const message = explain(error, config.host)
    // 비밀번호 찾기 화면은 실패를 드러내지 않으므로, 설정 화면에서 볼 수 있게 남긴다.
    ctx.db.setSetting(LAST_ERROR, JSON.stringify({ at: Date.now(), message }))
    throw new AppError(400, message)
  } finally {
    transport?.close()
  }
  ctx.db.setSetting(LAST_ERROR, null)
}

/** 설정이 맞는지 로그인한 사용자 자신의 이메일로 시험 메일을 보낸다(다른 주소로는 보내지 않는다). */
export async function sendTestMail(ctx: Ctx, to: string, actor: string): Promise<void> {
  await sendMail(ctx, {
    to,
    subject: '[올림] 시험 메일',
    text: `메일 보내기 설정이 잘 됩니다.\n\n비밀번호를 잊었을 때 이 주소(${to})로 임시 비밀번호가 옵니다.\n\n올림: ${ctx.baseUrl}\n`,
  })
  logActivity(ctx, actor, '시험 메일 보냄', to)
}
