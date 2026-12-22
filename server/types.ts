// 서버 API가 주고받는 모양. 화면(src)은 이 파일을 `import type`으로만 가져다 쓴다.
//
// ─ 엔드포인트 목록 (모두 /api 아래, 로그인 쿠키 필요. 표시가 없으면 JSON) ─
// GET    /state                              → AppState (로그인 없이 호출 가능)
// POST   /setup {name,email,password}        첫 관리자 계정 만들기
// POST   /signup SignupInput                 Google로 처음 들어온 사람의 가입 마치기(개인정보처리방침·만 14세 이상 동의, 로그인 없이. 가입 대기 쿠키 필요)
// POST   /signup/cancel                      가입 대기 취소
// GET    /privacy (API 아님, HTML)           개인정보처리방침
// DELETE /me {confirm}                       내 계정과 내 브랜드·데이터를 모두 지우기(confirm에 내 이메일)
// GET    /admin/signup · PUT /admin/signup SignupSettingsInput → SignupSettings   (관리자만. 가입 받기·운영자 정보·사용자 한도)
// GET    /admin/users                        → AdminUser[]  (관리자만. 브랜드 안의 내용은 보지 않는다)
// POST   /admin/users/:id/disable · /enable · DELETE /admin/users/:id   (관리자만. 일반 사용자만 멈추거나 지울 수 있다)
// POST   /login {email,password} · POST /logout · POST /me/password {current,next}  (비밀번호가 없는 계정이나 임시 비밀번호로 들어온 세션은 current를 비워 보낸다)
// POST   /password-reset {email}             → { ok }  (로그인 없이. 가입한 이메일이면 임시 비밀번호 메일을 보낸다. 가입 여부와 상관없이 같은 답)
// GET    /mail · PUT /mail MailInput · DELETE /mail → MailStatus   (메일 보내기 SMTP 설정. PUT은 저장 전에 로그인해 본다)
// POST   /mail/test                          → { ok }  (내 이메일로 시험 메일)
// GET    /auth/google/start?purpose=login|setup|link   Google 로그인 화면으로 보낸다(브라우저가 직접 여는 주소, 302)
// GET    /auth/google/callback               Google이 돌려보내는 주소. 끝나면 / 또는 /settings?tab=account 로 보낸다
//                                            (실패하면 ?google_error=코드, 연결에 성공하면 ?google=linked)
// PUT    /setup/google {client_id,client_secret} → GoogleStatus  (관리자가 아직 없을 때만, 로그인 없이)
// GET    /google · PUT /google {client_id,client_secret} · DELETE /google → GoogleStatus  (Google 로그인 설정)
// DELETE /me/google                          내 계정의 Google 연결 끊기(비밀번호가 있어야 한다)
//
// GET    /brands                             → Brand[]
// POST   /brands  BrandInput                 → Brand
// PATCH  /brands/:id  Partial<BrandInput>    → Brand
// DELETE /brands/:id
//
// POST   /brands/:id/accounts  AccountInput  → AccountSummary   (직접 게시는 mode:'manual', handle에 아이디나 프로필 주소만. 자격 증명은 받지 않는다. 네이버 블로그는 manual만 된다)
// PATCH  /accounts/:id {status:'ok'|'paused'} → AccountSummary
// POST   /accounts/:id/sync                  → AccountSummary   (지금 지표 가져오기. 직접 게시 계정은 지표를 제공하지 않아 400)
// DELETE /accounts/:id
// POST   /bluesky/oauth/start {brand_id, handle?, account_id?} → { url }  (Bluesky 로그인 화면 주소. account_id면 그 계정을 다시 연결)
// GET    /bluesky/oauth/callback             Bluesky가 돌려보내는 주소(로그인 없이). 끝나면 /connections 로 보낸다
//                                            (성공하면 ?bluesky=connected|reconnected|upgraded, 실패하면 ?bluesky_error=코드)
// GET    /bluesky/oauth/client-metadata.json · GET /bluesky/oauth/jwks.json   PUBLIC_URL이 https일 때 Bluesky가 읽어 가는 클라이언트 정보
// 소셜 로그인 네트워크(SocialNetwork: threads·instagram·facebook·linkedin)마다 아래 주소가 있다. {n}은 네트워크 이름.
// POST   /{n}/oauth/start {brand_id, account_id?} → { url }  (로그인 화면 주소. account_id면 그 계정을 다시 연결)
// GET    /{n}/oauth/callback                 네트워크가 돌려보내는 주소. 끝나면 /connections 로 보낸다
//                                            (성공하면 ?{n}=connected|reconnected, 실패하면 ?{n}_error=코드)
// POST   /{n}/deauthorize · POST /{n}/data-deletion   Meta(Threads·Instagram·Facebook)가 보내는 연결 해제·데이터 삭제 알림(signed_request, 로그인 없이)
// GET    /{n} · PUT /{n} {app_id,app_secret} · DELETE /{n} → SocialAppStatus  (관리자: 그 네트워크의 개발자 앱 설정)
//
// GET    /brands/:id/overview?from&to        → BrandOverview
// GET    /accounts/:id/analytics?from&to     → AccountAnalytics
// GET    /brands/:id/posts?from&to&account&sort&kind&q&limit&offset → PostList
//
// GET    /brands/:id/planned?from&to&status  → PlannedPost[]   (from·to는 날짜, 상태는 쉼표로 여러 개)
// POST   /brands/:id/planned  PlannedPostInput → SaveResult
// POST   /brands/:id/planned/validate  PlannedPostInput → ValidationIssue[]
// PATCH  /planned/:id  PlannedPostInput      → SaveResult
// POST   /planned/:id/publish                → PlannedPost     (즉시 게시. 직접 게시 계정은 API 호출 없이 '직접 게시 대기'(manual)가 된다)
// POST   /planned/:id/duplicate              → PlannedPost     (초안으로 복제)
// POST   /targets/:id/manual-done {url?}     → PlannedPost     (직접 게시 대기인 계정을 게시 완료로 표시. url은 그 네트워크의 https 주소만)
// POST   /targets/:id/manual-undo            → PlannedPost     (직접 게시 완료 표시를 되돌려 다시 '직접 게시 대기'로)
// DELETE /planned/:id
// POST   /media  (multipart: file)           → MediaItem       (이미지·영상 올리기, 최대 50MB)
//
// GET    /brands/:id/competitors?network&from&to → CompetitorComparison
// POST   /brands/:id/competitors {network,handle} → Competitor  (직접 게시 네트워크(네이버 블로그)는 공개 지표가 없어 400)
// POST   /competitors/:id/sync               → Competitor
// DELETE /competitors/:id
//
// GET    /brands/:id/inbox?status&account&kind&limit → InboxList  (counts는 limit과 상관없이 전체 개수)
// POST   /inbox/:id/reply {text}             → InboxItem
// POST   /inbox/mark {ids:number[], status}  → { updated: number }
//
// GET    /brands/:id/link-page               → LinkPage | null
// PUT    /brands/:id/link-page  LinkPageInput → LinkPage
// GET    /brands/:id/link-page/stats?from&to → LinkStats
//
// GET    /brands/:id/reports                 → ReportSummary[]
// POST   /brands/:id/reports  ReportInput    → ReportSummary
// GET    /reports/:id                        → ReportData
// DELETE /reports/:id
//
// GET    /ai/status                          → AiStatus
// PUT    /ai/settings {provider, model?}     → AiStatus  (앱 안의 AI로 쓸 제공자 claude|grok와 모델 고르기)
// PUT    /ai/key {provider?, apiKey} · DELETE /ai/key?provider=  → AiStatus  (AI API 키 저장·삭제, provider 기본값 claude)
// POST   /ai/compose  ComposeRequest         → ComposeResult
// POST   /ai/improve  ImproveRequest         → { text: string }
// POST   /ai/insights {brand_id,from,to}     → InsightResult
// POST   /ai/reply {inbox_id}                → { text: string }
//
// GET    /keys                               → ApiKeyRow[]
// POST   /keys {name, scope}                 → ApiKeyRow & { key: string }  (평문 키는 이때 한 번만)
// DELETE /keys/:id
// GET    /mcp-info                           → McpInfo
// GET    /activity?limit                     → ActivityRow[]
//
// 오류 응답은 { error: string } (사람이 읽을 한국어 문장)과 4xx/5xx 상태 코드다.
// 공개 경로: GET /l/:slug (스마트 링크 페이지), GET /l/:slug/go/:itemId, GET /media/:file, POST|GET|DELETE /mcp

