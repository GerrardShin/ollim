// 플래너 게시(publishTarget): 오래 걸리는 게시의 심장 박동, 내가 잡은 대상에만 결과 쓰기, 게시 안내(notice)를 확인한다.
// 실제 네트워크 대신 TikTok 커넥터의 publish를 잠깐 바꿔 끼워, 스케줄러(processDue)가 올리는 흐름 그대로 부른다.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { tiktok } from '../server/connectors/tiktok.ts'
import { ConnectorError } from '../server/connectors/types.ts'
import type { LiveConnector } from '../server/connectors/types.ts'
import { processDue, setPublishHeartbeatForTest } from '../server/planner.ts'
import { setup } from './helpers.ts'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const originalPublish = tiktok.publish

afterEach(() => {
  tiktok.publish = originalPublish
  setPublishHeartbeatForTest(null)
})

/** 체험 데이터 위에 TikTok 실제 계정과, 지금 올릴 차례인 게시물 하나를 만든다. */
async function scene() {
  const e = await setup({ baseUrl: 'https://ollim.test' })
  const brandId = e.ctx.db.value<number>('SELECT id FROM brands ORDER BY id LIMIT 1')!
  const now = Date.now()
  const accountId = e.ctx.db.run(
    `INSERT INTO accounts (brand_id, network, mode, handle, display_name, external_id, credentials, auth, auth_expires_at, created_at)
     VALUES (?, 'tiktok', 'live', 'publish-test', '게시 시험', 'union-test', ?, 'oauth', ?, ?)`,
    brandId, e.ctx.secrets.encryptJson({ auth: 'oauth', token: 'act.test' }), now + 300 * 86_400_000, now,
  ).lastId
  // 예약 시각을 아주 이르게 두어 스케줄러가 이 글부터 집게 한다.
  const postId = e.ctx.db.run(
    `INSERT INTO posts (brand_id, text, media, link, status, scheduled_at, source, note, labels, created_at, updated_at)
     VALUES (?, '게시 시험 글', '[]', '', 'publishing', 1, 'web', '', '[]', ?, ?)`,
    brandId, now, now,
  ).lastId
  const targetId = e.ctx.db.run("INSERT INTO post_targets (post_id, account_id, status) VALUES (?, ?, 'pending')", postId, accountId).lastId
  const target = () => e.ctx.db.get<{ status: string; error: string; next_attempt_at: number | null; external_id: string }>(
    'SELECT status, error, next_attempt_at, external_id FROM post_targets WHERE id = ?', targetId,
  )!
  const activity = () => e.ctx.db.all<{ action: string; detail: string }>('SELECT action, detail FROM activity WHERE brand_id = ? ORDER BY id', brandId)
  return { e, brandId, accountId, postId, targetId, target, activity }
}

const fake = (fn: LiveConnector['publish']) => {
  tiktok.publish = fn
}

test('심장 박동: 커넥터가 게시하는 동안 잡아 둔 시간(next_attempt_at)을 계속 늘리고, 끝나면 멈춘다', async () => {
  const s = await scene()
  try {
    setPublishHeartbeatForTest(20)
    const seen: number[] = []
    fake(async () => {
      seen.push(s.target().next_attempt_at!)
      await sleep(150)
      seen.push(s.target().next_attempt_at!)
      return { externalId: 'tt-1', url: 'https://www.tiktok.com/@publish-test/video/1' }
    })
    await processDue(s.e.ctx)
    assert.equal(seen.length, 2)
    // 처음 잡은 시각은 지금 + 20분쯤이고, 게시하는 동안 박동마다 다시 늘었다.
    assert.ok(Math.abs(seen[0] - (Date.now() - 150 + 20 * 60_000)) < 5_000)
    assert.ok(seen[1] > seen[0], `${seen[1]} > ${seen[0]}`)
    assert.equal(s.target().status, 'published')
    assert.equal(s.target().next_attempt_at, null)

    // 끝난 뒤에는 박동이 멈춰야 한다: 일부러 '게시 중'으로 되돌려도 더는 늘리지 않는다.
    s.e.ctx.db.run("UPDATE post_targets SET status = 'publishing', next_attempt_at = 123 WHERE id = ?", s.targetId)
    await sleep(100)
    assert.equal(s.target().next_attempt_at, 123)
  } finally {
    s.e.close()
  }
})

