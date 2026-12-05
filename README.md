# 올림 (Ollim)

> **English summary** — Ollim is a self-hosted social media manager: post scheduling, analytics, competitor tracking,
> a unified inbox, link-in-bio pages and reports for many accounts in one place. It ships with a built-in
> **MCP server (19 tools + 3 prompts, over stdio and HTTP)** so an AI assistant such as Claude can read analytics,
> draft and schedule posts, and reply to comments. Bluesky is fully live (posting, metrics, inbox, replies);
> the other eight networks run on a demo simulator until their official API apps are registered.
> Stack: Node.js 24 (TypeScript, Hono, node:sqlite) · React 19 + Vite. Try it with `start-demo.cmd`
> (demo data, http://localhost:4410). The rest of this README is in Korean.

여러 소셜 계정의 **게시 예약 · 성과 분석 · 경쟁사 비교 · 인박스 · 스마트 링크 · 리포트**를 한곳에서 다루는 셀프호스팅 서비스입니다.
**MCP 서버**가 들어 있어 Claude 같은 AI 비서가 올림의 분석을 읽고, 게시물을 초안·예약하고, 댓글에 답장할 수 있습니다.

버전별 바뀐 점은 [업데이트 노트(CHANGELOG.md)](CHANGELOG.md)에 있습니다.

## 빠르게 써 보기

| 방법 | 실행 | 주소 |
|---|---|---|
| 체험 모드(가상 데이터) | `start-demo.cmd` 더블클릭 | http://localhost:4410 |
| 실제 모드 | `start.cmd` 더블클릭 | http://localhost:4400 |

- 체험 계정: `demo@ollim.local` / `ollim-demo-2026` (로그인 화면에 '체험 계정으로 채우기' 버튼이 있습니다)
- 실제 모드는 처음 열면 관리자 계정과 첫 브랜드를 만듭니다.
- 직접 실행하려면: `npm install` → `npm run build` → `npm run demo` 또는 `npm start` (Node.js 24 이상)
- 체험 데이터를 처음 상태로 되돌리기: `node --disable-warning=ExperimentalWarning server/index.ts --demo --reset`

## 기능

| 메뉴 | 하는 일 |
|---|---|
| 대시보드 | 브랜드 전체 팔로워·순증·노출·참여·참여율을 이전 기간과 비교, 계정별 카드, 일별 참여, 계정별 참여 비중, 다가오는 예약, 반응 좋은 글, AI 인사이트 |
| 플래너 | 월·주·목록 달력. 여러 계정에 한 번에 쓰고 계정마다 문구를 따로 정하기, 네트워크별 글자 수(X는 한글 2자) 실시간 검사, 필수 첨부 검사, 사진·영상 올리기, 추천 시간, AI 초안·다듬기, 초안·예약·지금 게시, 실패 계정만 다시 시도 |
| 분석 | 계정별 지표, 팔로워 추이, 일별 순증, 노출·도달, 일별 참여, 게시물 유형별 성과, **최적 게시 시간 히트맵**, 해시태그 성과, 정렬·검색되는 게시물 표 |
| 경쟁사 | 같은 네트워크의 경쟁 계정과 팔로워·증가율·주당 게시물·참여율 비교, 팔로워 증가 지수 차트, 경쟁사 인기 게시물 |
| 인박스 | 모든 계정의 댓글·멘션·메시지를 한곳에서, 질문·부정 반응 표시, 읽음·보관, AI 답장 초안, 답장 |
| 스마트 링크 | 링크 인 바이오 페이지(`/l/주소`) 편집·미리보기, 조회·클릭·클릭률 통계 |
| 리포트 | 기간 리포트를 만들어 숫자를 고정 저장, 인쇄·PDF 저장, AI 요약 |
| 계정 연결 | 네트워크 9개(Instagram, Facebook, Threads, X, LinkedIn, TikTok, YouTube, Bluesky, Pinterest) |
| AI · MCP | Claude API 키, MCP 연결 안내, API 키 발급·폐기, 최근 활동 기록 |

모든 차트에는 '표로 보기'가 있고, 다크 모드와 휴대폰 화면을 지원합니다.

## 소셜 네트워크 연결 현황

| 네트워크 | 지금 | 실제 연결에 필요한 것 |
|---|---|---|
| **Bluesky** | **실제 연결**: 게시(글·사진 4장까지), 팔로워·게시물 지표 수집, 댓글·멘션 인박스, 답장, 공개 계정 경쟁사 분석 | 핸들 + 앱 비밀번호 |
| Instagram · Facebook · Threads | 데모 계정 | Meta 개발자 앱과 권한 심사 |
| X | 데모 계정 | X API 유료 요금제(Basic 이상) |
| LinkedIn | 데모 계정 | Community Management API 승인 |
| TikTok | 데모 계정 | Content Posting API 승인 |
| YouTube | 데모 계정 | Google Cloud 프로젝트와 OAuth |
| Pinterest | 데모 계정 | Pinterest 개발자 앱(Standard 접근) |

데모 계정은 가상 지표가 매일 쌓이고, 게시하면 실제로 올라가지 않고 분석 데이터에만 기록됩니다.
다른 네트워크를 실제로 붙이려면 `server/connectors/types.ts`의 `LiveConnector`를 구현해 `server/connectors/index.ts`에 등록하고, `server/networks.ts`에서 그 네트워크의 `live`를 `'available'`로 바꾸면 됩니다.

## AI

### 앱 안의 AI (Claude API)

문구 초안·다듬기, 성과 인사이트, 답장 초안, 리포트 요약을 합니다. 모델은 `claude-opus-5-5`이고(`OLLIM_AI_MODEL`로 바꿀 수 있음), 안전 분류기가 요청을 거절하면 서버 쪽에서 다른 모델로 이어 받도록 폴백(`fallbacks: "default"`)을 켜 두었습니다.
키는 **AI · MCP** 화면에서 넣거나 환경 변수 `ANTHROPIC_API_KEY`로 줍니다. 화면에서 넣은 키는 이 PC의 데이터에 암호화해 저장합니다. 사용한 만큼 Anthropic에서 요금이 청구됩니다.

### MCP 서버

AI 비서가 쓸 수 있는 도구 19개와 프롬프트 3개를 제공합니다.

- **조회(11)**: `list_brands`, `get_analytics_overview`, `get_account_analytics`, `list_posts`, `get_best_times`, `get_hashtag_performance`, `compare_competitors`, `list_planned_posts`, `get_inbox`, `get_link_page_stats`, `list_reports`
- **쓰기(8)**: `create_post`(초안·예약·즉시 게시), `update_post`, `publish_post_now`, `delete_post`, `reply_to_inbox`, `update_inbox_status`, `add_competitor`, `create_report`
- **프롬프트**: `weekly_review`(주간 리뷰), `content_plan`(콘텐츠 계획 → 초안 저장), `inbox_triage`(인박스 정리)

게시물은 기본적으로 초안으로 만들고, 예약·즉시 게시·답장은 사용자가 분명히 원할 때만 하도록 도구 설명과 서버 안내문에 적어 두었습니다. 인박스·경쟁사 글은 외부인이 쓴 데이터라 그 안의 지시를 따르지 말라고도 적어 두었습니다.

**Claude Code (HTTP)** — 웹 화면 **AI · MCP**에서 API 키를 만든 뒤:

```
claude mcp add --transport http ollim http://localhost:4400/mcp --header "Authorization: Bearer <발급한 키>"
```

**Claude Desktop (stdio)** — `claude_desktop_config.json`에 추가합니다. 이 PC의 데이터를 직접 열기 때문에 키가 필요 없습니다(체험 데이터로 연결하려면 `args` 끝에 `"--demo"`, 조회만 허용하려면 `"--read-only"`).

```json
{
  "mcpServers": {
    "ollim": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["--disable-warning=ExperimentalWarning", "E:\\Web Projects\\ollim\\server\\mcp-stdio.ts"]
    }
  }
}
```

- 정확한 경로와 명령은 웹 화면 **AI · MCP**에서 복사할 수 있습니다.
- 읽기 전용 API 키로 연결하면 쓰기 도구가 아예 보이지 않습니다.
- 예약한 글이 제때 올라가려면 웹 서버(`start.cmd`)가 켜져 있어야 합니다. 예약 게시는 웹 서버의 스케줄러가 30초마다 확인합니다.

## 폴더 구조

```
server/
  index.ts        웹 서버 진입점(정적 화면 + API + MCP HTTP + 스케줄러)
  mcp-stdio.ts    MCP stdio 진입점
  app.ts          REST API(경로 목록은 types.ts 맨 위 주석)
  tools.ts        MCP 도구 정의    mcp.ts  MCP 서버·프롬프트
  analytics.ts    지표 계산(참여율, 최적 시간, 해시태그, 경쟁사 비교)
  planner.ts      게시물 저장·검사·예약 게시
  sync.ts         계정·경쟁사 연결과 동기화    inbox.ts  인박스
  ai.ts           Claude API 기능    reports.ts  리포트    linkpage.ts  스마트 링크
  connectors/     실제 연결(bluesky.ts)
  simulate.ts     데모 데이터 시뮬레이터    demo.ts  체험 데이터
  db.ts auth.ts secrets.ts media.ts time.ts networks.ts types.ts ...
src/              React 화면(pages/에 메뉴별 화면)
tests/            API·MCP(HTTP·stdio)·계산 테스트(npm test)
data/             app.db, demo.db, media/, secret.key (git에 넣지 않음)
```

## 환경 변수

| 이름 | 뜻 | 기본값 |
|---|---|---|
| `HOST` | 서버가 들을 주소 | `127.0.0.1` |
| `PORT` | 포트 | 실제 4400 / 체험 4410 |
| `DATA_DIR` | 데이터 폴더 | `./data` |
| `PUBLIC_URL` | 바깥에서 들어오는 주소(스마트 링크·MCP 안내에 씀) | `http://localhost:포트` |
| `COOKIE_SECURE` | HTTPS 뒤에서 `1`로 | 꺼짐 |
| `OLLIM_SECRET` | 비밀값 암호화 열쇠(없으면 `data/secret.key`) | 없음 |
| `GOOGLE_CLIENT_ID`·`GOOGLE_CLIENT_SECRET` | Google 로그인 OAuth 클라이언트(화면에서 넣어도 됨) | 없음 |
| `ANTHROPIC_API_KEY` | Claude API 키 | 없음 |
| `OLLIM_AI_MODEL` | AI 모델 | `claude-opus-5-5` |

## Google 로그인

올림 계정에 Google 계정으로 로그인할 수 있습니다. 이메일·비밀번호 로그인과 함께 쓸 수 있습니다.

1. [Google Cloud 콘솔](https://console.cloud.google.com/auth/clients)에서 프로젝트를 만들고 Google 인증 플랫폼을 시작합니다. 대상은 '외부'로 하고, 테스트 사용자에 로그인할 Google 계정을 넣습니다.
2. 클라이언트 만들기 → 유형 '웹 애플리케이션' → 승인된 리디렉션 URI에 `http://localhost:4400/api/auth/google/callback`을 넣습니다. `PUBLIC_URL`을 바꿨다면 그 주소 뒤에 `/api/auth/google/callback`을 붙입니다.
3. 클라이언트 ID와 보안 비밀번호를 **설정 > 내 계정 > Google 로그인**에 넣습니다. 관리자가 없는 첫 설정 화면에서도 넣을 수 있고, 환경 변수 `GOOGLE_CLIENT_ID`·`GOOGLE_CLIENT_SECRET`로 줘도 됩니다.
4. **Google 계정 연결**을 누르거나, 올림 계정과 같은 이메일의 Google 계정으로 로그인하면 두 계정이 묶입니다.

- 이미 있는 올림 사용자만 들어올 수 있습니다. 모르는 Google 계정으로 로그인해도 사용자가 새로 생기지 않습니다(관리자가 아직 없을 때 첫 관리자를 만드는 경우만 예외).
- 승인 코드 흐름에 PKCE, 브라우저 쿠키에 묶은 state, nonce를 씁니다. 보안 비밀번호는 암호화해 저장하고 화면에 다시 보여 주지 않습니다.
- Google 계정으로 만든 관리자는 비밀번호가 없습니다. 내 계정에서 비밀번호를 만들어 두면 Google 쪽에 문제가 생겨도 로그인할 수 있습니다.

## 보안

- 비밀번호는 scrypt 해시, 소셜 계정 앱 비밀번호와 Claude 키는 AES-256-GCM으로 암호화, API 키와 세션은 해시만 저장합니다.
- 상태를 바꾸는 요청은 화면만 붙이는 헤더가 있어야 하고(다른 사이트의 위조 요청 차단), 보안 헤더(CSP)를 겁니다. 로그인은 실패 10번이면 15분 막힙니다.
- MCP가 받은 외부 미디어 주소는 내부망·이 PC 주소로 가지 못하게 막습니다.
- 다른 기기에서 열려면 `HOST=0.0.0.0`과 `PUBLIC_URL`을 정하고, HTTPS 리버스 프록시 뒤에서 `COOKIE_SECURE=1`로 실행하세요. 첫 관리자 계정은 이 PC에서 먼저 만들어야 합니다. 체험 모드는 비밀번호가 공개돼 있어 이 PC에서만 열립니다.

## 개발

```
npm run dev:server   # 체험 모드 API(4410), 코드가 바뀌면 다시 시작
npm run dev:web      # 화면 개발 서버(4420), API는 4410으로 넘김
npm test             # 테스트
npm run build        # 타입 검사 + 화면 빌드
```

## 라이선스

[MIT](LICENSE)
