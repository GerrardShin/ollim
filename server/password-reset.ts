// 비밀번호를 잊었을 때: 가입한 이메일로 임시 비밀번호를 보낸다.
// - 임시 비밀번호는 30분 동안 한 번만 쓸 수 있고, DB에는 해시만 둔다.
// - 지금 비밀번호는 임시 비밀번호로 로그인하기 전까지 그대로다. 남이 대신 요청해도 주인이 잠기지 않는다.
// - 임시 비밀번호로 로그인하면 새 비밀번호를 정하기 전까지 다른 기능을 쓸 수 없다(세션의 must_change).
// - 가입하지 않은 이메일이어도 같은 답을 같은 속도로 돌려준다. 메일은 답을 보낸 뒤에 따로 보내므로
//   응답 내용이나 걸린 시간으로 어떤 이메일이 가입했는지 알 수 없다.

import { randomInt } from 'node:crypto'
import { hashPassword, verifyPassword } from './auth.ts'
import { AppError, logActivity } from './domain.ts'
import type { Ctx } from './domain.ts'
import { mailStatus, sendMail } from './mailer.ts'
import { HOUR, MINUTE } from './time.ts'

export const RESET_MINUTES = 30
/** 한 시간에 같은 이메일로 받을 수 있는 요청 수 */
const PER_EMAIL = 3
/** 한 시간에 전체로 받을 수 있는 요청 수(메일함을 채우는 장난을 막는다) */
const OVERALL = 20
/** 휴대폰에서 치기 쉽게 헷갈리는 글자(0 O 1 l I)를 뺀다 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
/** 메일에 적을 IP. IP 모양이 아니면 적지 않는다 */
const IP = /^[0-9a-f:.]{2,45}$/i

/** 4글자 묶음 4개(약 92비트) */
export function makeTempPassword(): string {
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')).join('-')
}

export function passwordResetEnabled(ctx: Ctx): boolean {
  return !ctx.demo && mailStatus(ctx).enabled
}

/** 한 시간 창 안의 요청 수를 세고, 넘치면 429. 로그인 실패 기록과 같은 표를 다른 이름으로 쓴다. */
function countRequest(ctx: Ctx, key: string, limit: number) {
  const now = Date.now()
  const row = ctx.db.get<{ count: number; reset_at: number }>('SELECT count, reset_at FROM login_attempts WHERE key = ?', key)
  if (row && row.reset_at > now && row.count >= limit) {
    throw new AppError(429, '요청이 너무 많습니다. 한 시간쯤 뒤에 다시 시도해 주세요.')
  }
  ctx.db.run(
    `INSERT INTO login_attempts (key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at < ? THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ? THEN ? ELSE reset_at END`,
    key, now + HOUR, now, now, now + HOUR,
  )
}

/**
 * 임시 비밀번호 요청을 받는다. 쓸 수 없거나 요청이 너무 많으면 바로 오류를 던진다.
 * 그 밖에는 메일 보내기를 맡긴 작업(Promise)을 돌려준다. 부르는 쪽은 기다리지 않고 바로 답한다.
 * 작업 안의 오류는 작업이 스스로 기록하고 삼킨다.
 */
export function requestPasswordReset(ctx: Ctx, email: string, meta: { ip?: string } = {}): Promise<void> {
  if (ctx.demo) throw new AppError(400, '체험 모드에서는 비밀번호 초기화를 쓸 수 없습니다.')
  if (!mailStatus(ctx).enabled) {
    throw new AppError(400, '메일 보내기가 설정되지 않아 비밀번호 초기화를 쓸 수 없습니다.')
  }
  const clean = email.trim().toLowerCase()
  countRequest(ctx, `reset:${clean}`, PER_EMAIL)
  countRequest(ctx, 'reset:*', OVERALL)
  const ip = meta.ip && IP.test(meta.ip) ? meta.ip : undefined
  // 답을 먼저 보내도록 다음 차례로 미룬다. 가입한 이메일인지에 따라 답이 늦어지지 않는다.
  return new Promise<void>((resolve) => setImmediate(resolve))
    .then(() => deliver(ctx, clean, { ip }))
    .catch((error) => {
      console.error('임시 비밀번호를 보내는 중 오류:', (error as Error).message)
    })
}

async function deliver(ctx: Ctx, email: string, meta: { ip?: string }): Promise<void> {
  const user = ctx.db.get<{ id: number; name: string; email: string }>('SELECT id, name, email FROM users WHERE email = ? AND disabled_at IS NULL', email)
  if (!user) return
  const temp = makeTempPassword()
  const now = Date.now()
  ctx.db.run(
    `INSERT INTO password_resets (user_id, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, created_at = excluded.created_at`,
    user.id, await hashPassword(temp), now + RESET_MINUTES * MINUTE, now,
  )
  const where = meta.ip ? ` · 요청한 곳(IP): ${meta.ip}` : ''
  try {
    await sendMail(ctx, {
      to: user.email,
      subject: '[올림] 임시 비밀번호',
      text: [
        `${user.name}님, 올림 비밀번호 초기화를 요청하셨습니다.`,
        '',
        `임시 비밀번호: ${temp}`,
        '',
        `- ${RESET_MINUTES}분 안에 한 번만 쓸 수 있습니다.`,
        '- 이 비밀번호로 로그인하면 바로 새 비밀번호를 정하게 됩니다.',
        '- 지금 쓰던 비밀번호는 임시 비밀번호로 로그인하기 전까지 그대로입니다.',
        '',
        `로그인: ${ctx.baseUrl}/login`,
        '',
        '요청한 적이 없다면 이 메일은 지워도 됩니다. 비밀번호는 바뀌지 않습니다.',
        `요청 시각: ${new Date(now).toLocaleString('ko-KR')}${where}`,
        '',
      ].join('\n'),
    })
    logActivity(ctx, user.name, '임시 비밀번호 메일 보냄', meta.ip ? `요청한 곳 ${meta.ip}` : '')
  } catch (error) {
    // 보내지 못한 임시 비밀번호는 바로 지운다.
    ctx.db.run('DELETE FROM password_resets WHERE user_id = ?', user.id)
    logActivity(ctx, user.name, '임시 비밀번호 메일 실패', (error as Error).message)
    throw error
  }
}

/** 임시 비밀번호가 맞으면 지우고(한 번만 쓸 수 있게) true. 끝났으면 지우고 false */
export async function consumeTempPassword(ctx: Ctx, userId: number, password: string): Promise<boolean> {
  const row = ctx.db.get<{ code_hash: string; expires_at: number }>('SELECT code_hash, expires_at FROM password_resets WHERE user_id = ?', userId)
  if (!row) return false
  if (row.expires_at <= Date.now()) {
    ctx.db.run('DELETE FROM password_resets WHERE user_id = ?', userId)
    return false
  }
  if (!(await verifyPassword(password, row.code_hash))) return false
  // 같은 임시 비밀번호로 동시에 두 번 들어오지 못하게, 지운 행이 있을 때만 성공으로 본다.
  return ctx.db.run('DELETE FROM password_resets WHERE user_id = ? AND code_hash = ?', userId, row.code_hash).changes === 1
}
