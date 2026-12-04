import type { Network } from './networks.ts'

/**
 * 네트워크별로 사람들이 많이 반응하는 때의 일반적인 경향(1.0 = 평균).
 * 게시 기록이 적을 때 '최적 게시 시간'을 이 값과 섞어 추천하고, 데모 데이터도 이 경향을 따라 만든다.
 * weekday: 0 = 월 … 6 = 일, hour: 0 … 23 (브랜드 시간대)
 */
export function activityPrior(network: Network, weekday: number, hour: number): number {
  const weekend = weekday >= 5
  let value = baseCurve(hour)
  switch (network) {
    case 'instagram':
    case 'tiktok':
    case 'threads':
      if (hour >= 19 && hour <= 22) value *= 1.15
      if (weekend && hour >= 10 && hour <= 12) value *= 1.15
      break
    case 'linkedin':
      if (!weekend && hour >= 7 && hour <= 10) value *= 1.45
      if (!weekend && hour === 12) value *= 1.1
      if (hour >= 18 && hour <= 22) value *= 0.65
      if (weekend) value *= 0.5
      break
    case 'x':
    case 'bluesky':
      if (hour >= 8 && hour <= 9) value *= 1.25
      if (hour >= 21 && hour <= 23) value *= 1.1
      break
    case 'facebook':
      if (hour >= 12 && hour <= 14) value *= 1.1
      if (weekend) value *= 1.05
      break
    case 'pinterest':
      if (hour >= 20 && hour <= 23) value *= 1.25
      if (weekend) value *= 1.15
      break
    case 'youtube':
      if (hour >= 18 && hour <= 21) value *= 1.1
      if (weekend && hour >= 14 && hour <= 17) value *= 1.3
      break
  }
  return value
}

function baseCurve(hour: number): number {
  if (hour >= 2 && hour <= 6) return 0.45
  if (hour === 7 || hour === 8) return 0.85
  if (hour === 9 || hour === 10) return 0.95
  if (hour >= 11 && hour <= 13) return 1.15
  if (hour >= 14 && hour <= 17) return 0.95
  if (hour >= 18 && hour <= 22) return 1.25
  return 0.75
}
