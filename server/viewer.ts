// 지금 요청한 사용자(viewer). 로그인한 화면 요청과 MCP 요청은 처리하는 동안 내내 이 값을 들고 다닌다
// (AsyncLocalStorage라 await를 지나도 이어진다). 브랜드·계정·게시물 같은 데이터를 꺼내는 공통 함수가 이 값을 보고,
// 다른 사용자의 브랜드면 '없음(404)'으로 돌려준다.
// 예약 게시·지표 동기화 같은 서버 안의 일정 작업은 viewer 없이 돌고, 그때는 모든 브랜드를 다룬다.

import { AsyncLocalStorage } from 'node:async_hooks'
import type { UserRole } from './types.ts'

export interface Viewer {
  id: number
  name: string
  role: UserRole
}

const store = new AsyncLocalStorage<Viewer>()

/** viewer를 정해 두고 fn을 실행한다. fn 안에서 시작한 비동기 작업도 같은 viewer를 본다. */
export function runAs<T>(viewer: Viewer, fn: () => T): T {
  return store.run(viewer, fn)
}

/** viewer 없이(서버 안의 일로) 실행한다. 관리자가 다른 사용자를 지우는 것처럼 모든 브랜드를 다뤄야 할 때만 쓴다. */
export function runAsServer<T>(fn: () => T): T {
  return store.exit(fn)
}

export function currentViewer(): Viewer | undefined {
  return store.getStore()
}
