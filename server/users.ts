// 여러 사용자가 각자 쓰는 올림.
// - 가입: 관리자가 '가입 받기'를 켜면, 처음 보는 Google 계정이 개인정보처리방침과 만 14세 이상에 동의하고 가입한다.
//   Google 로그인을 마치면 바로 사용자를 만들지 않고 가입 대기(pending_signups, 30분)로 두었다가 동의를 받은 뒤 만든다.
// - 한도: 일반 사용자는 관리자가 정한 수의 브랜드와 용량의 사진·영상까지만 만든다.
// - 관리: 관리자는 사용자 목록(이름·이메일·가입일·브랜드 수·용량)만 본다. 브랜드 안의 내용은 보지 않는다.
//   일반 사용자의 이용을 멈추거나(로그인·API 키·예약 게시가 막힘) 지울 수 있다.
// - 탈퇴: 사용자는 스스로 계정을 지울 수 있다. 브랜드와 그 아래 모든 데이터, 올린 파일, API 키, 활동 기록을 함께 지운다.

import { createHash, randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pruneBlueskySessions } from './bluesky-oauth.ts'
import { AppError, logActivity } from './domain.ts'
import type { AccountRow, Ctx } from './domain.ts'
import { PRIVACY_VERSION } from './privacy.ts'
import { TERMS_VERSION } from './terms.ts'
import { revokeSocialAccounts } from './social-oauth.ts'
import { MINUTE } from './time.ts'
import type { AdminUser, Me, SignupInput, SignupSettings, SignupSettingsInput } from './types.ts'
import type { Viewer } from './viewer.ts'

const KEYS = {
  open: 'signup_open',
  operatorName: 'operator_name',
  operatorEmail: 'operator_email',
  brandLimit: 'member_brand_limit',
  storageMb: 'member_storage_mb',
} as const

const DEFAULT_BRAND_LIMIT = 3
const DEFAULT_STORAGE_MB = 500
const PENDING_MINUTES = 30
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

// ───────────── 가입 설정 ─────────────

/** 일반 사용자 한 명의 한도 */
export function memberLimits(ctx: Ctx): { brand_limit: number; storage_mb: number } {
  const brand = Number(ctx.db.setting(KEYS.brandLimit))
  const storage = Number(ctx.db.setting(KEYS.storageMb))
  return {
    brand_limit: Number.isInteger(brand) && brand > 0 ? brand : DEFAULT_BRAND_LIMIT,
    storage_mb: Number.isInteger(storage) && storage > 0 ? storage : DEFAULT_STORAGE_MB,
  }
}

/** 개인정보처리방침에 적을 운영자 정보 */
export function operatorInfo(ctx: Ctx): { name: string; email: string } {
  return { name: ctx.db.setting(KEYS.operatorName) ?? '', email: ctx.db.setting(KEYS.operatorEmail) ?? '' }
}

export function signupSettings(ctx: Ctx, googleEnabled: boolean): SignupSettings {
  const operator = operatorInfo(ctx)
  const open = ctx.db.setting(KEYS.open) === '1'
  const missing: string[] = []
  if (ctx.demo) missing.push('체험 모드에서는 가입을 받지 않습니다.')
  if (!googleEnabled) missing.push('Google 로그인을 먼저 설정해 주세요(설정 > 내 계정 > Google 로그인).')
  if (!operator.name || !EMAIL.test(operator.email)) missing.push('개인정보처리방침에 적을 운영자 이름과 문의 이메일을 넣어 주세요.')
  return {
    open,
    operator_name: operator.name,
    operator_email: operator.email,
    ...memberLimits(ctx),
    active: open && missing.length === 0,
    missing,
    google_enabled: googleEnabled,
    privacy_version: PRIVACY_VERSION,
    privacy_url: `${ctx.baseUrl}/privacy`,
  }
}

/** 지금 처음 보는 Google 계정의 가입을 받는지 */
export function signupActive(ctx: Ctx, googleEnabled: boolean): boolean {
  return signupSettings(ctx, googleEnabled).active
}