import type { Network, PostKind, SocialNetwork } from './networks.ts'
export type { SocialNetwork } from './networks.ts'

export type ID = number
/** 'YYYY-MM-DD' (브랜드 시간대 기준 날짜) */
export type DateStr = string
/** epoch 밀리초 */
export type Millis = number

/** admin: 올림 전체 설정과 사용자 관리. member: 가입한 일반 사용자. 둘 다 자기 브랜드만 본다 */
export type UserRole = 'admin' | 'member'

export interface Me {
  id: ID
  name: string
  email: string
  role: UserRole
  /** 비밀번호로도 로그인할 수 있는지. Google 계정으로 만든 관리자는 비밀번호를 만들기 전까지 false */
  has_password: boolean
  /** 묶은 Google 계정의 이메일. 묶지 않았으면 null */
  google_email: string | null
  /** 임시 비밀번호로 로그인했다. 새 비밀번호를 정하기 전까지 다른 기능을 쓸 수 없다 */
  must_change_password: boolean
  /** 이용약관이 생기기 전에 가입해 아직 동의하지 않은 일반 사용자. 화면이 먼저 동의를 받는다 */
  needs_terms: boolean
}

/** 메일 보안 방식. ssl: 처음부터 TLS(보통 465), starttls: 붙은 뒤 STARTTLS(보통 587) */
export type MailSecurity = 'ssl' | 'starttls'

