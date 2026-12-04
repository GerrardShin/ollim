import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Db } from './db.ts'
import { seedDemo } from './demo.ts'
import type { Ctx } from './domain.ts'
import { Secrets } from './secrets.ts'

export const PROJECT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function defaultPort(demo: boolean): number {
  return Number(process.env.PORT ?? (demo ? 4410 : 4400))
}

/**
 * 데이터 폴더를 열고 실행 환경을 만든다. 웹 서버(index.ts)와 MCP(stdio)가 똑같이 부른다.
 * 체험 모드면 demo.db를 쓰고, 비어 있으면 체험 데이터를 채운다.
 */
export async function openContext(options: { demo: boolean; baseUrl?: string; reset?: boolean }): Promise<Ctx> {
  const dataDir = resolve(process.env.DATA_DIR ?? join(PROJECT_DIR, 'data'))
  const mediaDir = join(dataDir, 'media')
  mkdirSync(mediaDir, { recursive: true })
  if (options.demo && options.reset) {
    for (const suffix of ['', '-wal', '-shm']) rmSync(join(dataDir, `demo.db${suffix}`), { force: true })
  }
  const version = (JSON.parse(readFileSync(join(PROJECT_DIR, 'package.json'), 'utf8')) as { version: string }).version
  const ctx: Ctx = {
    db: new Db(join(dataDir, options.demo ? 'demo.db' : 'app.db')),
    secrets: Secrets.load(dataDir),
    demo: options.demo,
    dataDir,
    mediaDir,
    baseUrl: (process.env.PUBLIC_URL ?? options.baseUrl ?? `http://localhost:${defaultPort(options.demo)}`).replace(/\/+$/, ''),
    version,
  }
  if (options.demo) await seedDemo(ctx)
  return ctx
}
