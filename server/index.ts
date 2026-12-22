// 웹 서버 진입점.
//   node --disable-warning=ExperimentalWarning server/index.ts           실제 모드(data/app.db, 포트 4400)
//   node --disable-warning=ExperimentalWarning server/index.ts --demo    체험 모드(data/demo.db, 포트 4410)
// 옵션: --reset(체험 데이터 새로 만들기) --open(브라우저 열기)
// 환경 변수: HOST, PORT, DATA_DIR, PUBLIC_URL, COOKIE_SECURE=1, OLLIM_SECRET, OLLIM_KEY_STORE=file(Windows에서도 평문 열쇠 파일),
//           OLLIM_AI_PROVIDER(claude|grok), ANTHROPIC_API_KEY, OLLIM_AI_MODEL, XAI_API_KEY, OLLIM_GROK_MODEL,
//           GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET(Google 로그인)
// 실제 모드는 프로젝트 폴더의 .env(있으면)를 먼저 읽는다. 이미 정한 환경 변수가 이긴다(.env.example 참고).

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createApp } from './app.ts'
import { PROJECT_DIR, defaultPort, isLocalOnly, loadLocalEnv, openContext } from './context.ts'
import { startScheduler } from './scheduler.ts'

// 어느 폴더에서 실행해도 같은 화면 파일을 쓰도록 프로젝트 폴더로 옮긴다.
process.chdir(PROJECT_DIR)

const demo = process.argv.includes('--demo')
// 실제 모드는 .env(있으면)를 먼저 읽는다. 웹에 올릴 때 PUBLIC_URL·COOKIE_SECURE를 여기에 둔다.
const envLoaded = loadLocalEnv(demo)
const host = process.env.HOST ?? '127.0.0.1'
const port = defaultPort(demo)
// 터널로 바깥 주소(PUBLIC_URL)를 붙였으면 127.0.0.1에서 듣더라도 인터넷에서 들어올 수 있다.
const localOnly = isLocalOnly(host, process.env.PUBLIC_URL)

if (demo && !localOnly) {
  console.error('체험 모드는 비밀번호가 공개돼 있어 이 PC에서만 열 수 있습니다. HOST·PUBLIC_URL 설정을 지우고 다시 실행해 주세요.')
  process.exit(1)
}

const ctx = await openContext({ demo, reset: process.argv.includes('--reset'), baseUrl: `http://localhost:${port}` })

if (!localOnly && !ctx.db.get('SELECT 1 FROM users LIMIT 1')) {
  console.error('첫 관리자 계정은 이 PC에서 먼저 만들어야 합니다. HOST·PUBLIC_URL 없이 실행해 계정을 만든 뒤 다시 시작해 주세요.')
  process.exit(1)
}

const app = createApp(ctx, { secureCookie: process.env.COOKIE_SECURE === '1' })
// 소개·약관 페이지의 글꼴(Pretendard, 쓰는 글자만 나눠 받는 판). 앱 화면은 빌드한 파일에 들어 있다.
app.use('/fonts/*', async (c, next) => {
  await next()
  if (c.res.ok) c.header('Cache-Control', 'public, max-age=2592000')
})
app.use('/fonts/*', serveStatic({ root: './node_modules/pretendard/dist/web/variable', rewriteRequestPath: (path) => path.replace(/^\/fonts/, '') }))
app.use('/assets/*', async (c, next) => {
  await next()
  if (c.res.ok) c.header('Cache-Control', 'public, max-age=31536000, immutable')
})
app.use('/*', serveStatic({ root: './dist' }))
app.get('/*', serveStatic({ path: './dist/index.html' }))

if (!existsSync('dist/index.html')) console.warn('화면 파일이 없습니다. npm run build 를 먼저 실행해 주세요.')

const server = serve({ fetch: app.fetch, hostname: host, port }, () => {
  const url = `http://localhost:${port}`
  console.log(`올림 ${demo ? '(체험 모드) ' : ''}실행 중: ${url}`)
  if (ctx.baseUrl !== url) console.log(`바깥 주소: ${ctx.baseUrl}${envLoaded ? ' (.env)' : ''}`)
  console.log(`MCP 주소(Streamable HTTP): ${ctx.baseUrl}/mcp`)
  if (process.argv.includes('--open') && process.platform === 'win32') {
    spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
  }
})
server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `${port}번 포트를 이미 다른 프로그램이 쓰고 있습니다.` : error)
  process.exit(1)
})

const stopScheduler = startScheduler(ctx)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopScheduler()
    server.close()
    ctx.db.close()
    process.exit(0)
  })
}
