// 계정을 지울 때 네트워크 토큰 취소(revokeSocialAccount·revokeSocialAccounts).
// - 같은 채널(network·external_id)의 다른 실제 계정이 남아 있으면 취소하지 않는다(Google은 한 번 취소하면 그 앱의 권한을 모두 거둔다).
// - 지울 계정끼리만 같은 채널이면 한 번만 취소한다.
// - 계정 하나 지우기뿐 아니라 브랜드 삭제·탈퇴·관리자의 회원 삭제에서도 지우기 전에 취소한다.
// 진짜 Google 대신 YouTube provider의 revoke를 잠깐 바꿔 끼워 어떤 토큰을 취소하려 했는지만 본다.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { deleteBrand } from '../server/brands.ts'
import { youtubeProvider } from '../server/connectors/youtube.ts'
import type { AccountRow } from '../server/domain.ts'
import { revokeSocialAccount, revokeSocialAccounts } from '../server/social-oauth.ts'
import type { Me } from '../server/types.ts'
import { deleteMe, deleteUserByAdmin } from '../server/users.ts'
import { setup } from './helpers.ts'

const originalRevoke = youtubeProvider.revoke
let revoked: string[] = []

beforeEach(() => {
  revoked = []
  youtubeProvider.revoke = async (token: string) => {
    revoked.push(token)
    if (token.startsWith('boom')) throw new Error('Google 토큰 서버에 닿지 못했습니다.')
  }
})

afterEach(() => {
  youtubeProvider.revoke = originalRevoke
})

type Env = Awaited<ReturnType<typeof setup>>

function brandOf(e: Env, ownerId: number, name: string): number {
  return e.ctx.db.run(
    "INSERT INTO brands (name, color, timezone, description, voice, created_at, owner_id) VALUES (?, '#5b4be0', 'Asia/Seoul', '', '', ?, ?)",
    name, Date.now(), ownerId,
  ).lastId
}

function youtubeAccount(e: Env, brandId: number, handle: string, channel: string, token: string, mode = 'live'): number {
  return e.ctx.db.run(
    `INSERT INTO accounts (brand_id, network, mode, handle, display_name, external_id, credentials, auth, created_at)
     VALUES (?, 'youtube', ?, ?, '채널', ?, ?, 'oauth', ?)`,
    brandId, mode, handle, channel, e.ctx.secrets.encryptJson({ auth: 'oauth', token }), Date.now(),
  ).lastId
}

const row = (e: Env, id: number) => e.ctx.db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id)!
const exists = (e: Env, id: number) => !!e.ctx.db.get('SELECT 1 FROM accounts WHERE id = ?', id)
const adminOf = (e: Env) => e.ctx.db.get<{ id: number; name: string }>("SELECT id, name FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")!

function member(e: Env, email: string): number {
  return e.ctx.db.run(
    "INSERT INTO users (email, name, pw_hash, created_at, role) VALUES (?, '회원', 'x', ?, 'member')", email, Date.now(),
  ).lastId
}

test('같은 채널의 다른 실제 계정이 남아 있으면 취소하지 않고, 마지막 계정이면 취소한다', async () => {
  const e = await setup()
  try {
    const admin = adminOf(e)
    const a = youtubeAccount(e, brandOf(e, admin.id, '가'), 'yt-a', 'UC-same', 'tok-a')
    const b = youtubeAccount(e, brandOf(e, admin.id, '나'), 'yt-b', 'UC-same', 'tok-b')
    await revokeSocialAccount(e.ctx, row(e, a))
    assert.deepEqual(revoked, [])
    e.ctx.db.run('DELETE FROM accounts WHERE id = ?', a)
    await revokeSocialAccount(e.ctx, row(e, b))
    assert.deepEqual(revoked, ['tok-b'])
  } finally {
    e.close()
  }
})

test('지울 계정끼리만 같은 채널이면 한 번만 취소하고, 데모 계정·같은 번호의 데모 계정은 셈하지 않는다', async () => {
  const e = await setup()
  try {
    const admin = adminOf(e)
    const brand = brandOf(e, admin.id, '다')
    const a = youtubeAccount(e, brand, 'yt-1', 'UC-pair', 'tok-1')
    const b = youtubeAccount(e, brandOf(e, admin.id, '라'), 'yt-2', 'UC-pair', 'tok-2')
    // 같은 번호라도 데모 계정은 실제 토큰이 아니라 남아 있어도 막지 않는다.
    youtubeAccount(e, brandOf(e, admin.id, '마'), 'yt-demo', 'UC-pair', '', 'demo')
    const lone = youtubeAccount(e, brand, 'yt-3', 'UC-lone', 'tok-3')
    await revokeSocialAccounts(e.ctx, [row(e, a), row(e, b), row(e, lone)])
    assert.deepEqual(revoked.sort(), ['tok-2', 'tok-3'])
  } finally {
    e.close()
  }
})

