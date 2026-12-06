// 메일 보내기(SMTP). 비밀번호를 잊었을 때 임시 비밀번호를 보내는 데 쓴다.
// 설정은 화면(설정 > 내 계정 > 메일 보내기)에서 넣거나 SMTP_* 환경 변수로 준다. 환경 변수가 있으면 그것이 이긴다.
// SMTP 비밀번호는 다른 비밀값처럼 AES-256-GCM으로 암호화해 저장하고 화면과 API에 다시 보여 주지 않는다.

import { createTransport } from 'nodemailer'
import { AppError, logActivity } from './domain.ts'
import type { Ctx } from './domain.ts'
import type { MailInput, MailSecurity, MailStatus } from './types.ts'

export interface OutgoingMail {
  to: string
  subject: string
  text: string
}

type TestTransport = (mail: OutgoingMail & { from: string }) => Promise<void> | void
let testTransport: TestTransport | null = null

/** 테스트 전용: 메일을 실제로 보내지 않고 함수로 받는다. null이면 원래대로 보낸다. */
export function setMailTransportForTests(transport: TestTransport | null) {
  testTransport = transport
}

const KEYS = { host: 'smtp_host', port: 'smtp_port', security: 'smtp_security', user: 'smtp_user', password: 'smtp_password', from: 'smtp_from' } as const
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/

interface MailConfig {
  host: string
  port: number
  security: MailSecurity
  user: string
  password: string
  from: string
}

const defaultPort = (security: MailSecurity) => (security === 'ssl' ? 465 : 587)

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
    password: process.env.SMTP_PASSWORD ?? '',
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
  }
}

export function saveMailConfig(ctx: Ctx, input: MailInput, actor: string): MailStatus {
  if (ctx.demo) throw new AppError(400, '체험 모드에서는 메일 보내기를 설정할 수 없습니다.')
  if (fromEnv()) throw new AppError(409, '환경 변수(SMTP_HOST 등)로 정해 둔 설정이라 화면에서 바꿀 수 없습니다.')
  const host = input.host.trim().toLowerCase()
  const user = input.user.trim()
  const from = (input.from ?? '').trim() || user
  if (!HOST.test(host) || host.length > 253) throw new AppError(400, 'SMTP 서버 주소를 확인해 주세요(예: smtp.gmail.com).')
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new AppError(400, '포트는 1~65535 사이 숫자여야 합니다.')
  if (!EMAIL.test(from)) throw new AppError(400, '보내는 사람 주소를 이메일 모양으로 넣어 주세요(비우면 사용자 이름을 씁니다).')
  const keepPassword = !input.password && Boolean(ctx.db.setting(KEYS.password))
  if (user && !input.password && !keepPassword) throw new AppError(400, 'SMTP 비밀번호(앱 비밀번호)를 넣어 주세요.')
  ctx.db.tx(() => {
    ctx.db.setSetting(KEYS.host, host)
    ctx.db.setSetting(KEYS.port, String(input.port))
    ctx.db.setSetting(KEYS.security, input.security)
    ctx.db.setSetting(KEYS.user, user)
    ctx.db.setSetting(KEYS.from, from === user ? null : from)
    if (input.password) ctx.db.setSetting(KEYS.password, ctx.secrets.encryptJson(input.password))
    if (!user) ctx.db.setSetting(KEYS.password, null)
  })
  logActivity(ctx, actor, '메일 보내기 설정', `${host}:${input.port}`)
  return mailStatus(ctx)
}

export function removeMailConfig(ctx: Ctx, actor: string): MailStatus {
  if (fromEnv()) throw new AppError(409, '환경 변수(SMTP_HOST 등)로 정해 둔 설정이라 화면에서 지울 수 없습니다.')
  ctx.db.tx(() => {
    for (const key of Object.values(KEYS)) ctx.db.setSetting(key, null)
  })
  logActivity(ctx, actor, '메일 보내기 설정 삭제')
  return mailStatus(ctx)
}

/** SMTP 오류를 사람이 읽을 문장으로 바꾼다. 비밀번호는 오류 문장에 들어가지 않는다. */
function explain(error: unknown): string {
  const code = (error as { code?: string })?.code ?? ''
  const detail = String((error as Error)?.message ?? '').replace(/\s+/g, ' ').slice(0, 200)
  if (code === 'EAUTH') return `메일 서버 로그인에 실패했습니다. 사용자 이름과 앱 비밀번호를 확인해 주세요. (${detail})`
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED'].includes(code)) {
    return `메일 서버에 연결하지 못했습니다. 서버 주소·포트·보안 방식을 확인해 주세요. (${detail})`
  }
  if (code === 'EENVELOPE') return `메일 서버가 받는 사람이나 보내는 사람 주소를 거절했습니다. (${detail})`
  return `메일을 보내지 못했습니다. (${detail})`
}

export async function sendMail(ctx: Ctx, mail: OutgoingMail): Promise<void> {
  if (ctx.demo) throw new AppError(400, '체험 모드에서는 메일을 보내지 않습니다.')
  const { config, unreadable } = active(ctx)
  if (!config || unreadable) throw new AppError(400, '메일 보내기 설정이 없습니다. 설정 > 내 계정 > 메일 보내기에서 넣어 주세요.')
  if (testTransport) {
    await testTransport({ ...mail, from: config.from })
    return
  }
  const transport = createTransport({
    host: config.host,
    port: config.port,
    secure: config.security === 'ssl',
    requireTLS: config.security === 'starttls',
    auth: config.user ? { user: config.user, pass: config.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  })
  try {
    await transport.sendMail({ from: config.from, to: mail.to, subject: mail.subject, text: mail.text })
  } catch (error) {
    // 502를 쓰지 않는다. 앞단 프록시(Cloudflare 등)가 자기 오류 화면으로 바꿔 이유가 사라질 수 있다.
    throw new AppError(400, explain(error))
  } finally {
    transport.close()
  }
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