test('심장 박동: 게시가 실패해도(예외) 박동을 멈춘다', async () => {
  const s = await scene()
  try {
    setPublishHeartbeatForTest(20)
    fake(async () => {
      await sleep(60)
      throw new ConnectorError('TikTok이 요청을 받지 않았습니다.', false, false)
    })
    await processDue(s.e.ctx)
    assert.equal(s.target().status, 'failed')
    s.e.ctx.db.run("UPDATE post_targets SET status = 'publishing', next_attempt_at = 456 WHERE id = ?", s.targetId)
    await sleep(100)
    assert.equal(s.target().next_attempt_at, 456)
  } finally {
    s.e.close()
  }
})

test('결과 쓰기: 게시 도중 다른 쪽(멈춘 게시 정리)이 상태를 바꿨으면 성공 결과로 덮지 않고 활동 기록에만 남긴다', async () => {
  const s = await scene()
  try {
    const stuck = '게시 도중 서버가 멈췄습니다. 실제로 올라갔는지 확인한 뒤 필요하면 다시 시도해 주세요.'
    fake(async () => {
      s.e.ctx.db.run("UPDATE post_targets SET status = 'failed', error = ?, next_attempt_at = NULL WHERE id = ?", stuck, s.targetId)
      return { externalId: 'tt-late', url: 'https://www.tiktok.com/@publish-test/video/9' }
    })
    await processDue(s.e.ctx)
    assert.equal(s.target().status, 'failed')
    assert.equal(s.target().error, stuck)
    assert.equal(s.target().external_id, '')
    const late = s.activity().find((a) => a.action === '늦게 끝난 게시')
    assert.ok(late, '늦게 끝난 게시 기록')
    assert.match(late.detail, /TikTok @publish-test/)
    assert.match(late.detail, /다시 게시하지 마세요/)
    // 실제로 올라간 글이라 지표 목록에는 남는다.
    assert.equal(s.e.ctx.db.value<number>('SELECT COUNT(*) FROM network_posts WHERE account_id = ? AND external_id = ?', s.accountId, 'tt-late'), 1)
  } finally {
    s.e.close()
  }
})

test('결과 쓰기: 게시 도중 다른 쪽이 상태를 바꿨으면 실패·재시도 결과로도 덮지 않는다', async () => {
  const s = await scene()
  try {
    fake(async () => {
      s.e.ctx.db.run("UPDATE post_targets SET status = 'published', error = '', next_attempt_at = NULL WHERE id = ?", s.targetId)
      throw new ConnectorError('TikTok 요청 한도에 걸렸습니다. 잠시 뒤에 다시 시도합니다.')
    })
    await processDue(s.e.ctx)
    assert.equal(s.target().status, 'published')
    assert.equal(s.target().error, '')
  } finally {
    s.e.close()
  }
})

test('게시 안내: 커넥터가 돌려준 notice(예: TikTok 나만 보기)를 error 칸이 아니라 활동 기록에 남긴다', async () => {
  const s = await scene()
  try {
    fake(async () => ({ externalId: 'tt-2', url: 'https://www.tiktok.com/@publish-test', notice: '공개 범위를 고르지 않아 나만 보기(비공개)로 올렸습니다.' }))
    await processDue(s.e.ctx)
    assert.equal(s.target().status, 'published')
    assert.equal(s.target().error, '')
    const notice = s.activity().find((a) => a.action === '게시 안내')
    assert.ok(notice, '게시 안내 기록')
    assert.equal(notice.detail, 'TikTok @publish-test · 공개 범위를 고르지 않아 나만 보기(비공개)로 올렸습니다.')
  } finally {
    s.e.close()
  }
})

test('게시 안내: notice가 없으면 안내 기록을 남기지 않는다', async () => {
  const s = await scene()
  try {
    fake(async () => ({ externalId: 'tt-3', url: 'https://www.tiktok.com/@publish-test' }))
    await processDue(s.e.ctx)
    assert.equal(s.target().status, 'published')
    assert.equal(s.activity().filter((a) => a.action === '게시 안내').length, 0)
  } finally {
    s.e.close()
  }
})