export function saveSignupSettings(ctx: Ctx, input: SignupSettingsInput, actor: string, googleEnabled: boolean): SignupSettings {
  const name = input.operator_name.trim()
  const email = input.operator_email.trim()
  if (name.length > 60) throw new AppError(400, '운영자 이름은 60자까지 쓸 수 있습니다.')
  if (email && (!EMAIL.test(email) || email.length > 120)) throw new AppError(400, '문의 이메일을 이메일 모양으로 넣어 주세요.')
  if (!Number.isInteger(input.brand_limit) || input.brand_limit < 1 || input.brand_limit > 50) throw new AppError(400, '브랜드 수는 1~50 사이로 정해 주세요.')
  if (!Number.isInteger(input.storage_mb) || input.storage_mb < 10 || input.storage_mb > 100_000) throw new AppError(400, '용량은 10~100,000MB 사이로 정해 주세요.')
  if (input.open && (!name || !email)) throw new AppError(400, '가입을 받으려면 운영자 이름과 문의 이메일이 있어야 합니다(개인정보처리방침에 적힙니다).')
  ctx.db.tx(() => {
    ctx.db.setSetting(KEYS.open, input.open ? '1' : null)
    ctx.db.setSetting(KEYS.operatorName, name || null)
    ctx.db.setSetting(KEYS.operatorEmail, email || null)
    ctx.db.setSetting(KEYS.brandLimit, String(input.brand_limit))
    ctx.db.setSetting(KEYS.storageMb, String(input.storage_mb))
  })
  logActivity(ctx, actor, '가입 설정', input.open ? '가입 받기 켬' : '가입 받기 끔')
  return signupSettings(ctx, googleEnabled)
}

// ───────────── Google로 처음 온 사람의 가입 ─────────────

export interface PendingSignup {
  google_sub: string
  email: string
  name: string
}

/** Google 로그인을 마친 처음 보는 계정을 가입 대기로 둔다. 돌려준 토큰은 쿠키로만 브라우저에 준다. */
export function createPendingSignup(ctx: Ctx, google: { sub: string; email: string; name: string }): string {
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM pending_signups WHERE expires_at < ? OR google_sub = ?', now, google.sub)
    ctx.db.run(
      'INSERT INTO pending_signups (token_hash, google_sub, email, name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      sha256(token), google.sub, google.email.toLowerCase(), google.name.slice(0, 40), now, now + PENDING_MINUTES * MINUTE,
    )
  })
  return token
}

export function pendingSignup(ctx: Ctx, token: string | undefined): PendingSignup | null {
  if (!token) return null
  return ctx.db.get<PendingSignup>(
    'SELECT google_sub, email, name FROM pending_signups WHERE token_hash = ? AND expires_at > ?',
    sha256(token), Date.now(),
  ) ?? null
}

export function cancelPendingSignup(ctx: Ctx, token: string | undefined) {
  if (token) ctx.db.run('DELETE FROM pending_signups WHERE token_hash = ?', sha256(token))
}

/** 동의를 받고 가입을 마친다. 만든 사용자 ID를 돌려준다. */
export function completeSignup(ctx: Ctx, token: string | undefined, input: SignupInput, googleEnabled: boolean): number {
  const pending = pendingSignup(ctx, token)
  if (!pending) throw new AppError(410, '가입 시간이 지났습니다. 처음부터 다시 Google로 시작해 주세요.')
  if (!signupActive(ctx, googleEnabled)) throw new AppError(403, '지금은 새로 가입을 받지 않습니다.')
  if (input.agree_terms !== true) throw new AppError(400, '이용약관에 동의해야 가입할 수 있습니다.')
  if (input.agree_privacy !== true) throw new AppError(400, '개인정보 수집·이용에 동의해야 가입할 수 있습니다.')
  if (input.agree_age !== true) throw new AppError(400, '만 14세 이상만 가입할 수 있습니다.')
  const name = input.name.trim()
  if (!name || name.length > 40) throw new AppError(400, '이름은 1~40자로 써 주세요.')
  const now = Date.now()
  const userId = ctx.db.tx(() => {
    if (ctx.db.get('SELECT 1 FROM users WHERE email = ? OR google_sub = ?', pending.email, pending.google_sub)) {
      throw new AppError(409, '이미 가입한 계정입니다. 로그인 화면에서 Google로 로그인해 주세요.')
    }
    const id = ctx.db.run(
      `INSERT INTO users (email, name, pw_hash, created_at, google_sub, google_email, role, privacy_version, privacy_agreed_at, terms_version, terms_agreed_at, last_login_at)
       VALUES (?, ?, '', ?, ?, ?, 'member', ?, ?, ?, ?, ?)`,
      pending.email, name, now, pending.google_sub, pending.email, PRIVACY_VERSION, now, TERMS_VERSION, now, now,
    ).lastId
    ctx.db.run('DELETE FROM pending_signups WHERE google_sub = ?', pending.google_sub)
    return id
  })
  logActivity(ctx, name, '가입', `이용약관 ${TERMS_VERSION}·개인정보처리방침 ${PRIVACY_VERSION} 동의`, null, userId)
  return userId
}

