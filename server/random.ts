// 데모 데이터용 난수. 같은 씨앗이면 늘 같은 값이 나와서, 다시 만들어도 숫자가 흔들리지 않는다.

export function hashString(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** mulberry32 */
export function rng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function seeded(...parts: (string | number)[]): () => number {
  return rng(hashString(parts.join('|')))
}

export function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length) % items.length]
}

export function weightedPick<T>(random: () => number, items: readonly { value: T; weight: number }[]): T {
  const total = items.reduce((sum, item) => sum + item.weight, 0)
  let roll = random() * total
  for (const item of items) {
    roll -= item.weight
    if (roll <= 0) return item.value
  }
  return items[items.length - 1].value
}

export function normal(random: () => number): number {
  const u = Math.max(random(), 1e-9)
  const v = random()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** 평균 1 근처에서 오른쪽으로 꼬리가 긴 값(가끔 크게 터지는 게시물을 흉내 낸다) */
export function logNormal(random: () => number, sigma: number): number {
  return Math.exp(normal(random) * sigma - (sigma * sigma) / 2)
}

export function between(random: () => number, min: number, max: number): number {
  return min + random() * (max - min)
}