/** 메일 보내기(SMTP) 설정. 비밀번호는 돌려주지 않는다 */
export interface MailStatus {
  /** 비밀번호를 잊었을 때 임시 비밀번호를 보낼 수 있는지 */
  enabled: boolean
  /** 설정을 어디서 읽었는지(env: SMTP_* 환경 변수) */
  source: 'env' | 'settings' | null
  host: string | null
  port: number | null
  security: MailSecurity | null
  user: string | null
  /** 보내는 사람 주소(비우면 user) */
  from: string | null
  password_set: boolean
  /** 저장한 비밀번호를 풀 수 없다(암호화 열쇠가 바뀌었을 때). 다시 넣어야 한다 */
  password_unreadable: boolean
  /** 마지막으로 보내지 못한 때와 그 이유. 보내는 데 성공하거나 설정을 다시 저장하면 지운다 */
  last_error: { at: number; message: string } | null
}

export interface MailInput {
  host: string
  port: number
  security: MailSecurity
  user: string
  /** 비우면 저장해 둔 비밀번호를 그대로 쓴다 */
  password?: string
  from?: string
}

/** Bluesky 로그인(OAuth)으로 계정을 연결할 수 있는지 */
export interface BlueskyOAuthStatus {
  available: boolean
  /** loopback: 이 PC(localhost)에서 열 때, web: PUBLIC_URL이 https 공개 주소일 때 */
  mode: 'loopback' | 'web' | null
  /** Bluesky가 로그인을 유지해 주는 최대 일수(loopback은 14일). 길면 null */
  session_days: number | null
  /** 쓸 수 없을 때 그 까닭 */
  reason: string
}