test('계정 연결 해제(DELETE /api/accounts/:id)도 같은 채널의 다른 계정이 남아 있으면 취소하지 않는다', async () => {
  const e = await setup()
  try {
    const admin = adminOf(e)
    const a = youtubeAccount(e, brandOf(e, admin.id, '바'), 'yt-x', 'UC-route', 'tok-x')
    const b = youtubeAccount(e, brandOf(e, admin.id, '사'), 'yt-y', 'UC-route', 'tok-y')
    assert.equal((await e.call('DELETE', `/api/accounts/${a}`)).status, 200)
    assert.deepEqual(revoked, [])
    assert.equal(exists(e, a), false)
    assert.equal((await e.call('DELETE', `/api/accounts/${b}`)).status, 200)
    assert.deepEqual(revoked, ['tok-y'])
  } finally {
    e.close()
  }
})

test('브랜드 삭제: 지우기 전에 그 브랜드 계정의 토큰을 취소한다(다른 브랜드에 같은 채널이 남으면 건너뜀, 실패는 삼킴)', async () => {
  const e = await setup()
  try {
    const admin = adminOf(e)
    const doomed = brandOf(e, admin.id, '지울 브랜드')
    const kept = brandOf(e, admin.id, '남길 브랜드')
    const only = youtubeAccount(e, doomed, 'yt-only', 'UC-only', 'boom-only')
    const shared = youtubeAccount(e, doomed, 'yt-shared', 'UC-shared', 'tok-shared')
    const other = youtubeAccount(e, kept, 'yt-shared', 'UC-shared', 'tok-kept')
    await deleteBrand(e.ctx, doomed, '테스트')
    // 취소가 실패(boom)해도 브랜드는 지운다.
    assert.deepEqual(revoked, ['boom-only'])
    assert.equal(exists(e, only), false)
    assert.equal(exists(e, shared), false)
    assert.equal(exists(e, other), true)
    assert.equal(e.ctx.db.get('SELECT 1 FROM brands WHERE id = ?', doomed), undefined)
  } finally {
    e.close()
  }
})

test('브랜드 삭제: 하나뿐인 브랜드라 지우지 못하면 토큰도 취소하지 않는다', async () => {
  const e = await setup()
  try {
    const owner = member(e, 'single@example.com')
    const brand = brandOf(e, owner, '하나뿐')
    youtubeAccount(e, brand, 'yt-single', 'UC-single', 'tok-single')
    await assert.rejects(deleteBrand(e.ctx, brand, '테스트'), /하나뿐/)
    assert.deepEqual(revoked, [])
  } finally {
    e.close()
  }
})

test('관리자의 회원 삭제: 회원의 모든 브랜드 계정을 취소하되, 회원 브랜드끼리 같은 채널은 한 번만, 남는 사람의 같은 채널은 건너뛴다', async () => {
  const e = await setup()
  try {
    const admin = adminOf(e)
    const userId = member(e, 'gone@example.com')
    const first = brandOf(e, userId, '회원 브랜드 1')
    const second = brandOf(e, userId, '회원 브랜드 2')
    youtubeAccount(e, first, 'yt-m1', 'UC-member', 'tok-m1')
    youtubeAccount(e, second, 'yt-m2', 'UC-member', 'tok-m2')
    youtubeAccount(e, second, 'yt-m3', 'UC-both', 'tok-m3')
    const adminSide = youtubeAccount(e, brandOf(e, admin.id, '관리자 브랜드'), 'yt-a', 'UC-both', 'tok-admin')
    await deleteUserByAdmin(e.ctx, { id: admin.id, name: admin.name, role: 'admin' }, userId)
    assert.equal(revoked.length, 1)
    assert.ok(['tok-m1', 'tok-m2'].includes(revoked[0]))
    assert.equal(e.ctx.db.value<number>("SELECT COUNT(*) FROM accounts WHERE external_id = 'UC-member'"), 0)
    assert.equal(exists(e, adminSide), true)
    assert.equal(e.ctx.db.get('SELECT 1 FROM users WHERE id = ?', userId), undefined)
  } finally {
    e.close()
  }
})

test('탈퇴(deleteMe): 지우기 전에 내 계정들의 토큰을 취소한다', async () => {
  const e = await setup()
  try {
    const userId = member(e, 'leave@example.com')
    youtubeAccount(e, brandOf(e, userId, '내 브랜드'), 'yt-me', 'UC-me', 'tok-me')
    await deleteMe(e.ctx, { id: userId, email: 'leave@example.com', role: 'member' } as Me, 'leave@example.com')
    assert.deepEqual(revoked, ['tok-me'])
    assert.equal(e.ctx.db.value<number>("SELECT COUNT(*) FROM accounts WHERE external_id = 'UC-me'"), 0)
  } finally {
    e.close()
  }
})