/** 이용약관이 생기기 전에 가입한 사용자가 약관에 동의한 것을 남긴다. */
export function acceptTerms(ctx: Ctx, user: { id: number; name: string }) {
  ctx.db.run('UPDATE users SET terms_version = ?, terms_agreed_at = ? WHERE id = ?', TERMS_VERSION, Date.now(), user.id)
  logActivity(ctx, user.name, '이용약관 동의', TERMS_VERSION, null, user.id)
}

// ───────────── 사진·영상 용량 ─────────────

/** 사용자가 올린 파일 용량(바이트) */
export function storageUsed(ctx: Ctx, userId: number): number {
  return ctx.db.value<number>('SELECT COALESCE(SUM(size), 0) FROM media WHERE user_id = ?', userId) ?? 0
}

/**
 * 일반 사용자가 새 파일을 올려도 되는지 본다. 한도를 넘으면 먼저 어디에도 쓰지 않는 하루 지난 파일을 지우고
 * (글을 지워도 파일은 남으므로) 다시 본다. 그래도 넘으면 413.
 */
export async function assertStorageQuota(ctx: Ctx, viewer: Viewer | undefined, incoming: number) {
  if (!viewer || viewer.role === 'admin') return
  const limit = memberLimits(ctx).storage_mb * 1024 * 1024
  if (storageUsed(ctx, viewer.id) + incoming <= limit) return
  await pruneUnusedMedia(ctx, viewer.id)
  if (storageUsed(ctx, viewer.id) + incoming > limit) {
    throw new AppError(413, `사진·영상은 한 사람이 ${memberLimits(ctx).storage_mb.toLocaleString('ko-KR')}MB까지 올릴 수 있습니다. 쓰지 않는 글을 지운 뒤 다시 올려 주세요.`)
  }
}

/** 이 사용자의 글·스마트 링크 어디에도 쓰지 않는, 올린 지 하루 지난 파일을 지운다. */
export async function pruneUnusedMedia(ctx: Ctx, userId: number): Promise<number> {
  const cutoff = Date.now() - 24 * 60 * MINUTE
  const unused = ctx.db.all<{ id: number; file: string }>(
    `SELECT m.id, m.file FROM media m WHERE m.user_id = ? AND m.created_at < ?
       AND NOT EXISTS (SELECT 1 FROM posts p JOIN brands b ON b.id = p.brand_id WHERE b.owner_id = m.user_id AND instr(p.media, m.file) > 0)
       AND NOT EXISTS (SELECT 1 FROM link_pages l JOIN brands b ON b.id = l.brand_id WHERE b.owner_id = m.user_id AND instr(l.avatar_url, m.file) > 0)`,
    userId, cutoff,
  )
  for (const item of unused) {
    ctx.db.run('DELETE FROM media WHERE id = ?', item.id)
    await rm(join(ctx.mediaDir, item.file), { force: true })
  }
  return unused.length
}

// ───────────── 관리자의 사용자 관리 ─────────────

export function listUsers(ctx: Ctx): AdminUser[] {
  return ctx.db.all<Omit<AdminUser, 'google'> & { google: number }>(
    `SELECT u.id, u.name, u.email, u.role, u.created_at, u.last_login_at, u.disabled_at, u.privacy_agreed_at,
            u.google_sub IS NOT NULL AS google,
            (SELECT COUNT(*) FROM brands b WHERE b.owner_id = u.id) AS brands,
            (SELECT COALESCE(SUM(size), 0) FROM media m WHERE m.user_id = u.id) AS storage_bytes
     FROM users u ORDER BY u.id`,
  ).map((row) => ({ ...row, google: row.google === 1 }))
}

