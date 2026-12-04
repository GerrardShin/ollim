import { useSyncExternalStore } from 'react'

export interface Toast {
  id: number
  text: string
  tone: 'info' | 'error'
}

let items: Toast[] = []
let nextId = 1
const listeners = new Set<() => void>()

function update(next: Toast[]) {
  items = next
  listeners.forEach((listener) => listener())
}

export function dismissToast(id: number) {
  update(items.filter((item) => item.id !== id))
}

export function toast(text: string, tone: Toast['tone'] = 'info') {
  const id = nextId++
  update([...items.slice(-2), { id, text, tone }])
  setTimeout(() => dismissToast(id), tone === 'error' ? 7000 : 3500)
}

export function useToasts() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => items,
  )
}