/** 소셜 로그인(개발자 앱) 상태. enabled면 계정 연결 화면에서 그 네트워크의 로그인을 쓸 수 있다. */
export interface SocialAppStatus {
  network: SocialNetwork
  enabled: boolean
  /** 자동 게시를 모든 회원에게 열었는지. 닫혀 있으면 회원에게는 직접 게시를 먼저 권한다(앱 심사 전) */
  members_open: boolean
  /** 앱 ID·시크릿이 있는지(https가 아니어도 true일 수 있다) */
  configured: boolean
  source: 'env' | 'settings' | null
  app_id: string | null
  /** 로그인 구성 ID(넣었을 때만). Instagram은 이 값이 있으면 통합 로그인으로 연결한다 */
  config_id: string | null
  /** 구성 ID 칸이 있는 네트워크면 칸 이름과 도움말 */
  config_field: { label: string; hint: string } | null
  /** 개발자 앱에 넣을 주소들(관리자에게만 보인다). 알림 주소는 Meta 네트워크만 있다 */
  redirect_uri: string
  deauthorize_url: string | null
  data_deletion_url: string | null
  /** 받을 권한 */
  scope: string[]
  /** 쓸 수 없을 때 그 까닭 */
  reason: string
}

export interface GoogleStatus {
  /** 클라이언트 ID·보안 비밀번호가 있어 'Google로 로그인'을 쓸 수 있는지 */
  enabled: boolean
  /** 설정을 어디서 읽었는지 */
  source: 'env' | 'settings' | null
  client_id: string | null
  /** Google Cloud의 OAuth 클라이언트에 등록해야 하는 리디렉션 URI */
  redirect_uri: string
}

/** 앱 안의 AI 기능을 맡길 회사. claude = Anthropic, grok = xAI */
export type AiProvider = 'claude' | 'grok'

export interface AiModelOption {
  id: string
  label: string
  note: string
}

export interface AiProviderStatus {
  id: AiProvider
  /** 'Claude' · 'Grok' */
  label: string
  /** 'Anthropic' · 'xAI' */
  vendor: string
  /** 키가 있고 풀 수 있어 바로 쓸 수 있는지 */
  available: boolean
  /** 키를 어디서 읽었는지 */
  source: 'env' | 'settings' | null
  /** 저장한 키를 풀 수 없음(암호화 열쇠가 바뀌었을 때). 키를 다시 넣어야 한다 */
  key_unreadable: boolean
  /** 이 제공자로 쓸 모델 */
  model: string
  model_label: string
  /** 환경 변수로 모델을 정해 화면에서 못 바꾸는지 */
  model_locked: boolean
  /** 화면에서 고를 수 있는 모델 */
  models: AiModelOption[]
  /** 키를 줄 수 있는 환경 변수 이름 */
  key_env: string
  /** 입력칸에 보여 줄 키 모양. 예: 'xai-…' */
  key_example: string
  /** 키를 만드는 곳 */
  console_url: string
}

export interface AiStatus {
  /** 지금 고른 제공자의 키가 있어 AI 기능을 쓸 수 있는지 */
  available: boolean
  /** 지금 쓰는 제공자 */
  provider: AiProvider
  /** 화면 문구에 쓰는 제공자 이름. 예: 'Grok' */
  provider_label: string
  /** OLLIM_AI_PROVIDER 환경 변수로 정해 화면에서 못 바꾸는지 */
  provider_locked: boolean
  /** 지금 제공자의 키를 어디서 읽었는지 */
  source: 'env' | 'settings' | null
  /** 지금 쓰는 모델 ID와 이름 */
  model: string
  model_label: string
  providers: AiProviderStatus[]
}

