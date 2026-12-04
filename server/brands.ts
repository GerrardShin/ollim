import { AppError, getBrand, logActivity, toBrand } from './domain.ts'
import type { BrandRow, Ctx } from './domain.ts'
import { isValidTimeZone } from './time.ts'
import type { Brand, BrandInput } from './types.ts'

function clean(input: Partial<BrandInput>, base?: BrandRow): BrandInput {
  const name = (input.name ?? base?.name ?? '').trim()
  if (!name || name.length > 40) throw new AppError(400, '브랜드 이름은 1~40자로 써 주세요.')
  const color = (input.color ?? base?.color ?? '#5b4be0').trim()
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new AppError(400, '색은 #RRGGBB 형식이어야 합니다.')
  const timezone = (input.timezone ?? base?.timezone ?? 'Asia/Seoul').trim()
  if (!isValidTimeZone(timezone)) throw new AppError(400, `알 수 없는 시간대입니다: ${timezone}`)
  return {
    name,
    color: color.toLowerCase(),
    timezone,
    description: (input.description ?? base?.description ?? '').trim().slice(0, 500),
    voice: (input.voice ?? base?.voice ?? '').trim().slice(0, 2000),
  }
}

export function createBrand(ctx: Ctx, input: Partial<BrandInput>, actor: string): Brand {
  const data = clean(input)
  const id = ctx.db.run(
    'INSERT INTO brands (name, color, timezone, description, voice, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    data.name, data.color, data.timezone, data.description, data.voice, Date.now(),
  ).lastId
  logActivity(ctx, actor, '브랜드 만들기', data.name, id)
  return toBrand(ctx, getBrand(ctx, id))
}

export function updateBrand(ctx: Ctx, id: number, input: Partial<BrandInput>, actor: string): Brand {
  const data = clean(input, getBrand(ctx, id))
  ctx.db.run(
    'UPDATE brands SET name = ?, color = ?, timezone = ?, description = ?, voice = ? WHERE id = ?',
    data.name, data.color, data.timezone, data.description, data.voice, id,
  )
  logActivity(ctx, actor, '브랜드 설정 변경', data.name, id)
  return toBrand(ctx, getBrand(ctx, id))
}

export function deleteBrand(ctx: Ctx, id: number, actor: string) {
  const brand = getBrand(ctx, id)
  const count = ctx.db.value<number>('SELECT COUNT(*) FROM brands') ?? 0
  if (count <= 1) throw new AppError(409, '브랜드가 하나뿐이라 지울 수 없습니다. 새 브랜드를 먼저 만들어 주세요.')
  ctx.db.run('DELETE FROM brands WHERE id = ?', id)
  logActivity(ctx, actor, '브랜드 삭제', brand.name, null)
}
