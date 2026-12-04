import type { Ctx } from './domain.ts'
import { processDue } from './planner.ts'
import { syncDue } from './sync.ts'
import { MINUTE } from './time.ts'

/**
 * 웹 서버 안에서 도는 일정 작업.
 * - 30초마다: 예약 시각이 된 게시물 올리기, 실패한 게시 다시 시도
 * - 5분마다: 지표 동기화(실제 계정 30분, 데모 1시간, 경쟁사 6시간 간격)
 */
export function startScheduler(ctx: Ctx): () => void {
  let busy = false
  let lastSync = 0
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      await processDue(ctx)
      if (Date.now() - lastSync > 5 * MINUTE) {
        lastSync = Date.now()
        await syncDue(ctx)
      }
    } catch (error) {
      console.error('일정 작업 중 오류:', error)
    } finally {
      busy = false
    }
  }
  const timer = setInterval(tick, 30_000)
  const first = setTimeout(tick, 1500)
  return () => {
    clearInterval(timer)
    clearTimeout(first)
  }
}
