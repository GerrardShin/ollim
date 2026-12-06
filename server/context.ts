import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Db } from './db.ts'
import { seedDemo } from './demo.ts'
import type { Ctx } from './domain.ts'
import { Secrets } from './secrets.ts'

export const PROJECT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '::1', '[::1]']

/**
 * 이 PC에서만 들어올 수 있는지. 서버가 127.0.0.1에서 듣더라도 PUBLIC_URL이 바깥 주소면
 * (Cloudflare Tunnel·리버스 프록시) 인터넷에서 들어올 수 있으므로 '이 PC만'이 아니다.
 */
export function isLocalOnly(host: string, publicUrl?: string): boolean {
  if (!LOCAL_HOSTS.includes(host)) return false
  if (!publicUrl) return true
  try {
    return LOCAL_HOSTS.includes(new URL(publicUrl).hostname)
  } catch {
    return false
  }
}

/**
 * 실제 모드에서는 프로젝트 폴더의 .env(있으면)를 읽는다. 웹 서버와 MCP(stdio)가 같은 PUBLIC_URL 같은 설정을
 * 쓰게 하려는 것이다(둘이 다르면 Bluesky 로그인 토큰을 갱신하다 로그인이 지워질 수 있다).
 * 이미 정한 환경 변수가 이긴다. 체험 모드는 이 PC에서만 쓰므로 읽지 않는다.
 */
export function loadLocalEnv(demo: boolean, file = join(PROJECT_DIR, '.env')): boolean {
  if (demo || !existsSync(file)) return false
  process.loadEnvFile(file)
  return true
}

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