export interface AppState {
  setupNeeded: boolean
  demo: boolean
  user: Me | null
  /** 체험 모드에서만 로그인 화면에 보여 준다 */
  demoLogin: { email: string; password: string } | null
  /** 로그인·첫 설정 화면의 'Google로 로그인' 버튼과 설정 안내에 쓴다 */
  google: { enabled: boolean; redirect_uri: string }
  ai: AiStatus
  bluesky_oauth: BlueskyOAuthStatus
  /** 네트워크별 소셜 로그인을 쓸 수 있는지(개발자 앱이 등록되고 https 공개 주소일 때) */
  social_login: Record<SocialNetwork, { enabled: boolean; reason: string; members_open: boolean }>
  /** 로그인 화면에 '비밀번호를 잊으셨나요?'를 보여 줄지(메일 설정이 있고 체험 모드가 아닐 때) */
  password_reset: { enabled: boolean; minutes: number }
  /** 비밀값을 잠그는 열쇠를 둔 곳(env: OLLIM_SECRET, dpapi: Windows 계정으로 잠금, file: 평문 파일) */
  key_store: 'env' | 'dpapi' | 'file'
  version: string
  /** 처음 보는 Google 계정으로 가입할 수 있는지(Google 로그인·가입 받기·운영자 정보가 모두 있을 때) */
  signup: { open: boolean }
  /** Google로 처음 들어와 동의 화면에서 가입을 마칠 차례면 그 Google 계정 정보 */
  pending_signup: { email: string; name: string } | null
}

/** 가입 마치기. 세 동의는 모두 꼭 true여야 한다 */
export interface SignupInput {
  name: string
  /** 이용약관에 동의 */
  agree_terms: boolean
  /** 개인정보 수집·이용(개인정보처리방침)에 동의 */
  agree_privacy: boolean
  /** 만 14세 이상 */
  agree_age: boolean
}

/** 관리자가 정하는 가입 설정 */
export interface SignupSettingsInput {
  /** 처음 보는 Google 계정의 가입을 받는지 */
  open: boolean
  /** 개인정보처리방침에 적을 운영자(개인정보 보호책임자) 이름과 문의 이메일 */
  operator_name: string
  operator_email: string
  /** 일반 사용자 한 명이 만들 수 있는 브랜드 수 */
  brand_limit: number
  /** 일반 사용자 한 명이 올릴 수 있는 사진·영상 용량(MB) */
  storage_mb: number
}

export interface SignupSettings extends SignupSettingsInput {
  /** 실제로 가입을 받는 중인지(open이어도 Google 로그인이나 운영자 정보가 없으면 받지 않는다) */
  active: boolean
  /** 가입을 받으려면 더 해야 할 일 */
  missing: string[]
  google_enabled: boolean
  privacy_version: string
  privacy_url: string
}

/** 관리자 화면의 사용자 목록. 브랜드 안의 내용(게시물·지표 등)은 넣지 않는다 */
export interface AdminUser {
  id: ID
  name: string
  email: string
  role: UserRole
  created_at: Millis
  last_login_at: Millis | null
  disabled_at: Millis | null
  privacy_agreed_at: Millis | null
  google: boolean
  brands: number
  storage_bytes: number
}

// ─ 브랜드·계정 ─

export interface BrandInput {
  name: string
  color: string
  timezone: string
  description: string
  /** AI가 글을 쓸 때 따르는 말투·금칙어 같은 브랜드 가이드 */
  voice: string
}

export interface Brand extends BrandInput {
  id: ID
  created_at: Millis
  accounts: AccountSummary[]
}

/**
 * demo = 체험용 가상 계정, live = 공식 API로 연결한 실제 계정,
 * manual = 직접 게시 계정. 자격 증명을 받지 않고, 올림은 글을 준비만 하며 올리는 일은 사용자가 직접 한다(Bluesky 말고 모든 네트워크).
 */
export type AccountMode = 'demo' | 'live' | 'manual'
export type AccountStatus = 'ok' | 'error' | 'paused'

export interface AccountSummary {
  id: ID
  brand_id: ID
  network: Network
  mode: AccountMode
  handle: string
  display_name: string
  avatar_url: string
  status: AccountStatus
  status_message: string
  followers: number
  last_synced_at: Millis | null
  /** 데모 계정은 실제로 없는 주소일 수 있다 */
  profile_url: string
  /** 실제 계정의 로그인 방식(oauth: Bluesky·Threads 로그인, password: Bluesky 앱 비밀번호). 데모 계정은 null */
  auth: 'oauth' | 'password' | null
  /** 로그인이 끝나는 때(Bluesky 로그인을 이 PC에서 연결했을 때만). 모르면 null */
  auth_expires_at: Millis | null
}

