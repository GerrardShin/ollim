import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app.ts'
import { openContext } from '../server/context.ts'
import { DEMO_LOGIN } from '../server/demo.ts'

export const BASE = 'http://test.local'

/** 임시 데이터 폴더에 체험 데이터를 만들고, 서버를 띄우지 않은 채 앱을 직접 부른다. baseUrl은 올림 주소(PUBLIC_URL 역할) */
export async function setup(options: { baseUrl?: string } = {}) {
  const base = options.baseUrl ?? BASE
  const dir = mkdtempSync(join(tmpdir(), 'ollim-test-'))
  process.env.DATA_DIR = dir
  // Windows 열쇠 잠금(DPAPI)은 PowerShell을 불러 느리므로 secrets.test.ts에서만 따로 본다.
  process.env.OLLIM_KEY_STORE ??= 'file'
  const ctx = await openContext({ demo: true, baseUrl: base })
  const app = createApp(ctx, { secureCookie: false })
  let cookie = ''

  async function call<T = any>(method: string, path: string, body?: unknown, options: { anonymous?: boolean; noHeader?: boolean } = {}) {
    const headers: Record<string, string> = {}
    if (!options.noHeader) headers['x-requested-with'] = 'ollim'
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (cookie && !options.anonymous) headers.cookie = cookie
    const response = await app.fetch(new Request(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }))
    const setCookie = response.headers.get('set-cookie')
    if (setCookie && !options.anonymous) cookie = setCookie.split(';')[0]
    const text = await response.text()
    let data: T
    try {
      data = JSON.parse(text)
    } catch {
      data = text as T
    }
    return { status: response.status, data, headers: response.headers }
  }

  await call('POST', '/api/login', DEMO_LOGIN)

  return {
    ctx,
    app,
    call,
    dir,
    close() {
      ctx.db.close()
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // 윈도에서는 파일 잠금이 늦게 풀릴 수 있다. 임시 폴더라 남아도 괜찮다.
      }
    },
  }
}
