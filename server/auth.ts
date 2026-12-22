import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { Db } from './db.ts'
import { AppError } from './domain.ts'
import type { ApiKeyRow, Me, UserRole } from './types.ts'
import { DAY, MINUTE } from './time.ts'
import type { Viewer } from './viewer.ts'

export const SESSION_COOKIE = 'ollim_session'
export const SESSION_DAYS = 14

/** 도구를 부른 쪽. MCP·웹 화면·예약 게시가 같은 함수를 쓰고 활동 기록에 이름을 남긴다. */
export interface Caller {
  actor: string
  scope: 'read' | 'write'
  /** 이 사용자의 브랜드만 다룬다(API 키를 만든 사용자, stdio는 이 PC의 관리자) */
  viewer: Viewer
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (error, key) => (error ? reject(error) : resolve(key)))
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  return `${salt.toString('hex')}:${(await derive(password, salt)).toString('hex')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, expected] = stored.split(':').map((part) => Buffer.from(part, 'hex'))
  if (!salt?.length || !expected?.length) return false
  return timingSafeEqual(await derive(password, salt), expected)
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/**
 * DB에는 토큰의 해시만 저장한다. DB 파일이 새어 나가도 로그인 상태를 훔칠 수 없다.
 * mustChange면 임시 비밀번호로 들어온 세션이라, 새 비밀번호를 정하기 전까지 다른 기능을 쓸 수 없다.
 */
export function createSession(db: Db, userId: number, mustChange = false): string {
  const token = randomBytes(32).toString('base64url')
  db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now())
  db.run(
    'INSERT INTO sessions (token_hash, user_id, expires_at, must_change) VALUES (?, ?, ?, ?)',
    sha256(token), userId, Date.now() + SESSION_DAYS * DAY, mustChange ? 1 : 0,
  )
  return token
}

/** 로그인 쿠키의 사용자. 관리자가 이용을 멈춘 계정이면 null(로그인하지 않은 것으로 본다) */
export function sessionUser(db: Db, token: string | undefined): Me | null {
  if (!token) return null
  const row = db.get<Omit<Me, 'has_password' | 'must_change_password' | 'needs_terms'> & { has_password: number; must_change: number; terms_version: string | null }>(
    `SELECT u.id, u.name, u.email, u.role, u.pw_hash != '' AS has_password, u.google_email, u.terms_version, s.must_change
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL`,
    sha256(token), Date.now(),
  )
  if (!row) return null
  const { must_change, terms_version, ...me } = row
  return {
    ...me,
    has_password: row.has_password === 1,
    must_change_password: must_change === 1,
    needs_terms: row.role === 'member' && !terms_version,
  }
}

/** 로그인 시각을 남긴다(관리자의 사용자 목록에 보인다) */
export function touchLogin(db: Db, userId: number) {
  db.run('UPDATE users SET last_login_at = ? WHERE id = ?', Date.now(), userId)
}

/** 이용을 멈춘 계정이면 로그인하지 못하게 한다. */
export function assertActive(db: Db, userId: number) {
  if (db.value<number>('SELECT disabled_at FROM users WHERE id = ?', userId)) {
    throw new AppError(403, '이용이 멈춘 계정입니다. 올림 운영자에게 문의해 주세요.')
  }
}

export function endSession(db: Db, token: string | undefined) {
  if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token))
}

// ───────────── 로그인 시도 제한 ─────────────

const MAX_FAILURES = 10
const WINDOW = 15 * MINUTE

export function checkLoginAllowed(db: Db, key: string) {
  const row = db.get<{ count: number; reset_at: number }>('SELECT count, reset_at FROM login_attempts WHERE key = ?', key)
  if (row && row.reset_at > Date.now() && row.count >= MAX_FAILURES) {
    const minutes = Math.ceil((row.reset_at - Date.now()) / MINUTE)
    throw new AppError(429, `로그인을 너무 많이 실패했습니다. ${minutes}분 뒤에 다시 시도해 주세요.`)
  }
}

export function recordLoginFailure(db: Db, key: string) {
  const now = Date.now()
  db.run(
    `INSERT INTO login_attempts (key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at < ? THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ? THEN ? ELSE reset_at END`,
    key, now + WINDOW, now, now, now + WINDOW,
  )
}

export function clearLoginFailures(db: Db, key: string) {
  db.run('DELETE FROM login_attempts WHERE key = ?', key)
}

// ───────────── API 키(MCP·외부 도구용) ─────────────

// 키는 사용자마다 따로다. 남의 키는 목록에도 없고 폐기할 수도 없다.

/** 한 사용자가 동시에 가질 수 있는 키 수 */
const MAX_KEYS = 20

export function createApiKey(db: Db, userId: number, name: string, scope: 'read' | 'write'): ApiKeyRow & { key: string } {
  const count = db.value<number>('SELECT COUNT(*) FROM api_keys WHERE user_id = ? AND revoked_at IS NULL', userId) ?? 0
  if (count >= MAX_KEYS) throw new AppError(409, `API 키는 ${MAX_KEYS}개까지 만들 수 있습니다. 쓰지 않는 키를 먼저 폐기해 주세요.`)
  const key = `ollim_${randomBytes(24).toString('base64url')}`
  const prefix = key.slice(0, 12)
  const now = Date.now()
  const { lastId } = db.run(
    'INSERT INTO api_keys (name, prefix, key_hash, scope, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?)',
    name, prefix, sha256(key), scope, now, userId,
  )
  return { id: lastId, name, prefix, scope, created_at: now, last_used_at: null, key }
}

export function listApiKeys(db: Db, userId: number): ApiKeyRow[] {
  return db.all<ApiKeyRow>(
    'SELECT id, name, prefix, scope, created_at, last_used_at FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC',
    userId,
  )
}

export function revokeApiKey(db: Db, userId: number, id: number): boolean {
  return db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', Date.now(), id, userId).changes > 0
}

/** Authorization: Bearer <키> 를 확인한다. 맞지 않거나 키 주인이 이용을 멈춘 계정이면 null */
export function callerFromApiKey(db: Db, header: string | undefined): Caller | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '')
  if (!match) return null
  const row = db.get<{ id: number; name: string; scope: 'read' | 'write'; last_used_at: number | null; user_id: number; user_name: string; role: UserRole }>(
    `SELECT k.id, k.name, k.scope, k.last_used_at, u.id AS user_id, u.name AS user_name, u.role
     FROM api_keys k JOIN users u ON u.id = k.user_id
     WHERE k.key_hash = ? AND k.revoked_at IS NULL AND u.disabled_at IS NULL`,
    sha256(match[1]),
  )
  if (!row) return null
  // 매 요청마다 쓰지 않도록 1분에 한 번만 기록한다.
  if (!row.last_used_at || Date.now() - row.last_used_at > MINUTE) {
    db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', Date.now(), row.id)
  }
  return { actor: `MCP · ${row.name}`, scope: row.scope, viewer: { id: row.user_id, name: row.user_name, role: row.role } }
}

/** 이 PC의 관리자(가장 먼저 만든 관리자). stdio MCP는 이 사용자로 동작한다. 없으면 null */
export function ownerViewer(db: Db): Viewer | null {
  const row = db.get<{ id: number; name: string }>("SELECT id, name FROM users WHERE role = 'admin' AND disabled_at IS NULL ORDER BY id LIMIT 1")
  return row ? { id: row.id, name: row.name, role: 'admin' } : null
}
