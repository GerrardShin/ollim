import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { secureHeaders } from 'hono/secure-headers'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { AI_PROVIDERS, AI_PROVIDER_IDS, aiStatus, compose, improve, insights, removeAiKey, saveAiChoice, saveAiKey, suggestReply } from './ai.ts'
import { accountAnalytics, brandOverview, competitorComparison, linkStats, listPosts, resolveRange } from './analytics.ts'
import {
  SESSION_COOKIE, SESSION_DAYS, assertActive, callerFromApiKey, checkLoginAllowed, clearLoginFailures, createApiKey, createSession, endSession,
  hashPassword, listApiKeys, recordLoginFailure, revokeApiKey, sessionUser, touchLogin, verifyPassword,
} from './auth.ts'
import { blueskyClientMetadata, blueskyJwks, blueskyOAuthStatus, finishBlueskyOAuth, pruneBlueskySessions, startBlueskyOAuth } from './bluesky-oauth.ts'
import {
  deauthorizeSocialUser, deleteSocialUserData, finishSocialOAuth, readSignedRequest, removeSocialConfig, revokeSocialAccount, saveSocialConfig, setSocialMembersOpen, socialProviders, socialStatus,
  startSocialOAuth,
} from './social-oauth.ts'
import { createBrand, deleteBrand, updateBrand } from './brands.ts'
import { PROJECT_DIR } from './context.ts'
import { DEMO_LOGIN } from './demo.ts'
import { AppError, getAccount, getBrand, getCompetitor, listBrands, logActivity, toId } from './domain.ts'
import type { Ctx } from './domain.ts'
import {
  GOOGLE_COOKIE_PATH, GOOGLE_PURPOSES, GOOGLE_STATE_COOKIE, GoogleFlowError, finishGoogle, googleRedirectUri, googleStatus, removeGoogleConfig,
  saveGoogleConfig, startGoogle, unlinkGoogle,
} from './google.ts'
import type { GooglePurpose } from './google.ts'
import { inboxBrandId, listInbox, markInbox, replyInbox } from './inbox.ts'
import { followLink, getLinkPage, linkPageId, renderPublicPage, saveLinkPage } from './linkpage.ts'
import { mailStatus, removeMailConfig, saveMailConfig, sendTestMail } from './mailer.ts'
import { handleMcpHttp } from './mcp.ts'
import { MAX_UPLOAD, MEDIA_FILE, mimeOfFile, saveUpload } from './media.ts'
import { RESET_MINUTES, consumeTempPassword, passwordResetEnabled, requestPasswordReset } from './password-reset.ts'
import { privacyHtml } from './privacy.ts'
import { guidePage, introPage } from './site.ts'
import type { SiteInfo } from './site.ts'
import { termsHtml } from './terms.ts'
import { NETWORK_IDS, POST_KINDS, isNetwork } from './networks.ts'
import type { PostKind } from './networks.ts'
import {
  deletePlanned, duplicatePlanned, getPlanned, listPlanned, markManualDone, parseStatuses, publishNow, savePlanned, undoManualDone, upcomingPosts, validatePlanned,
} from './planner.ts'
import { createReport, deleteReport, getReport, listReports, reportBrandId } from './reports.ts'
import { addAccount, addCompetitor, removeAccount, removeCompetitor, setAccountStatus, syncAccount, syncCompetitor } from './sync.ts'
import { isDateStr } from './time.ts'
import { TOOLS } from './tools.ts'
import type { ActivityRow, AppState, McpInfo, Me, PostSort } from './types.ts'
import {
  cancelPendingSignup, completeSignup, deleteMe, deleteUserByAdmin, listUsers, operatorInfo, pendingSignup, saveSignupSettings, setUserDisabled,
  signupActive, signupSettings, acceptTerms, memberLimits,
} from './users.ts'
import { runAs } from './viewer.ts'
import type { Viewer } from './viewer.ts'

/** 가입 대기 쿠키(Google로 처음 온 사람이 동의 화면에서 가입을 마칠 때까지, 30분) */
const SIGNUP_COOKIE = 'ollim_signup'

z.config(z.locales.ko())

type Env = { Variables: { user: Me } }

const ID = z.number().int().positive()