export interface AccountInput {
  network: Network
  mode: AccountMode
  handle: string
  display_name?: string
  /** live 연결에 쓰는 비밀값. Bluesky는 { appPassword, service? }. manual은 받지 않는다 */
  credentials?: Record<string, string>
}

// ─ 분석 ─

export interface Range {
  from: DateStr
  to: DateStr
}

export interface Kpis {
  /** 기간 마지막 날 팔로워 */
  followers: number
  /** 기간 첫날 직전 팔로워 */
  followers_start: number
  net_followers: number
  /** 네트워크가 제공하지 않으면 null */
  impressions: number | null
  reach: number | null
  /** 좋아요 + 댓글 + 공유 + 저장 */
  engagement: number
  /** 게시물별 참여율(참여 ÷ 도달, 도달이 없으면 ÷ 팔로워)의 평균, % */
  engagement_rate: number
  posts: number
  avg_engagement: number
  likes: number
  comments: number
  shares: number
  saves: number
  video_views: number
  clicks: number
}

export interface KpiSet {
  current: Kpis
  previous: Kpis
}

export interface Point {
  date: DateStr
  value: number
}

export interface AccountOverview {
  account: AccountSummary
  kpis: KpiSet
  /** 기간 동안의 일별 팔로워(스파크라인용) */
  followers: Point[]
}

export interface BrandOverview {
  range: Range
  previous: Range
  totals: KpiSet
  accounts: AccountOverview[]
  /** 브랜드 전체 일별 참여 합계 */
  engagement: Point[]
  /** 다가오는 예약 게시물(최대 5개). 직접 게시 대기(manual) 글이 있으면 앞에 온다 */
  upcoming: PlannedPost[]
  /** 기간 중 참여가 가장 많은 게시물(최대 5개) */
  top_posts: NetworkPost[]
  inbox_new: number
}

export interface BestTimes {
  timezone: string
  /** [요일 0=월 … 6=일][시 0…23] 0~1로 정규화한 점수 */
  grid: number[][]
  /** 같은 칸의 근거 게시물 수 */
  counts: number[][]
  /** 점수가 높은 칸(최대 5개) */
  top: { weekday: number; hour: number; score: number; posts: number }[]
  based_on_posts: number
  /** history = 내 게시물 기록만, blended = 기록 + 네트워크 일반 경향, default = 기록이 거의 없어 일반 경향만 */
  method: 'history' | 'blended' | 'default'
}

export interface HashtagStat {
  tag: string
  posts: number
  avg_engagement: number
  avg_engagement_rate: number
}

export interface KindStat {
  kind: PostKind
  posts: number
  avg_engagement: number
  avg_engagement_rate: number
  avg_reach: number | null
}

export interface AccountAnalytics {
  account: AccountSummary
  range: Range
  previous: Range
  kpis: KpiSet
  series: {
    followers: Point[]
    net_followers: Point[]
    impressions: Point[] | null
    reach: Point[] | null
    engagement: Point[]
    posts: Point[]
  }
  by_kind: KindStat[]
  best_times: BestTimes
  hashtags: HashtagStat[]
}

export interface NetworkPost {
  id: ID
  account_id: ID
  network: Network
  handle: string
  external_id: string
  url: string
  text: string
  kind: PostKind
  thumbnail: string
  published_at: Millis
  likes: number
  comments: number
  shares: number
  saves: number
  impressions: number | null
  reach: number | null
  video_views: number | null
  clicks: number
  engagement: number
  engagement_rate: number
  /** 올림 플래너에서 예약해 올린 글인지 */
  from_planner: boolean
}

export type PostSort = 'recent' | 'engagement' | 'engagement_rate' | 'reach' | 'impressions' | 'likes' | 'comments' | 'shares'

export interface PostList {
  total: number
  items: NetworkPost[]
}

// ─ 플래너 ─

