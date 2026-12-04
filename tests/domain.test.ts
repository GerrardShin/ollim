import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildFacets } from '../server/connectors/bluesky.ts'
import { makePng } from '../server/demo.ts'
import { countChars, extractHashtags } from '../server/networks.ts'
import { Secrets } from '../server/secrets.ts'
import { addDays, parseDateTime, previousRange, toZonedIso, zonedParts, zonedToUtc } from '../server/time.ts'

test('X는 한글을 2자, 주소를 23자로 센다', () => {
  assert.equal(countChars('x', 'hello'), 5)
  assert.equal(countChars('x', '안녕'), 4)
  assert.equal(countChars('x', '보기 https://example.com/a/very/long/path?x=1'), 2 * 2 + 1 + 23)
})

test('Bluesky·Threads는 눈에 보이는 글자(그래핌) 단위로 센다', () => {
  assert.equal(countChars('bluesky', '👍🏽 좋아요'), 5)
  assert.equal(countChars('instagram', '좋아요'), 3)
})

test('해시태그를 뽑는다(숫자만인 태그·중복 제외)', () => {
  assert.deepEqual(extractHashtags('신메뉴 #라떼 #라떼 #2024 그리고#붙음 #Cafe_Morak'), ['라떼', 'cafe_morak'])
})

test('시간대 변환: 서울 벽시계 ↔ UTC', () => {
  const ms = zonedToUtc('2026-12-10', '19:00', 'Asia/Seoul')
  assert.equal(new Date(ms).toISOString(), '2026-12-10T10:00:00.000Z')
  assert.equal(toZonedIso(ms, 'Asia/Seoul'), '2026-12-10T19:00:00+09:00')
  const parts = zonedParts(ms, 'Asia/Seoul')
  assert.equal(parts.weekday, 3) // 목요일(0 = 월)
  assert.equal(parts.hour, 19)
})

test('서머타임이 있는 시간대도 맞게 바꾼다', () => {
  const winter = zonedToUtc('2026-01-15', '09:00', 'America/New_York')
  const summer = zonedToUtc('2026-07-15', '09:00', 'America/New_York')
  assert.equal(new Date(winter).toISOString(), '2026-01-15T14:00:00.000Z')
  assert.equal(new Date(summer).toISOString(), '2026-07-15T13:00:00.000Z')
})

test('시각 읽기: 시간대 표시가 없으면 브랜드 시간대로 본다', () => {
  assert.equal(parseDateTime('2026-12-10T19:00', 'Asia/Seoul'), Date.parse('2026-12-10T10:00:00Z'))
  assert.equal(parseDateTime('2026-12-10 19:00', 'Asia/Seoul'), Date.parse('2026-12-10T10:00:00Z'))
  assert.equal(parseDateTime('2026-12-10T19:00:00+00:00', 'Asia/Seoul'), Date.parse('2026-12-10T19:00:00Z'))
  assert.equal(parseDateTime('내일 저녁', 'Asia/Seoul'), null)
})

test('직전 같은 길이 기간', () => {
  assert.deepEqual(previousRange('2026-11-05', '2026-12-04'), { from: '2026-10-06', to: '2026-11-04' })
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
})

test('Bluesky facet 위치는 UTF-8 바이트 기준이다', () => {
  const text = '새 글 #신메뉴 보러 가기 https://example.com/menu.'
  const facets = buildFacets(text)
  const bytes = new TextEncoder().encode(text)
  const slice = (f: (typeof facets)[number]) => new TextDecoder().decode(bytes.slice(f.index.byteStart, f.index.byteEnd))
  const link = facets.find((f) => f.features[0].$type.endsWith('#link'))
  const tag = facets.find((f) => f.features[0].$type.endsWith('#tag'))
  assert.equal(link && slice(link), 'https://example.com/menu')
  assert.equal(tag && slice(tag), '#신메뉴')
  assert.equal(tag?.features[0].tag, '신메뉴')
})

test('비밀값을 암호화했다가 되돌린다', () => {
  const secrets = new Secrets(Buffer.alloc(32, 7))
  const blob = secrets.encryptJson({ appPassword: 'abcd-efgh-ijkl-mnop' })
  assert.ok(blob.startsWith('v1:'))
  assert.ok(!blob.includes('abcd'))
  assert.deepEqual(secrets.decryptJson(blob), { appPassword: 'abcd-efgh-ijkl-mnop' })
  assert.equal(new Secrets(Buffer.alloc(32, 8)).decryptJson(blob), null)
})

test('데모 이미지는 올바른 PNG다', () => {
  const png = makePng(4, 3, () => [255, 0, 0])
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(png.readUInt32BE(16), 4)
  assert.equal(png.readUInt32BE(20), 3)
})
