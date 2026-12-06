// stdio MCP 서버. Claude Desktop 같은 MCP 앱이 이 파일을 직접 실행한다.
//   node --disable-warning=ExperimentalWarning server/mcp-stdio.ts [--demo] [--read-only]
// 이 PC의 데이터 파일을 직접 열기 때문에 API 키가 필요 없다(웹 서버가 꺼져 있어도 조회·초안 저장이 된다).
// 예약 게시는 웹 서버의 스케줄러가 실행하므로, 예약한 글이 제때 올라가려면 웹 서버가 켜져 있어야 한다.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ownerViewer } from './auth.ts'
import { loadLocalEnv, openContext } from './context.ts'
import { createMcpServer } from './mcp.ts'

// stdout은 MCP 메시지만 오가야 하므로 모든 로그를 stderr로 보낸다.
console.log = console.error
console.info = console.error
console.warn = console.error

const demo = process.argv.includes('--demo')
const readOnly = process.argv.includes('--read-only')

// 웹 서버와 같은 설정(.env의 PUBLIC_URL 등)을 쓴다. 다르면 Bluesky 로그인이 웹 서버와 어긋난다.
loadLocalEnv(demo)
const ctx = await openContext({ demo })
// stdio는 이 PC에서만 띄울 수 있어 이 PC를 운영하는 관리자(가장 먼저 만든 관리자)로 동작한다.
const owner = ownerViewer(ctx.db)
if (!owner) {
  console.error('올림 관리자 계정이 아직 없습니다. 웹 화면에서 첫 관리자를 만든 뒤 다시 연결해 주세요.')
  process.exit(1)
}
const server = createMcpServer(ctx, { actor: 'MCP · 이 PC(stdio)', scope: readOnly ? 'read' : 'write', viewer: owner })
await server.connect(new StdioServerTransport())
console.error(`올림 MCP(stdio) 준비됨${demo ? ' · 체험 데이터' : ''}${readOnly ? ' · 읽기 전용' : ''}`)

const shutdown = () => {
  void server.close()
  ctx.db.close()
  process.exit(0)
}
process.stdin.on('close', shutdown)
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, shutdown)