const Schemas = {
  setup: z.object({ name: z.string().trim().min(1).max(40), email: z.email().max(120), password: z.string().min(8).max(200) }),
  login: z.object({ email: z.string().trim().max(120), password: z.string().max(200) }),
  password: z.object({ current: z.string().max(200), next: z.string().min(8).max(200) }),
  passwordReset: z.object({ email: z.string().trim().max(120) }),
  mail: z.object({
    host: z.string().trim().min(1).max(253), port: z.number().int().min(1).max(65535), security: z.enum(['ssl', 'starttls']),
    user: z.string().trim().max(200), password: z.string().max(300).optional(), from: z.string().trim().max(200).optional(),
  }),
  brand: z.object({
    name: z.string().max(40), color: z.string().max(7), timezone: z.string().max(60), description: z.string().max(500), voice: z.string().max(2000),
  }).partial(),
  account: z.object({
    network: z.enum(NETWORK_IDS), mode: z.enum(['demo', 'live', 'manual']), handle: z.string().max(120), display_name: z.string().max(60).optional(),
    credentials: z.record(z.string(), z.string().max(500)).optional(),
  }),
  accountPatch: z.object({ status: z.enum(['ok', 'paused']) }),
  blueskyOAuth: z.object({ brand_id: ID, handle: z.string().max(120).optional(), account_id: ID.optional() }),
  socialOAuth: z.object({ brand_id: ID, account_id: ID.optional() }),
  socialApp: z.object({ app_id: z.string().max(100), app_secret: z.string().max(200), config_id: z.string().max(100).optional() }),
  planned: z.object({
    text: z.string().max(70_000),
    media: z.array(z.object({ url: z.string().max(2000), kind: z.enum(['image', 'video']), alt: z.string().max(1000).default(''), name: z.string().max(200).optional() })).max(10),
    link: z.string().max(2000).optional(),
    account_ids: z.array(ID).max(50),
    overrides: z.record(z.string(), z.string().max(70_000)).optional(),
    scheduled_at: z.number().nullable(),
    status: z.enum(['draft', 'scheduled']),
    note: z.string().max(2000).optional(),
    labels: z.array(z.string().max(30)).max(10).optional(),
  }),
  competitor: z.object({ network: z.enum(NETWORK_IDS), handle: z.string().max(120) }),
  manualDone: z.object({ url: z.string().max(2000).optional() }),
  reply: z.object({ text: z.string().max(5000) }),
  mark: z.object({ ids: z.array(ID).max(500), status: z.enum(['new', 'read', 'archived']) }),
  linkPage: z.object({
    slug: z.string().max(60), title: z.string().max(80), bio: z.string().max(300), avatar_url: z.string().max(2000), theme: z.enum(['light', 'dark', 'brand']),
    items: z.array(z.object({ id: ID.optional(), label: z.string().max(80), url: z.string().max(2000), active: z.boolean() })).max(30),
  }),
  report: z.object({ title: z.string().max(80), from: z.string(), to: z.string(), account_ids: z.array(ID).max(50), ai_summary: z.boolean() }),
  aiKey: z.object({ apiKey: z.string().max(300), provider: z.enum(AI_PROVIDER_IDS).default('claude') }),
  aiChoice: z.object({ provider: z.enum(AI_PROVIDER_IDS), model: z.string().max(100).optional() }),
  google: z.object({ client_id: z.string().max(300), client_secret: z.string().max(300) }),
  compose: z.object({ brand_id: ID, brief: z.string().max(3000), account_ids: z.array(ID).max(20), tone: z.string().max(100).optional(), include_hashtags: z.boolean().optional() }),
  improve: z.object({ brand_id: ID, text: z.string().max(10_000), network: z.enum(NETWORK_IDS).optional(), instruction: z.string().max(500) }),
  insights: z.object({ brand_id: ID, from: z.string().optional(), to: z.string().optional() }),
  aiReply: z.object({ inbox_id: ID }),
  apiKey: z.object({ name: z.string().trim().min(1).max(40), scope: z.enum(['read', 'write']) }),
  signup: z.object({ name: z.string().max(40), agree_terms: z.boolean(), agree_privacy: z.boolean(), agree_age: z.boolean() }),
  membersOpen: z.object({ open: z.boolean() }),
  signupSettings: z.object({
    open: z.boolean(), operator_name: z.string().max(60), operator_email: z.string().max(120),
    brand_limit: z.number().int(), storage_mb: z.number().int(),
  }),
  deleteMe: z.object({ confirm: z.string().max(200) }),
}