/**
 * 게시물 전체 상태. manual = 직접 게시를 기다리는 계정이 남아 있고 실패한 계정은 없음.
 * 실패한 계정이 있으면 직접 게시 대기가 남아 있어도 partial·failed가 앞선다(다시 시도가 먼저 보이게).
 */
export type PlannedStatus = 'draft' | 'scheduled' | 'publishing' | 'manual' | 'published' | 'partial' | 'failed'
/** 계정별 상태. manual = 직접 게시 대기(사용자가 복사해 붙여넣고 발행한 뒤 '게시 완료'를 눌러야 published가 된다) */
export type TargetStatus = 'pending' | 'publishing' | 'manual' | 'published' | 'failed'

export interface MediaItem {
  /** 올림 서버 주소(/media/…) 또는 외부 URL */
  url: string
  kind: 'image' | 'video'
  alt: string
  name?: string
}

export interface PostTarget {
  id: ID
  account_id: ID
  network: Network
  handle: string
  /** 이 계정에만 쓸 문구. null이면 공통 문구 */
  text_override: string | null
  status: TargetStatus
  error: string
  url: string
  published_at: Millis | null
  attempts: number
}

export interface PlannedPost {
  id: ID
  brand_id: ID
  text: string
  media: MediaItem[]
  link: string
  status: PlannedStatus
  scheduled_at: Millis | null
  published_at: Millis | null
  source: 'web' | 'mcp' | 'ai'
  note: string
  labels: string[]
  created_at: Millis
  updated_at: Millis
  targets: PostTarget[]
}

export interface PlannedPostInput {
  text: string
  media: MediaItem[]
  link?: string
  account_ids: ID[]
  /** account_id(문자열 키) → 그 계정에만 쓸 문구 */
  overrides?: Record<string, string>
  scheduled_at: Millis | null
  /** scheduled는 scheduled_at이 꼭 있어야 한다 */
  status: 'draft' | 'scheduled'
  note?: string
  labels?: string[]
}

export interface ValidationIssue {
  account_id: ID | null
  level: 'error' | 'warning'
  message: string
}

export interface SaveResult {
  post: PlannedPost
  warnings: ValidationIssue[]
}

// ─ 경쟁사 ─

export interface Competitor {
  id: ID
  brand_id: ID
  network: Network
  handle: string
  display_name: string
  avatar_url: string
  mode: AccountMode
  status: 'ok' | 'error'
  status_message: string
  last_synced_at: Millis | null
  profile_url: string
}

export interface CompetitorRow {
  kind: 'mine' | 'competitor'
  /** kind가 mine이면 계정 id, competitor면 경쟁사 id */
  id: ID
  network: Network
  handle: string
  display_name: string
  avatar_url: string
  followers: number
  net_followers: number
  /** 기간 팔로워 증가율 % */
  growth_rate: number
  posts: number
  posts_per_week: number
  avg_engagement: number
  /** 게시물당 참여 ÷ 팔로워, % */
  engagement_rate: number
  followers_series: Point[]
}

export interface CompetitorPost {
  id: ID
  competitor_id: ID
  handle: string
  url: string
  text: string
  kind: PostKind
  published_at: Millis
  likes: number
  comments: number
  shares: number
  engagement: number
}

export interface CompetitorComparison {
  network: Network
  /** 이 브랜드에서 비교할 수 있는 네트워크(내 계정이나 경쟁사가 있는 곳) */
  networks: Network[]
  range: Range
  rows: CompetitorRow[]
  competitors: Competitor[]
  top_posts: CompetitorPost[]
}

// ─ 인박스 ─

export type InboxKind = 'comment' | 'mention' | 'reply' | 'message'
export type InboxStatus = 'new' | 'read' | 'replied' | 'archived'