function memberTarget(ctx: Ctx, admin: Viewer, userId: number): { id: number; name: string; email: string } {
  const user = ctx.db.get<{ id: number; name: string; email: string; role: string }>('SELECT id, name, email, role FROM users WHERE id = ?', userId)
  if (!user) throw new AppError(404, `사용자(${userId})를 찾을 수 없습니다.`)
  if (user.id === admin.id) throw new AppError(400, '내 계정은 여기서 바꿀 수 없습니다.')
  if (user.role === 'admin') throw new AppError(403, '관리자 계정은 멈추거나 지울 수 없습니다.')
  return user
}

/** 일반 사용자의 이용을 멈추거나 다시 켠다. 멈추면 그 사람의 로그인을 모두 끊는다. */
export function setUserDisabled(ctx: Ctx, admin: Viewer, userId: number, disabled: boolean) {
  const user = memberTarget(ctx, admin, userId)
  ctx.db.tx(() => {
    ctx.db.run('UPDATE users SET disabled_at = ? WHERE id = ?', disabled ? Date.now() : null, user.id)
    if (disabled) ctx.db.run('DELETE FROM sessions WHERE user_id = ?', user.id)
  })
  logActivity(ctx, admin.name, disabled ? '사용자 이용 멈춤' : '사용자 이용 다시 켬', user.email, null, admin.id)
}

export async function deleteUserByAdmin(ctx: Ctx, admin: Viewer, userId: number) {
  const user = memberTarget(ctx, admin, userId)
  await deleteUserData(ctx, user.id)
  logActivity(ctx, admin.name, '사용자 삭제', user.email, null, admin.id)
}

/** 탈퇴. confirm에 내 이메일을 그대로 적어야 한다. 하나뿐인 관리자는 탈퇴할 수 없다. */
export async function deleteMe(ctx: Ctx, me: Me, confirm: string) {
  if (confirm.trim().toLowerCase() !== me.email.toLowerCase()) throw new AppError(400, '확인란에 내 이메일을 그대로 적어 주세요.')
  if (me.role === 'admin') {
    const others = ctx.db.value<number>("SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled_at IS NULL AND id != ?", me.id) ?? 0
    if (others === 0) throw new AppError(409, '올림을 운영하는 하나뿐인 관리자 계정은 지울 수 없습니다.')
  }
  await deleteUserData(ctx, me.id)
}

/**
 * 사용자와 그 사람의 모든 데이터를 지운다: 브랜드(계정·게시물·지표·인박스·경쟁사·스마트 링크·리포트가 함께 지워진다),
 * 올린 파일, API 키, 로그인, 사용자별 설정(AI 키 포함), 활동 기록, 로그인 시도 기록. 쓰지 않게 된 Bluesky 로그인은 폐기한다.
 */
async function deleteUserData(ctx: Ctx, userId: number) {
  const user = ctx.db.get<{ email: string }>('SELECT email FROM users WHERE id = ?', userId)
  if (!user) return
  const files = ctx.db.all<{ file: string }>('SELECT file FROM media WHERE user_id = ?', userId).map((row) => row.file)
  // 함께 지워질 계정의 토큰을 네트워크에서도 취소한다(지원하는 네트워크만, 실패는 무시).
  await revokeSocialAccounts(ctx, ctx.db.all<AccountRow>('SELECT a.* FROM accounts a JOIN brands b ON b.id = a.brand_id WHERE b.owner_id = ?', userId))
  ctx.db.tx(() => {
    ctx.db.run('DELETE FROM activity WHERE user_id = ? OR brand_id IN (SELECT id FROM brands WHERE owner_id = ?)', userId, userId)
    ctx.db.run('DELETE FROM media WHERE user_id = ?', userId)
    ctx.db.run('DELETE FROM brands WHERE owner_id = ?', userId)
    ctx.db.run('DELETE FROM login_attempts WHERE key IN (?, ?)', `login:${user.email.toLowerCase()}`, `reset:${user.email.toLowerCase()}`)
    ctx.db.run('DELETE FROM users WHERE id = ?', userId)
  })
  await pruneBlueskySessions(ctx).catch(() => 0)
  for (const file of files) await rm(join(ctx.mediaDir, file), { force: true })
}