async function readBody<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw new AppError(400, '요청 본문이 올바른 JSON이 아닙니다.')
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const detail = parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join('.') || '입력'}: ${issue.message}`).join(', ')
    throw new AppError(400, `입력값을 확인해 주세요. ${detail}`)
  }
  return parsed.data
}

const SORTS: PostSort[] = ['recent', 'engagement', 'engagement_rate', 'reach', 'impressions', 'likes', 'comments', 'shares']

export function createApp(ctx: Ctx, options: { secureCookie: boolean }) {
  const app = new Hono<Env>()

  app.onError((error, c) => {
    if (error instanceof AppError) return c.json({ error: error.message }, error.status as ContentfulStatusCode)
    console.error(error)
    return c.json({ error: '서버에서 오류가 났습니다. 잠시 뒤에 다시 시도해 주세요.' }, 500)
  })

  // PUBLIC_URL이 https면 http로 들어온 요청은 https로 보낸다. Cloudflare 같은 프록시가 붙이는 X-Forwarded-Proto로 판단한다
  // (서버는 이 PC에서만 들으므로 이 헤더는 이 PC의 프록시만 붙일 수 있다). 비밀번호 같은 값이 암호화 없이 오가지 않게
  // 화면은 https 주소로 옮기고, 상태를 바꾸는 요청은 받지 않는다. 옮길 주소는 요청의 Host가 아니라 PUBLIC_URL로 만든다.
  if (ctx.baseUrl.startsWith('https://')) {
    app.use('*', async (c, next) => {
      if (c.req.header('x-forwarded-proto') !== 'http') return next()
      const url = new URL(c.req.url)
      if (c.req.method === 'GET' || c.req.method === 'HEAD') return c.redirect(`${ctx.baseUrl}${url.pathname}${url.search}`, 301)
      return c.json({ error: 'https 주소로 접속해 주세요.' }, 403)
    })
  }

  app.use('*', secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      mediaSrc: ["'self'", 'blob:'],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
    referrerPolicy: 'strict-origin-when-cross-origin',
  }))

  // ───────────── 공개 경로 ─────────────

  app.get('/l/:slug', (c) => {
    const html = renderPublicPage(ctx, c.req.param('slug'), c.req.header('user-agent') ?? '')
    return html ? c.html(html) : c.html('<!doctype html><meta charset="utf-8"><title>없는 페이지</title><p style="font-family:sans-serif;text-align:center;margin-top:20vh">없는 페이지입니다.</p>', 404)
  })

  app.get('/l/:slug/go/:item', (c) => {
    const item = Number(c.req.param('item'))
    const target = Number.isSafeInteger(item) ? followLink(ctx, c.req.param('slug'), item, c.req.header('user-agent') ?? '') : null
    return target ? c.redirect(target, 302) : c.text('없는 링크입니다.', 404)
  })

  app.get('/media/:file', async (c) => {
    const file = c.req.param('file')
    if (!MEDIA_FILE.test(file)) return c.notFound()
    const path = join(ctx.mediaDir, file)
    const info = await stat(path).catch(() => null)
    if (!info) return c.notFound()
    return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, {
      headers: {
        'content-type': mimeOfFile(file),
        'content-length': String(info.size),
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  // 로그인 없이 누구나 볼 수 있는 페이지: 소개, 사용 방법, 이용약관, 개인정보처리방침(뒤의 둘은 가입할 때 동의를 받는다).
  const siteInfo = (): SiteInfo => ({
    baseUrl: ctx.baseUrl,
    operator: operatorInfo(ctx),
    auto: ['bluesky', ...socialProviders().filter((p) => {
      const status = socialStatus(ctx, p)
      return status.enabled && status.members_open
    }).map((p) => p.network)],
    limits: memberLimits(ctx),
    signup: signupActive(ctx, googleStatus(ctx).enabled),
  })
  app.get('/privacy', (c) => c.html(privacyHtml(siteInfo())))
  app.get('/terms', (c) => c.html(termsHtml(siteInfo())))
  app.get('/guide', (c) => c.html(guidePage(siteInfo())))
  // 첫 주소(/)는 가입을 받는 동안에만, 로그인하지 않은 사람에게 소개 페이지를 보여 준다. 로그인 쿠키가 있거나
  // 가입·로그인에서 돌아온 주소(?signup=1 등)면 앱 화면으로 넘긴다. 혼자 쓰는 올림은 예전처럼 바로 로그인 화면이다.
  app.get('/', async (c, next) => {
    if (getCookie(c, SESSION_COOKIE) || new URL(c.req.url).search) return next()
    const site = siteInfo()
    if (!site.signup) return next()
    c.header('cache-control', 'private, no-cache')
    c.header('vary', 'Cookie')
    return c.html(introPage(site))
  })

  // MCP(Streamable HTTP). 'Authorization: Bearer <API 키>'가 필요하다. 도구는 키를 만든 사용자로 실행한다.
  app.all('/mcp', async (c) => {
    const caller = callerFromApiKey(ctx.db, c.req.header('authorization'))
    if (!caller) {
      return c.json(
        { jsonrpc: '2.0', error: { code: -32001, message: '올림 API 키가 필요합니다. 웹 화면의 AI · MCP 메뉴에서 키를 만들어 Authorization: Bearer <키> 로 보내 주세요.' }, id: null },
        401,
        { 'www-authenticate': 'Bearer realm="ollim"' },
      )
    }
    return handleMcpHttp(ctx, c.req.raw, caller)
  })

  // Meta(Threads·Instagram·Facebook)가 보내는 연결 해제·데이터 삭제 알림. 로그인 쿠키·우리 화면 헤더가 없으므로 API 검사보다 먼저 둔다.
  // 본문의 signed_request를 그 네트워크의 앱 시크릿으로 확인한 것만 받는다.
  const metaLimit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: '요청이 너무 큽니다.' }, 413) })
  for (const provider of socialProviders().filter((p) => p.metaCallbacks)) {
    const signedUser = async (c: Context) => {
      const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
      return readSignedRequest(ctx, provider, typeof body.signed_request === 'string' ? body.signed_request : null)
    }
    app.post(`/api/${provider.network}/deauthorize`, metaLimit, async (c) => {
      const userId = await signedUser(c)
      if (!userId) return c.json({ error: '서명이 맞지 않습니다.' }, 400)
      deauthorizeSocialUser(ctx, provider, userId)
      return c.json({ ok: true })
    })
    app.post(`/api/${provider.network}/data-deletion`, metaLimit, async (c) => {
      const userId = await signedUser(c)
      if (!userId) return c.json({ error: '서명이 맞지 않습니다.' }, 400)
      return c.json(deleteSocialUserData(ctx, provider, userId))
    })
  }

  // ───────────── API ─────────────

  const api = new Hono<Env>()

  api.use('*', async (c, next) => {
    // 상태를 바꾸는 요청은 우리 화면만 붙이는 헤더가 있어야 한다(다른 사이트가 몰래 보내는 요청을 막는다).
    if (c.req.method !== 'GET' && c.req.header('x-requested-with') !== 'ollim') throw new AppError(403, '허용되지 않은 요청입니다.')
    await next()
    c.header('cache-control', 'no-store')
  })

  const hasUsers = () => !!ctx.db.get('SELECT 1 FROM users LIMIT 1')
  const startSession = (c: Context, userId: number, mustChange = false) => {
    setCookie(c, SESSION_COOKIE, createSession(ctx.db, userId, mustChange), {
      httpOnly: true, sameSite: 'Lax', secure: options.secureCookie, path: '/', maxAge: SESSION_DAYS * 86_400,
    })
    touchLogin(ctx.db, userId)
  }
  const googleOn = () => googleStatus(ctx).enabled
  const viewerOf = (user: Me): Viewer => ({ id: user.id, name: user.name, role: user.role })

  api.get('/state', (c) => {
    const user = sessionUser(ctx.db, getCookie(c, SESSION_COOKIE))
    const pending = user ? null : pendingSignup(ctx, getCookie(c, SIGNUP_COOKIE))
    return c.json<AppState>({
      setupNeeded: !hasUsers(),
      demo: ctx.demo,
      user,
      demoLogin: ctx.demo ? DEMO_LOGIN : null,
      google: { enabled: googleOn(), redirect_uri: googleRedirectUri(ctx) },
      ai: aiStatus(ctx, user ? viewerOf(user) : null),
      bluesky_oauth: blueskyOAuthStatus(ctx),
      social_login: Object.fromEntries(socialProviders().map((p) => {
        const { enabled, reason, members_open } = socialStatus(ctx, p)
        return [p.network, { enabled, reason, members_open }]
      })) as AppState['social_login'],
      password_reset: { enabled: passwordResetEnabled(ctx), minutes: RESET_MINUTES },
      key_store: ctx.secrets.store,
      version: ctx.version,
      signup: { open: signupActive(ctx, googleOn()) },
      pending_signup: pending ? { email: pending.email, name: pending.name } : null,
    })
  })

  api.post('/setup', async (c) => {
    const body = await readBody(c, Schemas.setup)
    if (hasUsers()) throw new AppError(409, '이미 관리자 계정이 있습니다. 로그인해 주세요.')
    const hash = await hashPassword(body.password)
    const id = ctx.db.tx(() => {
      if (hasUsers()) throw new AppError(409, '이미 관리자 계정이 있습니다. 로그인해 주세요.')
      const created = ctx.db.run(
        "INSERT INTO users (email, name, pw_hash, created_at, role) VALUES (?, ?, ?, ?, 'admin')",
        body.email.toLowerCase(), body.name, hash, Date.now(),
      ).lastId
      // 관리자를 만들기 전에 있던(주인이 없는) 브랜드는 첫 관리자의 것으로 한다.
      ctx.db.run('UPDATE brands SET owner_id = ? WHERE owner_id IS NULL', created)
      return created
    })
    startSession(c, id)
    logActivity(ctx, body.name, '관리자 계정 만들기', body.email)
    return c.json({ ok: true })
  })

  api.post('/login', async (c) => {
    const body = await readBody(c, Schemas.login)
    const key = `login:${body.email.toLowerCase()}`
    checkLoginAllowed(ctx.db, key)
    const user = ctx.db.get<{ id: number; name: string; pw_hash: string }>('SELECT id, name, pw_hash FROM users WHERE email = ?', body.email)
    const byPassword = Boolean(user) && (await verifyPassword(body.password, user!.pw_hash))
    // 지금 비밀번호가 아니면 메일로 보낸 임시 비밀번호인지 본다(맞으면 그 자리에서 지워 한 번만 쓰게 한다).
    const byTemp = !byPassword && Boolean(user) && (await consumeTempPassword(ctx, user!.id, body.password))
    if (!user || (!byPassword && !byTemp)) {
      recordLoginFailure(ctx.db, key)
      throw new AppError(401, '이메일이나 비밀번호가 맞지 않습니다.')
    }
    clearLoginFailures(ctx.db, key)
    assertActive(ctx.db, user.id)
    startSession(c, user.id, byTemp)
    if (byTemp) logActivity(ctx, user.name, '임시 비밀번호로 로그인', '새 비밀번호를 정해야 함')
    return c.json({ ok: true, must_change_password: byTemp })
  })

  // 비밀번호를 잊었을 때. 가입 여부와 상관없이 같은 답을 바로 돌려주고, 메일은 그 뒤에 따로 보낸다.
  api.post('/password-reset', async (c) => {
    const body = await readBody(c, Schemas.passwordReset)
    void requestPasswordReset(ctx, body.email, { ip: c.req.header('cf-connecting-ip') })
    return c.json({ ok: true })
  })

  api.post('/signup', async (c) => {
    const body = await readBody(c, Schemas.signup)
    const userId = completeSignup(ctx, getCookie(c, SIGNUP_COOKIE), body, googleOn())
    deleteCookie(c, SIGNUP_COOKIE, { path: '/api' })
    startSession(c, userId)
    return c.json({ ok: true })
  })
  api.post('/signup/cancel', (c) => {
    cancelPendingSignup(ctx, getCookie(c, SIGNUP_COOKIE))
    deleteCookie(c, SIGNUP_COOKIE, { path: '/api' })
    return c.json({ ok: true })
  })

  api.post('/logout', (c) => {
    endSession(ctx.db, getCookie(c, SESSION_COOKIE))
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  // ───────────── Google 로그인 ─────────────
  // 브라우저가 직접 이동해 오는 GET 주소라 JSON 대신 다른 화면 주소로 보낸다(302).

  const googleBack = (purpose: GooglePurpose, query: string) => (purpose === 'link' ? `/settings?tab=account&${query}` : `/?${query}`)

  // 첫 관리자를 Google로 만들 수 있도록, 관리자가 아직 없을 때만 로그인 없이 설정을 받는다(첫 설정은 이 PC에서만 열린다).
  api.put('/setup/google', async (c) => {
    const body = await readBody(c, Schemas.google)
    if (hasUsers()) throw new AppError(409, '이미 관리자 계정이 있습니다. 로그인한 뒤 설정 > 내 계정에서 바꿔 주세요.')
    return c.json(saveGoogleConfig(ctx, body, '첫 설정'))
  })

  api.get('/auth/google/start', (c) => {
    const asked = c.req.query('purpose') as GooglePurpose | undefined
    const purpose: GooglePurpose = asked && GOOGLE_PURPOSES.includes(asked) ? asked : 'login'
    // state 쿠키가 리디렉션 URI와 같은 주소에 붙어야 하므로, 다른 주소(예: 127.0.0.1)로 들어왔으면 PUBLIC_URL 쪽으로 한 번 옮긴다.
    if (new URL(c.req.url).host !== new URL(ctx.baseUrl).host && !c.req.query('moved')) {
      return c.redirect(`${ctx.baseUrl}/api/auth/google/start?purpose=${purpose}&moved=1`, 302)
    }
    const user = sessionUser(ctx.db, getCookie(c, SESSION_COOKIE))
    if (purpose === 'setup' && hasUsers()) return c.redirect(googleBack('setup', 'google_error=setup_done'), 302)
    if (purpose === 'login' && user) return c.redirect('/', 302)
    if (purpose === 'link' && !user) return c.redirect(googleBack('login', 'google_error=session'), 302)
    try {
      const { url, state } = startGoogle(ctx, purpose, user?.id ?? null)
      setCookie(c, GOOGLE_STATE_COOKIE, state, { httpOnly: true, sameSite: 'Lax', secure: options.secureCookie, path: GOOGLE_COOKIE_PATH, maxAge: 600 })
      return c.redirect(url, 302)
    } catch (error) {
      if (error instanceof GoogleFlowError) return c.redirect(googleBack(purpose, `google_error=${error.code}`), 302)
      throw error
    }
  })

  api.get('/auth/google/callback', async (c) => {
    const cookieState = getCookie(c, GOOGLE_STATE_COOKIE)
    deleteCookie(c, GOOGLE_STATE_COOKIE, { path: GOOGLE_COOKIE_PATH })
    try {
      const result = await finishGoogle(ctx, { state: c.req.query('state'), code: c.req.query('code'), error: c.req.query('error') }, cookieState)
      if (result.purpose === 'signup') {
        // 처음 보는 Google 계정: 동의 화면(개인정보처리방침·만 14세 이상)에서 가입을 마치게 한다.
        setCookie(c, SIGNUP_COOKIE, result.token, { httpOnly: true, sameSite: 'Lax', secure: options.secureCookie, path: '/api', maxAge: 30 * 60 })
        return c.redirect('/?signup=1', 302)
      }
      if (result.purpose === 'link') return c.redirect(googleBack('link', 'google=linked'), 302)
      startSession(c, result.userId)
      return c.redirect('/', 302)
    } catch (error) {
      if (error instanceof GoogleFlowError) return c.redirect(googleBack(error.purpose, `google_error=${error.code}`), 302)
      throw error
    }
  })

  // Bluesky 로그인(OAuth)에서 돌아오는 주소. 이 PC 방식이면 127.0.0.1로 들어와 로그인 쿠키가 없다.
  // 그래서 시작할 때 서버에 암호화해 저장해 둔 요청(state: 한 번만 쓸 수 있고 한 시간 뒤 버림)으로 누가 시작했는지 확인한다.
  api.get('/bluesky/oauth/callback', async (c) => {
    const result = await finishBlueskyOAuth(ctx, new URL(c.req.url).searchParams, sessionUser(ctx.db, getCookie(c, SESSION_COOKIE))?.id ?? null)
    if (result.ok) {
      try {
        await syncAccount(ctx, result.accountId)
      } catch {
        // 첫 동기화 실패는 계정 상태(오류 메시지)에 남기고 연결 자체는 유지한다.
      }
    }
    const query = result.ok ? `bluesky=${result.outcome}` : `bluesky_error=${result.code}`
    return c.redirect(`${ctx.baseUrl}/connections?${query}`, 302)
  })

  // 소셜 로그인(Threads·Instagram·Facebook·LinkedIn)에서 돌아오는 주소. 시작할 때 서버에 저장해 둔 요청(state: 한 번만, 15분)과
  // 로그인 쿠키로 누가 시작했는지 확인한다.
  for (const provider of socialProviders()) {
    api.get(`/${provider.network}/oauth/callback`, async (c) => {
      const result = await finishSocialOAuth(ctx, provider, new URL(c.req.url).searchParams, sessionUser(ctx.db, getCookie(c, SESSION_COOKIE))?.id ?? null)
      if (result.ok) {
        // 첫 동기화는 응답한 뒤에 한다(Facebook 페이지가 많으면 오래 걸려 화면이 시간 초과로 보일 수 있다).
        // 실패는 계정 상태(오류 메시지)에 남기고 연결 자체는 유지한다.
        const ids = result.accountIds
        setTimeout(() => {
          void (async () => {
            for (const id of ids) await syncAccount(ctx, id).catch(() => null)
          })()
        }, 0)
      }
      const query = result.ok ? `${provider.network}=${result.outcome}` : `${provider.network}_error=${result.code}`
      return c.redirect(`${ctx.baseUrl}/connections?${query}`, 302)
    })
  }

  // PUBLIC_URL이 https일 때 Bluesky가 읽어 가는 클라이언트 정보와 공개 열쇠(이 PC 방식이면 404)
  api.get('/bluesky/oauth/client-metadata.json', async (c) => {
    const metadata = await blueskyClientMetadata(ctx)
    return metadata ? c.json(metadata) : c.json({ error: '이 올림은 이 PC 방식으로 Bluesky에 연결합니다.' }, 404)
  })
  api.get('/bluesky/oauth/jwks.json', async (c) => {
    const jwks = await blueskyJwks(ctx)
    return jwks ? c.json(jwks) : c.json({ error: '이 올림은 이 PC 방식으로 Bluesky에 연결합니다.' }, 404)
  })

  // 여기부터는 로그인이 필요하다.
  api.use('*', async (c, next) => {
    const user = sessionUser(ctx.db, getCookie(c, SESSION_COOKIE))
    if (!user) throw new AppError(401, '로그인이 필요합니다.')
    // 임시 비밀번호로 들어온 세션은 새 비밀번호를 정하는 일만 할 수 있다.
    if (user.must_change_password && !(c.req.method === 'POST' && c.req.path.endsWith('/me/password'))) {
      throw new AppError(403, '임시 비밀번호로 로그인했습니다. 먼저 새 비밀번호를 정해 주세요.')
    }
    c.set('user', user)
    // 이 요청이 끝날 때까지 이 사용자의 브랜드만 보인다(domain.ts의 canSeeBrand).
    await runAs(viewerOf(user), () => next())
  })

  const actor = (c: Context<Env>) => c.get('user').name
  const viewer = (c: Context<Env>) => viewerOf(c.get('user'))
  /** 올림 전체 설정과 사용자 관리는 관리자만 한다. */
  const adminOnly = (c: Context<Env>) => {
    if (c.get('user').role !== 'admin') throw new AppError(403, '관리자만 할 수 있습니다.')
  }
  const idParam = (c: Context, name = 'id') => toId(c.req.param(name))
  const rangeOf = (c: Context, timeZone: string) => resolveRange(c.req.query('from'), c.req.query('to'), timeZone)

  api.post('/me/password', async (c) => {
    const body = await readBody(c, Schemas.password)
    const me = c.get('user')
    const row = ctx.db.get<{ pw_hash: string }>('SELECT pw_hash FROM users WHERE id = ?', me.id)
    if (!row) throw new AppError(401, '로그인이 필요합니다.')
    // Google로만 만든 계정(비밀번호 없음)과 임시 비밀번호로 들어온 세션은 지금 비밀번호 없이 새로 정한다.
    const needsCurrent = Boolean(row.pw_hash) && !me.must_change_password
    if (needsCurrent && !(await verifyPassword(body.current, row.pw_hash))) throw new AppError(400, '지금 비밀번호가 맞지 않습니다.')
    const hash = await hashPassword(body.next)
    // 다른 기기의 로그인과 아직 쓰지 않은 임시 비밀번호는 지우고, 지금 기기만 새로 로그인한다.
    ctx.db.tx(() => {
      ctx.db.run('UPDATE users SET pw_hash = ? WHERE id = ?', hash, me.id)
      ctx.db.run('DELETE FROM sessions WHERE user_id = ?', me.id)
      ctx.db.run('DELETE FROM password_resets WHERE user_id = ?', me.id)
    })
    startSession(c, me.id)
    if (me.must_change_password) logActivity(ctx, me.name, '새 비밀번호 정하기', '임시 비밀번호로 로그인한 뒤')
    return c.json({ ok: true })
  })

  // 탈퇴: 내 계정과 내 브랜드·데이터를 모두 지운다(확인란에 내 이메일).
  api.post('/me/terms', (c) => {
    acceptTerms(ctx, c.get('user'))
    return c.json({ ok: true })
  })
  api.delete('/me', async (c) => {
    await deleteMe(ctx, c.get('user'), (await readBody(c, Schemas.deleteMe)).confirm)
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  // 브랜드(내 브랜드만)
  api.get('/brands', (c) => c.json(listBrands(ctx)))
  api.post('/brands', async (c) => c.json(createBrand(ctx, await readBody(c, Schemas.brand), viewer(c))))
  api.patch('/brands/:id', async (c) => c.json(updateBrand(ctx, idParam(c), await readBody(c, Schemas.brand), actor(c))))
  api.delete('/brands/:id', async (c) => {
    await deleteBrand(ctx, idParam(c), actor(c))
    // 브랜드와 함께 지워진 Bluesky 로그인은 Bluesky에도 폐기를 요청한다.
    await pruneBlueskySessions(ctx)
    return c.json({ ok: true })
  })

  // 계정
  api.post('/brands/:id/accounts', async (c) => c.json(await addAccount(ctx, idParam(c), await readBody(c, Schemas.account), actor(c))))
  api.patch('/accounts/:id', async (c) => c.json(setAccountStatus(ctx, idParam(c), (await readBody(c, Schemas.accountPatch)).status, actor(c))))
  api.post('/accounts/:id/sync', async (c) => c.json(await syncAccount(ctx, idParam(c))))
  api.delete('/accounts/:id', async (c) => {
    // 지원하는 네트워크(YouTube)는 올림에서 지우기 전에 그쪽 토큰도 취소한다.
    await revokeSocialAccount(ctx, getAccount(ctx, idParam(c)))
    removeAccount(ctx, idParam(c), actor(c))
    // 이 계정만 쓰던 Bluesky 로그인은 Bluesky에도 폐기를 요청하고 저장한 토큰을 지운다.
    await pruneBlueskySessions(ctx)
    return c.json({ ok: true })
  })
  api.post('/bluesky/oauth/start', async (c) => {
    const body = await readBody(c, Schemas.blueskyOAuth)
    return c.json({ url: await startBlueskyOAuth(ctx, c.get('user').id, body) })
  })
  for (const provider of socialProviders()) {
    api.post(`/${provider.network}/oauth/start`, async (c) => {
      const body = await readBody(c, Schemas.socialOAuth)
      return c.json({ url: startSocialOAuth(ctx, provider, c.get('user').id, body) })
    })
  }

  // 분석
  api.get('/brands/:id/overview', (c) => {
    const brand = getBrand(ctx, idParam(c))
    return c.json(brandOverview(ctx, brand.id, rangeOf(c, brand.timezone), upcomingPosts(ctx, brand.id, 5)))
  })
  api.get('/accounts/:id/analytics', (c) => {
    const account = getAccount(ctx, idParam(c))
    return c.json(accountAnalytics(ctx, account.id, rangeOf(c, getBrand(ctx, account.brand_id).timezone)))
  })
  api.get('/brands/:id/posts', (c) => {
    const brand = getBrand(ctx, idParam(c))
    const sort = c.req.query('sort') as PostSort | undefined
    const kind = c.req.query('kind') as PostKind | undefined
    return c.json(listPosts(ctx, brand.id, {
      ...rangeOf(c, brand.timezone),
      account: c.req.query('account') ? toId(c.req.query('account'), '계정 ID') : null,
      sort: sort && SORTS.includes(sort) ? sort : 'recent',
      kind: kind && (POST_KINDS as readonly string[]).includes(kind) ? kind : null,
      q: c.req.query('q') ?? null,
      limit: Number(c.req.query('limit') ?? 20) || 20,
      offset: Number(c.req.query('offset') ?? 0) || 0,
    }))
  })

  // 플래너
  api.get('/brands/:id/planned', (c) => {
    const brand = getBrand(ctx, idParam(c))
    const from = c.req.query('from')
    const to = c.req.query('to')
    return c.json(listPlanned(ctx, brand.id, {
      from: isDateStr(from) ? from : undefined,
      to: isDateStr(to) ? to : undefined,
      status: parseStatuses(c.req.query('status')),
    }))
  })
  api.post('/brands/:id/planned', async (c) => c.json(await savePlanned(ctx, idParam(c), await readBody(c, Schemas.planned), { source: 'web', actor: actor(c) })))
  api.post('/brands/:id/planned/validate', async (c) => c.json(await validatePlanned(ctx, idParam(c), await readBody(c, Schemas.planned))))
  api.patch('/planned/:id', async (c) => {
    const post = getPlanned(ctx, idParam(c))
    return c.json(await savePlanned(ctx, post.brand_id, await readBody(c, Schemas.planned), { id: post.id, source: 'web', actor: actor(c) }))
  })
  api.post('/planned/:id/publish', async (c) => c.json(await publishNow(ctx, idParam(c), actor(c))))
  api.post('/planned/:id/duplicate', (c) => c.json(duplicatePlanned(ctx, idParam(c), actor(c))))
  // 직접 게시(네이버 블로그): 사용자가 네이버에 직접 발행한 뒤 완료로 표시하거나, 잘못 누른 표시를 되돌린다.
  api.post('/targets/:id/manual-done', async (c) => c.json(markManualDone(ctx, idParam(c), (await readBody(c, Schemas.manualDone)).url, actor(c))))
  api.post('/targets/:id/manual-undo', (c) => c.json(undoManualDone(ctx, idParam(c), actor(c))))
  api.delete('/planned/:id', (c) => {
    deletePlanned(ctx, idParam(c), actor(c))
    return c.json({ ok: true })
  })
  api.post('/media', bodyLimit({ maxSize: MAX_UPLOAD + 1024 * 1024, onError: () => { throw new AppError(413, '파일은 50MB까지 올릴 수 있습니다.') } }), async (c) => {
    const body = await c.req.parseBody()
    const file = body.file
    if (!(file instanceof File)) throw new AppError(400, '올릴 파일이 없습니다.')
    return c.json(await saveUpload(ctx, file))
  })

  // 경쟁사
  api.get('/brands/:id/competitors', (c) => {
    const brand = getBrand(ctx, idParam(c))
    const network = c.req.query('network')
    return c.json(competitorComparison(ctx, brand.id, isNetwork(network) ? network : null, rangeOf(c, brand.timezone)))
  })
  api.post('/brands/:id/competitors', async (c) => {
    const body = await readBody(c, Schemas.competitor)
    return c.json(await addCompetitor(ctx, idParam(c), body.network, body.handle, actor(c)))
  })
  api.post('/competitors/:id/sync', async (c) => c.json(await syncCompetitor(ctx, idParam(c))))
  api.delete('/competitors/:id', (c) => {
    getCompetitor(ctx, idParam(c))
    removeCompetitor(ctx, idParam(c), actor(c))
    return c.json({ ok: true })
  })

  // 인박스
  api.get('/brands/:id/inbox', (c) => c.json(listInbox(ctx, idParam(c), {
    status: c.req.query('status'),
    account: c.req.query('account') ? toId(c.req.query('account'), '계정 ID') : null,
    kind: c.req.query('kind'),
    limit: Number(c.req.query('limit') ?? 200) || 200,
  })))
  api.post('/inbox/mark', async (c) => {
    const body = await readBody(c, Schemas.mark)
    return c.json({ updated: markInbox(ctx, body.ids, body.status) })
  })
  api.post('/inbox/:id/reply', async (c) => {
    const id = idParam(c)
    inboxBrandId(ctx, id)
    return c.json(await replyInbox(ctx, id, (await readBody(c, Schemas.reply)).text, actor(c)))
  })

  // 스마트 링크
  api.get('/brands/:id/link-page', (c) => c.json(getLinkPage(ctx, idParam(c))))
  api.put('/brands/:id/link-page', async (c) => c.json(saveLinkPage(ctx, idParam(c), await readBody(c, Schemas.linkPage), actor(c))))
  api.get('/brands/:id/link-page/stats', (c) => {
    const brand = getBrand(ctx, idParam(c))
    return c.json(linkStats(ctx, linkPageId(ctx, brand.id) ?? 0, rangeOf(c, brand.timezone)))
  })

  // 리포트
  api.get('/brands/:id/reports', (c) => c.json(listReports(ctx, idParam(c))))
  api.post('/brands/:id/reports', async (c) => {
    const body = await readBody(c, Schemas.report)
    const ai = aiStatus(ctx, viewer(c))
    if (body.ai_summary && !ai.available) throw new AppError(400, `AI 요약을 넣으려면 먼저 AI · MCP 화면에서 내 ${ai.provider_label} API 키를 넣어 주세요.`)
    return c.json(await createReport(ctx, idParam(c), body, actor(c)))
  })
  api.get('/reports/:id', (c) => c.json(getReport(ctx, idParam(c))))
  api.delete('/reports/:id', (c) => {
    reportBrandId(ctx, idParam(c))
    deleteReport(ctx, idParam(c), actor(c))
    return c.json({ ok: true })
  })

  // AI
  api.get('/ai/status', (c) => c.json(aiStatus(ctx, viewer(c))))
  api.put('/ai/settings', async (c) => {
    const body = await readBody(c, Schemas.aiChoice)
    saveAiChoice(ctx, viewer(c), body)
    const status = aiStatus(ctx, viewer(c))
    logActivity(ctx, actor(c), 'AI 모델 고르기', `${status.provider_label} · ${status.model_label}`)
    return c.json(status)
  })
  api.put('/ai/key', async (c) => {
    const body = await readBody(c, Schemas.aiKey)
    saveAiKey(ctx, viewer(c), body.provider, body.apiKey)
    logActivity(ctx, actor(c), `${AI_PROVIDERS[body.provider].label} API 키 저장`)
    return c.json(aiStatus(ctx, viewer(c)))
  })
  api.delete('/ai/key', (c) => {
    const asked = c.req.query('provider') ?? 'claude'
    const provider = AI_PROVIDER_IDS.find((id) => id === asked)
    if (!provider) throw new AppError(400, '알 수 없는 AI 제공자입니다.')
    removeAiKey(ctx, viewer(c), provider)
    logActivity(ctx, actor(c), `${AI_PROVIDERS[provider].label} API 키 삭제`)
    return c.json(aiStatus(ctx, viewer(c)))
  })
  api.post('/ai/compose', async (c) => c.json(await compose(ctx, await readBody(c, Schemas.compose))))
  api.post('/ai/improve', async (c) => c.json(await improve(ctx, await readBody(c, Schemas.improve))))
  api.post('/ai/insights', async (c) => {
    const body = await readBody(c, Schemas.insights)
    const brand = getBrand(ctx, body.brand_id)
    return c.json(await insights(ctx, brand.id, resolveRange(body.from, body.to, brand.timezone)))
  })
  api.post('/ai/reply', async (c) => c.json(await suggestReply(ctx, (await readBody(c, Schemas.aiReply)).inbox_id)))

  // Google 로그인 설정과 내 계정 연결
  api.get('/google', (c) => {
    adminOnly(c)
    return c.json(googleStatus(ctx))
  })
  api.put('/google', async (c) => {
    adminOnly(c)
    return c.json(saveGoogleConfig(ctx, await readBody(c, Schemas.google), actor(c)))
  })
  api.delete('/google', (c) => {
    adminOnly(c)
    return c.json(removeGoogleConfig(ctx, actor(c)))
  })
  // 소셜 로그인 개발자 앱 설정(네트워크마다 올림 전체에 하나). 관리자만 본다.
  for (const provider of socialProviders()) {
    api.get(`/${provider.network}`, (c) => {
      adminOnly(c)
      return c.json(socialStatus(ctx, provider))
    })
    api.put(`/${provider.network}`, async (c) => {
      adminOnly(c)
      return c.json(saveSocialConfig(ctx, provider, await readBody(c, Schemas.socialApp), actor(c)))
    })
    api.delete(`/${provider.network}`, (c) => {
      adminOnly(c)
      return c.json(removeSocialConfig(ctx, provider, actor(c)))
    })
    api.put(`/${provider.network}/members`, async (c) => {
      adminOnly(c)
      return c.json(setSocialMembersOpen(ctx, provider, (await readBody(c, Schemas.membersOpen)).open, actor(c)))
    })
  }
  api.delete('/me/google', (c) => {
    unlinkGoogle(ctx, c.get('user'))
    return c.json({ ok: true })
  })

  // 메일 보내기(SMTP) 설정. 비밀번호를 잊었을 때 임시 비밀번호를 보내는 데 쓴다.
  api.get('/mail', (c) => {
    adminOnly(c)
    return c.json(mailStatus(ctx))
  })
  // 저장하기 전에 메일 서버에 로그인해 보고, 안 되면 저장하지 않는다.
  api.put('/mail', async (c) => {
    adminOnly(c)
    return c.json(await saveMailConfig(ctx, await readBody(c, Schemas.mail), actor(c)))
  })
  api.delete('/mail', (c) => {
    adminOnly(c)
    return c.json(removeMailConfig(ctx, actor(c)))
  })
  // 시험 메일은 로그인한 사람 자신의 주소로만 보낸다(올림을 남에게 메일 보내는 데 쓰지 못하게).
  api.post('/mail/test', async (c) => {
    adminOnly(c)
    const me = c.get('user')
    await sendTestMail(ctx, me.email, me.name)
    return c.json({ ok: true })
  })

  // API 키·MCP
  api.get('/keys', (c) => c.json(listApiKeys(ctx.db, c.get('user').id)))
  api.post('/keys', async (c) => {
    const body = await readBody(c, Schemas.apiKey)
    const created = createApiKey(ctx.db, c.get('user').id, body.name, body.scope)
    logActivity(ctx, actor(c), 'API 키 만들기', `${body.name} (${body.scope === 'write' ? '읽기·쓰기' : '읽기 전용'})`)
    return c.json(created)
  })
  api.delete('/keys/:id', (c) => {
    if (!revokeApiKey(ctx.db, c.get('user').id, idParam(c))) throw new AppError(404, '이미 폐기했거나 없는 키입니다.')
    logActivity(ctx, actor(c), 'API 키 폐기', `#${idParam(c)}`)
    return c.json({ ok: true })
  })
  api.get('/mcp-info', (c) => {
    // stdio는 이 PC에서 직접 띄우는 방식이라 관리자에게만 알려 준다(이 PC의 경로가 들어 있다).
    const admin = c.get('user').role === 'admin'
    return c.json<McpInfo>({
      http_url: `${ctx.baseUrl}/mcp`,
      stdio_command: admin ? process.execPath : null,
      stdio_args: admin ? ['--disable-warning=ExperimentalWarning', join(PROJECT_DIR, 'server', 'mcp-stdio.ts'), ...(ctx.demo ? ['--demo'] : [])] : [],
      project_dir: admin ? PROJECT_DIR : null,
      demo: ctx.demo,
      tools: TOOLS.map((tool) => ({ name: tool.name, title: tool.title, scope: tool.scope })),
    })
  })
  // 활동 기록: 내 브랜드에서 일어난 일과 내가 한 일만
  api.get('/activity', (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 30) || 30))
    const me = c.get('user').id
    return c.json(ctx.db.all<ActivityRow>(
      `SELECT id, at, actor, action, detail, brand_id FROM activity
       WHERE brand_id IN (SELECT id FROM brands WHERE owner_id = ?) OR (brand_id IS NULL AND user_id = ?)
       ORDER BY at DESC, id DESC LIMIT ?`,
      me, me, limit,
    ))
  })

  // ───────────── 관리자: 가입 설정과 사용자 관리 ─────────────
  // 관리자도 다른 사용자의 브랜드 안(게시물·지표·인박스 등)은 보지 않는다. 목록에는 이름·이메일·가입일·브랜드 수·용량만 있다.
  api.get('/admin/signup', (c) => {
    adminOnly(c)
    return c.json(signupSettings(ctx, googleOn()))
  })
  api.put('/admin/signup', async (c) => {
    adminOnly(c)
    return c.json(saveSignupSettings(ctx, await readBody(c, Schemas.signupSettings), actor(c), googleOn()))
  })
  api.get('/admin/users', (c) => {
    adminOnly(c)
    return c.json(listUsers(ctx))
  })
  api.post('/admin/users/:id/disable', (c) => {
    adminOnly(c)
    setUserDisabled(ctx, viewer(c), idParam(c), true)
    return c.json({ ok: true })
  })
  api.post('/admin/users/:id/enable', (c) => {
    adminOnly(c)
    setUserDisabled(ctx, viewer(c), idParam(c), false)
    return c.json({ ok: true })
  })
  api.delete('/admin/users/:id', async (c) => {
    adminOnly(c)
    await deleteUserByAdmin(ctx, viewer(c), idParam(c))
    return c.json({ ok: true })
  })

  api.all('*', () => {
    throw new AppError(404, '없는 API 주소입니다.')
  })

  app.route('/api', api)
  return app
}