export interface InboxItem {
  id: ID
  account_id: ID
  network: Network
  handle: string
  kind: InboxKind
  author_handle: string
  author_name: string
  author_avatar: string
  text: string
  post_url: string
  post_excerpt: string
  received_at: Millis
  status: InboxStatus
  reply_text: string
  replied_at: Millis | null
  sentiment: 'positive' | 'neutral' | 'negative' | 'question' | ''
  /** 이 네트워크에서 올림이 답장을 보낼 수 있는지(데모 계정은 기록만 남는다) */
  can_reply: boolean
}

export interface InboxList {
  counts: Record<InboxStatus, number>
  items: InboxItem[]
}

// ─ 스마트 링크(링크 인 바이오) ─

export interface LinkItem {
  id: ID
  label: string
  url: string
  position: number
  active: boolean
  clicks: number
}

export interface LinkPageInput {
  slug: string
  title: string
  bio: string
  avatar_url: string
  theme: 'light' | 'dark' | 'brand'
  items: { id?: ID; label: string; url: string; active: boolean }[]
}

export interface LinkPage {
  id: ID
  brand_id: ID
  slug: string
  title: string
  bio: string
  avatar_url: string
  theme: 'light' | 'dark' | 'brand'
  items: LinkItem[]
  /** 절대 주소(예: http://localhost:4300/l/slug) */
  public_url: string
  views: number
}

export interface LinkStats {
  range: Range
  views: Point[]
  clicks: Point[]
  total_views: number
  total_clicks: number
  /** 클릭 ÷ 조회, % */
  ctr: number
  items: { id: ID; label: string; clicks: number }[]
}

// ─ 리포트 ─

export interface ReportInput {
  title: string
  from: DateStr
  to: DateStr
  account_ids: ID[]
  /** 앱 안의 AI(Claude 또는 Grok)로 요약을 붙일지 */
  ai_summary: boolean
}

export interface ReportSummary {
  id: ID
  brand_id: ID
  title: string
  from: DateStr
  to: DateStr
  account_ids: ID[]
  created_at: Millis
  created_by: string
  has_ai: boolean
}

export interface Insight {
  title: string
  detail: string
  kind: 'good' | 'warning' | 'idea'
}

/** 리포트를 만든 순간의 데이터를 그대로 담아 둔다(나중에 열어도 숫자가 바뀌지 않는다). */
export interface ReportData {
  report: ReportSummary
  brand: { id: ID; name: string; color: string; timezone: string }
  overview: { range: Range; previous: Range; totals: KpiSet; accounts: AccountOverview[]; engagement: Point[] }
  accounts: AccountAnalytics[]
  top_posts: NetworkPost[]
  ai_summary: Insight[] | null
}

// ─ AI ─

export interface ComposeRequest {
  brand_id: ID
  /** 무엇에 대해 쓸지 */
  brief: string
  account_ids: ID[]
  tone?: string
  include_hashtags?: boolean
}

export interface ComposeResult {
  drafts: { account_id: ID; network: Network; text: string }[]
  note: string
}

export interface ImproveRequest {
  brand_id: ID
  text: string
  network?: Network
  /** 예: "더 짧게", "친근하게", "해시태그 추가" */
  instruction: string
}

export interface InsightResult {
  insights: Insight[]
  generated_at: Millis
}

// ─ API 키·MCP ─

export interface ApiKeyRow {
  id: ID
  name: string
  /** 키 앞부분(식별용) */
  prefix: string
  scope: 'read' | 'write'
  created_at: Millis
  last_used_at: Millis | null
}

export interface ActivityRow {
  id: ID
  at: Millis
  /** 예: '사용자', 'MCP · Claude Desktop', '예약 게시', 'AI' */
  actor: string
  action: string
  detail: string
  brand_id: ID | null
}

export interface McpInfo {
  /** Streamable HTTP 주소(예: http://localhost:4300/mcp) */
  http_url: string
  /** stdio 실행 명령(node)과 인수. 이 PC에서만 쓰는 방식이라 관리자에게만 알려 준다(그 밖에는 null) */
  stdio_command: string | null
  stdio_args: string[]
  project_dir: string | null
  demo: boolean
  tools: { name: string; title: string; scope: 'read' | 'write' }[]
}
