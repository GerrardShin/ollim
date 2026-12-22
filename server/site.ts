// 로그인하지 않아도 보이는 공개 페이지: 소개(/), 사용 방법(/guide), 그리고 약관·방침의 공통 틀.
// 스크립트 없이 서버가 HTML을 그린다. 앱 심사하는 곳(Google·Meta·TikTok 등)은 로그인 없이 보이는 홈페이지에
// 기능 설명과 약관·방침 링크가 바로 보이기를 요구한다.
// 지금 켜져 있는 연결 방식과 한도를 그대로 보여 주므로, 심사가 끝나 자동 게시를 열면 이 페이지도 저절로 바뀐다.

import { ICON_PATHS } from './icons.ts'
import { NETWORKS, NETWORK_IDS, canPublishManually } from './networks.ts'
import type { Network } from './networks.ts'

export interface SiteInfo {
  baseUrl: string
  operator: { name: string; email: string }
  /** 회원이 자동 게시로 연결할 수 있는 네트워크 */
  auto: Network[]
  limits: { brand_limit: number; storage_mb: number }
  /** 지금 가입을 받는지 */
  signup: boolean
}

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

const START_URL = '/api/auth/google/start?purpose=login'
const LOGO = '<img src="/favicon.svg" width="30" height="30" alt="">'

const labelOf = (network: Network) => (network === 'facebook' ? 'Facebook 페이지' : network === 'x' ? 'X(트위터)' : NETWORKS[network].label)

function icon(network: Network, size: 'm' | 's' = 'm'): string {
  const path = ICON_PATHS[network]
  const dark = NETWORKS[network].color === '#101010' ? ' ink' : ''
  return `<span class="ico ${size}${dark}" style="--c:${NETWORKS[network].color}" aria-hidden="true">${path ? `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>` : 'in'}</span>`
}

const STYLE = `
  :root {
    color-scheme: light dark;
    --bg: #f7f7f8; --surface: #fff; --surface-2: #f0f0f3; --line: rgba(17,16,26,.11); --line-strong: rgba(17,16,26,.2);
    --text: #17161c; --text-2: #5b5a63; --accent: #5b4be0; --accent-hover: #4b3bcf; --accent-text: #4b3bcf; --accent-soft: #eeebfd; --accent-ink: #fff;
    --good: #006c10; --good-soft: #e5f5e8;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0d0c11; --surface: #18171e; --surface-2: #222129; --line: rgba(255,255,255,.12); --line-strong: rgba(255,255,255,.24);
      --text: #efeef3; --text-2: #a5a4ae; --accent: #8f84f0; --accent-hover: #a59cf4; --accent-text: #b0a8f7; --accent-soft: rgba(143,132,240,.17); --accent-ink: #0d0c11;
      --good: #7fd98b; --good-soft: rgba(60,190,85,.16);
    }
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; scroll-padding-top: 20px; -webkit-text-size-adjust: 100%; }
  @media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } }
  body { margin: 0; background: var(--bg); color: var(--text); font: 400 16px/1.7 'Pretendard Variable', Pretendard, system-ui, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; word-break: keep-all; overflow-wrap: anywhere; }
  a { color: var(--accent-text); text-underline-offset: 3px; }
  a:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 6px; }
  img { max-width: 100%; }
  .wrap { max-width: 1040px; margin: 0 auto; padding: 0 20px; }
  .bar { display: flex; align-items: center; gap: 8px 22px; flex-wrap: wrap; padding-block: 18px; }
  .logo { display: inline-flex; align-items: center; gap: 9px; font-weight: 700; font-size: 19px; color: var(--text); text-decoration: none; margin-right: auto; }
  .bar nav { display: flex; align-items: center; gap: 20px; font-size: 15px; }
  .bar nav a { color: var(--text); text-decoration: none; }
  .bar nav a:hover, .foot a:hover { text-decoration: underline; }
  .btn { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 0 22px; border-radius: 11px; font-weight: 700; text-decoration: none; background: var(--accent); color: var(--accent-ink); }
  .btn:hover { background: var(--accent-hover); }
  .foot { margin-top: 84px; padding: 28px 0 52px; border-top: 1px solid var(--line); color: var(--text-2); font-size: 14.5px; }
  .foot nav { display: flex; flex-wrap: wrap; gap: 6px 20px; margin-bottom: 12px; }
  .foot nav a { color: var(--text); text-decoration: none; }
  .foot p { margin: 0; }
  .ico { width: 32px; height: 32px; border-radius: 9px; display: inline-grid; place-items: center; flex: none; color: #fff; background: var(--c); font-weight: 800; font-size: 15px; line-height: 1; }
  .ico svg { width: 60%; height: 60%; fill: currentColor; }
  .ico.s { width: 22px; height: 22px; border-radius: 6px; font-size: 11px; }
  @media (prefers-color-scheme: dark) { .ico.ink { box-shadow: 0 0 0 1px rgba(255,255,255,.28); } }
  h1, h2, h3 { letter-spacing: -.02em; line-height: 1.32; }
  h2 { font-size: 27px; margin: 0 0 8px; }
  h2 + .sub { margin: 0 0 24px; color: var(--text-2); max-width: 42em; }
  section.part { padding-top: 76px; }
  ol.do { list-style: none; counter-reset: s; margin: 0; padding: 0; }
  ol.do > li { counter-increment: s; position: relative; padding: 0 0 22px 44px; }
  ol.do > li::before { content: counter(s); position: absolute; left: 0; top: 0; width: 28px; height: 28px; border-radius: 50%; background: var(--accent-soft); color: var(--accent-text); font-weight: 700; font-size: 15px; line-height: 28px; text-align: center; }
  ol.do > li:not(:last-child)::after { content: ''; position: absolute; left: 13.5px; top: 34px; bottom: 6px; width: 1px; background: var(--line-strong); }
  ol.do strong { display: block; }
  ol.do span { color: var(--text-2); }
  .key { font-weight: 600; color: var(--text) !important; background: var(--surface-2); border: 1px solid var(--line); border-radius: 6px; padding: 1px 7px; white-space: nowrap; }
  figure { margin: 0; }
  figure img { display: block; width: 100%; height: auto; border: 1px solid var(--line); border-radius: 14px; background: #fff; }
  figcaption { font-size: 14px; color: var(--text-2); margin-top: 8px; }
  @media (max-width: 760px) {
    .bar { padding-block: 14px; }
    .bar nav { gap: 16px; }
    h2 { font-size: 23px; }
    section.part { padding-top: 58px; }
  }
`

function shell(site: SiteInfo, page: { title: string; description: string; path: string; style?: string; body: string }): string {
  const { operator } = site
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title>
<meta name="description" content="${page.description}">
<link rel="canonical" href="${escapeHtml(site.baseUrl + page.path)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:title" content="${page.title}">
<meta property="og:description" content="${page.description}">
<meta property="og:image" content="${escapeHtml(site.baseUrl)}/icon-1024.png">
<link rel="stylesheet" href="/fonts/pretendardvariable-dynamic-subset.css">
<style>${STYLE}${page.style ?? ''}</style>
</head>
<body>
<header class="wrap bar">
  <a class="logo" href="/">${LOGO}올림</a>
  <nav aria-label="주 메뉴"><a href="/guide">사용 방법</a><a href="/login">로그인</a></nav>
</header>
<main class="wrap">
${page.body}
</main>
<footer class="wrap"><div class="foot">
  <nav aria-label="아래 메뉴"><a href="/">소개</a><a href="/guide">사용 방법</a><a href="/terms">이용약관</a><a href="/privacy"><b>개인정보처리방침</b></a></nav>
  <p>${operator.name ? `운영자 ${escapeHtml(operator.name)}` : '올림'}${operator.email ? ` · 문의 <a href="mailto:${escapeHtml(operator.email)}">${escapeHtml(operator.email)}</a>` : ''}</p>
</div></footer>
</body>
</html>`
}

/** 이용약관·개인정보처리방침처럼 글로만 된 페이지 */
export function documentPage(site: SiteInfo, page: { title: string; path: string; meta: string; body: string }): string {
  return shell(site, {
    title: `${page.title} · 올림`,
    description: `올림 ${page.title}`,
    path: page.path,
    style: `
  .doc { max-width: 720px; }
  .doc h1 { font-size: 30px; margin: 30px 0 6px; }
  .doc h2 { font-size: 19px; margin: 34px 0 8px; }
  .doc .meta { color: var(--text-2); font-size: 14.5px; margin: 0 0 24px; }
  .doc ul { padding-left: 20px; margin: 8px 0; }
  .doc li { margin: 7px 0; }
  .doc p { margin: 8px 0; }
`,
    body: `<article class="doc"><h1>${page.title}</h1><p class="meta">${page.meta}</p>${page.body}</article>`,
  })
}

// ───────────── 소개 ─────────────

/** 첫 화면의 이번 주 예약표. 실제 계정이 아니라 쓰는 모습을 보여 주는 예시다. */
const WEEK: { day: string; time: string; text: string; on: Network[]; done?: boolean }[] = [
  { day: '월', time: '12:00', text: '밤 라떼 나왔어요', on: ['instagram', 'threads'], done: true },
  { day: '화', time: '19:00', text: '에티오피아 원두 이야기', on: ['naver_blog'], done: true },
  { day: '수', time: '08:30', text: '오늘 볶은 원두', on: ['threads', 'bluesky'] },
  { day: '목', time: '18:00', text: '라떼 아트 영상', on: ['youtube', 'tiktok'] },
  { day: '금', time: '12:00', text: '주말 영업시간 안내', on: ['instagram', 'facebook', 'x'] },
  { day: '토', time: '', text: '', on: [] },
  { day: '일', time: '20:00', text: '다음 주 신메뉴 예고', on: ['instagram', 'pinterest'] },
]

const board = `<div class="week" role="img" aria-label="이번 주 예약표 예시. 요일마다 올릴 글과 시각, 올릴 SNS가 적혀 있다.">
${WEEK.map((item) => `  <div class="day${item.text ? '' : ' rest'}"><b>${item.day}</b>${item.text
    ? `<div class="post${item.done ? ' done' : ''}"><time>${item.time}</time><p>${item.text}</p><span class="on">${item.on.map((n) => icon(n, 's')).join('')}</span><em>${item.done ? '올렸어요' : '예약됨'}</em></div>`
    : '<div class="none">쉬는 날</div>'}</div>`).join('\n')}
</div>`

const PERMISSIONS: [Network, string][] = [
  ['instagram', '프로필과 게시물 숫자 읽기, 내가 예약한 사진·영상 올리기'],
  ['threads', '프로필과 글 숫자 읽기, 내가 예약한 글 올리기'],
  ['facebook', '내가 관리하는 페이지 목록과 반응 읽기, 고른 페이지에 글 올리기'],
  ['youtube', '내 채널과 영상 숫자 읽기, 내가 예약한 영상 올리기'],
  ['tiktok', '프로필과 내 영상 숫자 읽기, 내가 예약한 영상 올리기'],
  ['linkedin', '이름과 사진 읽기, 내 이름으로 글 올리기'],
  ['pinterest', '프로필·보드·핀 읽기, 내가 예약한 핀 올리기'],
  ['bluesky', '댓글·멘션 알림 읽기, 내가 예약한 글과 답글 올리기'],
]

/** 이용자가 볼 두 갈래: 올림이 대신 올리는 곳과 직접 올리는 곳 */
function groups(site: SiteInfo) {
  const auto = NETWORK_IDS.filter((n) => site.auto.includes(n))
  return { auto, manual: NETWORK_IDS.filter((n) => canPublishManually(n) && !site.auto.includes(n)) }
}

const netList = (networks: Network[]) => `<ul class="nets">${networks.map((n) => `<li>${icon(n)}${labelOf(n)}</li>`).join('')}</ul>`

export function introPage(site: SiteInfo): string {
  const { auto, manual } = groups(site)
  return shell(site, {
    title: '올림 · 여러 SNS에 올릴 글을 한 번에 예약하세요',
    description: '글을 한 번 쓰고 시간을 정하면 Instagram, Threads, YouTube, 네이버 블로그 등 여러 SNS에 올릴 수 있게 챙겨 주는 예약 서비스',
    path: '/',
    style: `
  .hero { padding: 44px 0 0; }
  .hero h1 { font-size: clamp(33px, 6.2vw, 58px); font-weight: 800; letter-spacing: -.035em; line-height: 1.2; margin: 0 0 18px; }
  .hero .lead { font-size: clamp(17px, 2.2vw, 20px); color: var(--text-2); margin: 0 0 28px; max-width: 32em; }
  .cta { display: flex; flex-wrap: wrap; align-items: center; gap: 14px 24px; }
  .cta small { color: var(--text-2); font-size: 15px; }
  .week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); margin-top: 52px; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; overflow: hidden; }
  .day { padding: 14px 12px 20px; min-height: 226px; }
  .day + .day { border-left: 1px solid var(--line); }
  .day > b { display: block; font-size: 14px; color: var(--text-2); margin-bottom: 12px; }
  .post { border-radius: 11px; padding: 11px 11px 12px; background: var(--accent-soft); display: flex; flex-direction: column; gap: 7px; }
  .post time { font-weight: 700; font-size: 14px; color: var(--accent-text); font-variant-numeric: tabular-nums; }
  .post p { margin: 0; font-size: 15px; line-height: 1.45; font-weight: 600; }
  .post .on { display: flex; gap: 5px; }
  .post em { font-style: normal; font-size: 13px; color: var(--accent-text); }
  .post.done { background: var(--good-soft); }
  .post.done time, .post.done em { color: var(--good); }
  .none { font-size: 14px; color: var(--text-2); padding-top: 11px; }
  .use { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 310px); gap: 56px; align-items: start; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
  .box { background: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 24px 26px; }
  .box h3 { font-size: 19px; margin: 0 0 6px; }
  .box > p { margin: 0 0 18px; color: var(--text-2); }
  .nets { display: flex; flex-wrap: wrap; gap: 12px 20px; list-style: none; margin: 0; padding: 0; }
  .nets li { display: inline-flex; align-items: center; gap: 9px; }
  dl.more { display: grid; grid-template-columns: minmax(130px, 190px) 1fr; margin: 0; border-top: 1px solid var(--line); }
  dl.more dt, dl.more dd { margin: 0; padding: 16px 0; border-bottom: 1px solid var(--line); }
  dl.more dt { font-weight: 700; padding-right: 20px; }
  dl.more dd { color: var(--text-2); }
  .perm dt { display: flex; align-items: center; gap: 9px; }
  .safe { margin: 0 0 28px; padding-left: 20px; }
  .safe li { margin: 6px 0; }
  .en { margin-top: 76px; padding: 24px 26px; border-radius: 16px; background: var(--surface-2); }
  .en h2 { font-size: 19px; }
  .en p { margin: 0 0 10px; color: var(--text-2); font-size: 15px; }
  .en p:last-child { margin: 0; }
  @media (max-width: 860px) {
    .week { grid-template-columns: 1fr; margin-top: 38px; }
    .day { display: grid; grid-template-columns: 30px 1fr; align-items: start; padding: 12px 14px; min-height: 0; }
    .day + .day { border-left: 0; border-top: 1px solid var(--line); }
    .day > b { margin: 0; line-height: 44px; }
    .post { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 3px 10px; padding: 9px 12px; }
    .post p { grid-column: 2; }
    .post .on { grid-column: 3; }
    .post em { grid-column: 2 / 4; }
    .day.rest { align-items: center; }
    .day.rest > b { line-height: 1.7; }
    .none { padding: 0 0 0 12px; }
    .use { grid-template-columns: 1fr; gap: 18px; }
    .use figure { max-width: 320px; }
  }
  @media (max-width: 640px) {
    .hero { padding-top: 26px; }
    .two { grid-template-columns: 1fr; }
    dl.more { grid-template-columns: 1fr; }
    dl.more dt { border: 0; padding: 14px 0 0; }
    dl.more dd { padding: 2px 0 14px; }
  }
`,
    body: `
<div class="hero">
  <h1>글은 한 번만 쓰고<br>여러 SNS에 예약하세요</h1>
  <p class="lead">시간을 정해 두면 올림이 대신 올리거나, 바로 올릴 수 있게 글과 사진을 챙겨 둬요.</p>
  <div class="cta">
    ${site.signup ? `<a class="btn" href="${START_URL}">Google로 시작하기</a><small>지금은 무료예요. <a href="/guide">사용 방법 보기</a></small>` : '<a class="btn" href="/login">로그인</a><small><a href="/guide">사용 방법 보기</a></small>'}
  </div>
  ${board}
</div>

<section class="part">
  <h2>이렇게 써요</h2>
  <p class="sub">SNS마다 앱을 열어 같은 글을 다시 붙여 넣지 않아도 돼요.</p>
  <div class="use">
    <ol class="do">
      <li><strong>내 SNS를 연결해요</strong><span>SNS에 로그인해서 허락하거나 아이디만 적으면 돼요. 올림은 SNS 비밀번호를 받지 않아요.</span></li>
      <li><strong>글을 쓰고 시간을 정해요</strong><span>올릴 곳을 여러 개 고르고, 곳에 따라 글을 다르게 쓸 수도 있어요. 글자 수와 사진 수가 맞는지 바로 알려 줘요.</span></li>
      <li><strong>정한 시간에 올라가요</strong><span>올라간 글과 아직 남은 글을 달력에서 한눈에 봐요. 실패한 곳이 있으면 그곳만 다시 올려요.</span></li>
    </ol>
    <figure><img src="/guide/write.webp" width="640" height="1298" loading="lazy" alt="올림에서 계정 두 개를 고르고 글을 쓰는 화면"></figure>
  </div>
</section>

<section class="part">
  <h2>쓸 수 있는 SNS</h2>
  <p class="sub">SNS마다 허락하는 방식이 달라서, 올리는 방법이 두 가지예요.</p>
  <div class="two">
    <div class="box"><h3>올림이 대신 올려요</h3><p>한 번 로그인해 두면 정한 시간에 저절로 올라가요.</p>${auto.length ? netList(auto) : '<p>준비하고 있어요.</p>'}</div>
    <div class="box"><h3>시간에 맞춰 직접 올려요</h3><p>정한 시간이 되면 '직접 게시 대기'로 떠요. 글을 복사하고 사진을 받아 바로 올리면 돼요.</p>${netList(manual)}</div>
  </div>
</section>

<section class="part">
  <h2>올린 뒤에도 챙겨요</h2>
  <p class="sub">대신 올리는 계정에서 쓸 수 있는 기능이에요.</p>
  <dl class="more">
    <dt>반응 보기</dt><dd>팔로워와 조회, 좋아요가 어떻게 바뀌었는지, 어느 요일 몇 시에 반응이 좋았는지 봐요.</dd>
    <dt>댓글 모아 보기</dt><dd>댓글과 멘션을 한곳에서 읽고 답해요. 지금은 Bluesky에서 돼요.</dd>
    <dt>리포트</dt><dd>한 주나 한 달의 결과를 한 장으로 만들어 인쇄하거나 PDF로 저장해요.</dd>
    <dt>스마트 링크</dt><dd>프로필에 걸어 둘 링크 모음 페이지를 만들고, 몇 번 눌렸는지 봐요.</dd>
    <dt>AI와 함께 쓰기</dt><dd>내 Claude나 Grok API 키를 넣으면 글 초안과 답장 초안을 받아 볼 수 있어요. 넣지 않으면 꺼져 있어요.</dd>
  </dl>
</section>

<section class="part">
  <h2>내 계정은 이렇게 지켜요</h2>
  <ul class="safe">
    <li>SNS 비밀번호를 받지 않아요. 로그인은 그 SNS 화면에서 해요.</li>
    <li>SNS 로그인 정보는 암호화해 저장하고, 내가 쓰고 예약한 글만 올려요.</li>
    <li>연결은 언제든 끊을 수 있고, 탈퇴하면 내 자료를 모두 지워요.</li>
  </ul>
  <h3>대신 올릴 때 받는 권한</h3>
  <dl class="more perm">${PERMISSIONS.map(([n, text]) => `<dt>${icon(n, 's')}${labelOf(n)}</dt><dd>${text}</dd>`).join('')}</dl>
  <p>자세한 내용은 <a href="/privacy">개인정보처리방침</a>과 <a href="/terms">이용약관</a>에 있어요.</p>
</section>

<section class="en" lang="en">
  <h2>About Ollim</h2>
  <p>Ollim is a social media scheduling service for creators and small businesses. Users connect their own accounts, write a post once, choose the accounts and a time, and Ollim publishes it for them. For networks without automatic publishing, Ollim shows the post at the scheduled time so the user can publish it themselves.</p>
  <p>When a user signs in to a network, Ollim uses the access only to publish the posts that user scheduled and to show that user the performance of their own posts. For YouTube, Ollim uploads the videos the user scheduled and reads the user's own channel and video statistics. We do not sell user data or use it for advertising. See the <a href="/privacy">Privacy Policy</a> and <a href="/terms">Terms of Service</a>.</p>
</section>`,
  })
}

// ───────────── 사용 방법 ─────────────

interface NetGuide {
  /** 자동 게시에 필요한 것 */
  need: string
  /** 올릴 수 있는 것(자동 게시 기준) */
  post: string
  /** 자동 게시로 쓸 때 알아 둘 것 */
  note: string
  /** 직접 게시로 쓸 때 한 줄 */
  manual: string
}

const NET_GUIDE: Record<Network, NetGuide> = {
  bluesky: { need: 'Bluesky 계정', post: '글 300자, 사진 4장(한 장에 1MB까지), 링크. 영상은 아직 안 돼요.', note: '댓글을 모아 보고 답장하기, 다른 계정과 비교하기도 돼요.', manual: '' },
  instagram: { need: "프로페셔널 계정(비즈니스나 크리에이터). 인스타그램 앱의 '설정 → 계정 유형 및 도구'에서 무료로 바꿀 수 있어요.", post: 'JPG 사진, 릴스, 여러 장 묶음(10개까지), 글 2,200자. 사진이나 영상이 꼭 있어야 해요.', note: "로그인하다가 '비즈니스 포트폴리오'를 만들라고 하면, 가게나 회사 이름으로 하나 만들면 돼요. 무료예요.", manual: '글 2,200자, 사진·영상 10개까지. 사진이나 영상이 꼭 있어야 해요.' },
  threads: { need: 'Threads 계정', post: '글 500자, JPG·PNG 사진, 영상, 여러 장 묶음(10개까지)', note: '프로필이 비공개면 90일마다 다시 연결해야 해요.', manual: '글 500자, 사진·영상 10개까지. 글이 미리 채워진 창이 열려요.' },
  facebook: { need: '내가 관리하는 Facebook 페이지. 개인 프로필에는 올릴 수 없어요.', post: '글, 링크, 사진 10장. 영상은 아직 안 돼요.', note: '로그인 화면에서 고른 페이지가 모두 연결돼요.', manual: '글과 사진·영상 10개까지. 개인 프로필에도 쓸 수 있어요.' },
  linkedin: { need: 'LinkedIn 개인 계정. 회사 페이지에는 아직 못 올려요.', post: '글 3,000자, 링크, 사진 9장. 영상은 아직 안 돼요.', note: '60일마다 다시 연결해야 해요. 조회수 같은 숫자는 볼 수 없어요.', manual: '글 3,000자, 사진·영상 9개까지' },
  youtube: { need: '채널이 있는 Google 계정', post: '영상 1개. 첫 줄이 제목(100자까지)이 되고, 글 전체가 설명이 돼요.', note: '공개 영상으로 올라가요.', manual: '영상 1개, 설명 5,000자까지' },
  pinterest: { need: '비즈니스 계정. 개인 계정에서 무료로 바꿀 수 있어요.', post: 'JPG·PNG 사진 1장으로 만든 핀. 첫 줄이 핀 제목이 돼요.', note: "핀은 '올림' 보드에 모여요. 보드가 없으면 저절로 만들어져요.", manual: '사진 1장, 글 500자까지' },
  tiktok: { need: 'TikTok 계정', post: '영상 1개, 글 2,200자', note: "'나만 보기'로 올라가요. 올라간 뒤 TikTok에서 공개로 바꿀 수 있어요.", manual: '영상 1개, 글 2,200자까지' },
  x: { need: '', post: '', note: '', manual: '글 280자(한글은 140자), 사진·영상 4개까지. 글이 미리 채워진 창이 열려요.' },
  naver_blog: { need: '', post: '', note: '', manual: '첫 줄이 제목, 나머지가 본문이 돼요. 제목과 본문을 따로 복사할 수 있어요.' },
}

const shot = (name: string, width: number, height: number, alt: string, caption: string) =>
  `<figure><img src="/guide/${name}.webp" width="${width}" height="${height}" loading="lazy" alt="${alt}"><figcaption>${caption}</figcaption></figure>`

export function guidePage(site: SiteInfo): string {
  const { auto, manual } = groups(site)
  const mb = site.limits.storage_mb.toLocaleString('ko-KR')
  return shell(site, {
    title: '사용 방법 · 올림',
    description: '올림에 가입해 내 SNS를 연결하고 글을 예약하는 방법',
    path: '/guide',
    style: `
  .hero { padding: 26px 0 0; }
  .hero h1 { font-size: clamp(29px, 5.4vw, 42px); font-weight: 800; letter-spacing: -.03em; margin: 0 0 12px; }
  .hero .lead { font-size: 18px; color: var(--text-2); margin: 0; }
  .toc { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 20px 0 0; padding: 0; list-style: none; font-size: 15px; }
  .panel { background: var(--surface); border: 1px solid var(--line); border-radius: 16px; }
  .need { display: grid; grid-template-columns: 1fr 1fr; margin-top: 30px; }
  .need > div { padding: 22px 26px; }
  .need > div + div { border-left: 1px solid var(--line); }
  .need h2 { font-size: 18px; margin: 0 0 8px; }
  .need ul { margin: 0; padding-left: 18px; }
  .need li { margin: 4px 0; }
  .cap { font-size: 14px; font-weight: 600; margin: 0 0 6px; }
  .cap.on { color: var(--good); } .cap.by { color: var(--accent-text); }
  .need .nets { display: flex; flex-wrap: wrap; gap: 8px 14px; margin: 0 0 16px; padding: 0; list-style: none; font-size: 15px; }
  .need .nets:last-child { margin-bottom: 0; }
  .need .nets li { display: inline-flex; align-items: center; gap: 7px; margin: 0; }
  .split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr); gap: 40px; align-items: start; }
  .shots { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; align-items: start; }
  .note { background: var(--surface-2); border-radius: 12px; padding: 14px 18px; font-size: 15px; }
  .note ul { margin: 0; padding-left: 18px; }
  .note li + li { margin-top: 4px; }
  .cards { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .net { padding: 20px 24px; }
  .net header { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
  .net h3 { font-size: 18px; margin: 0; }
  .net dl { margin: 0; }
  .net dt { font-size: 14px; font-weight: 600; color: var(--text-2); }
  .net dd { margin: 0 0 10px; }
  .net dd:last-child { margin-bottom: 0; }
  .short { list-style: none; margin: 0; padding: 4px 24px; }
  .short li { display: grid; grid-template-columns: 190px 1fr; gap: 4px 16px; padding: 15px 0; border-top: 1px solid var(--line); }
  .short li:first-child { border-top: 0; }
  .short b { display: inline-flex; align-items: center; gap: 9px; }
  .short span.t { color: var(--text-2); }
  h3.kind { font-size: 20px; margin: 34px 0 14px; }
  h3.kind:first-of-type { margin-top: 0; }
  .extra .panel { padding: 22px 26px; }
  .extra h3 { font-size: 18px; margin: 0 0 6px; }
  .extra p { margin: 0 0 10px; }
  .extra p:last-child { margin-bottom: 0; }
  .extra ol { margin: 0 0 10px; padding-left: 20px; }
  code { display: block; font: 14px/1.6 ui-monospace, 'SF Mono', Consolas, 'D2Coding', monospace; background: var(--surface-2); border-radius: 8px; padding: 8px 11px; margin: 6px 0; word-break: break-all; }
  .qa { padding: 4px 26px; }
  .qa details { border-top: 1px solid var(--line); }
  .qa details:first-child { border-top: 0; }
  .qa summary { cursor: pointer; font-weight: 600; padding: 16px 0; }
  .qa details p { margin: 0 0 18px; color: var(--text-2); }
  .menu { width: 1em; height: 1em; vertical-align: -.12em; stroke: currentColor; stroke-width: 2; stroke-linecap: round; fill: none; }
  @media (max-width: 760px) {
    .need, .split, .cards { grid-template-columns: minmax(0, 1fr); }
    .need > div + div { border-left: 0; border-top: 1px solid var(--line); }
    .split { gap: 12px; }
    .short { padding: 4px 20px; }
    .short li { grid-template-columns: 1fr; }
  }
  @media (max-width: 560px) { .shots { grid-template-columns: minmax(0, 310px); gap: 22px; } }
`,
    body: `
<div class="hero">
  <h1>내 SNS를 연결하고 글을 예약하는 방법</h1>
  <p class="lead">가입하고 첫 글을 예약하기까지 그대로 따라 하면 돼요.</p>
  <ul class="toc"><li><a href="#join">가입하기</a></li><li><a href="#connect">SNS 연결하기</a></li><li><a href="#post">글 예약하기</a></li><li><a href="#by-hand">직접 올리기</a></li><li><a href="#each">SNS마다 알아 둘 것</a></li><li><a href="#ai">AI와 함께 쓰기</a></li><li><a href="#help">막혔을 때</a></li></ul>
</div>

<div class="panel need">
  <div>
    <h2>이것만 있으면 돼요</h2>
    <ul>
      <li><b>Google 계정</b>: 올림에 가입할 때 써요.</li>
      <li><b>글을 올릴 내 SNS 계정</b></li>
      <li>개발자 등록이나 API 키는 필요 없어요.</li>
      <li>올림은 SNS 비밀번호를 받지 않아요.</li>
    </ul>
  </div>
  <div>
    <h2>쓸 수 있는 SNS</h2>
    ${auto.length ? `<p class="cap on">올림이 대신 올려요</p><ul class="nets">${auto.map((n) => `<li>${icon(n, 's')}${labelOf(n)}</li>`).join('')}</ul>` : ''}
    <p class="cap by">시간에 맞춰 직접 올려요</p><ul class="nets">${manual.map((n) => `<li>${icon(n, 's')}${labelOf(n)}</li>`).join('')}</ul>
  </div>
</div>

<section class="part" id="join">
  <h2>가입하기</h2>
  <p class="sub">Google 계정으로 바로 시작해요.</p>
  <div class="split">
    <ol class="do">
      <li><strong>${site.signup ? `<a href="${START_URL}">Google로 시작하기</a>를 눌러요` : '올림에 들어가요'}</strong><span>쓰고 싶은 Google 계정을 골라요.</span></li>
      <li><strong>동의하고 가입해요</strong><span>필수 세 칸에 체크하고 <span class="key">동의하고 가입하기</span>를 눌러요. 만 14세부터 가입할 수 있어요.</span></li>
      <li><strong>첫 브랜드를 만들어요</strong><span>브랜드는 SNS 계정을 묶어 두는 폴더 같은 거예요. 가게나 회사마다 하나씩 만들어요. 지금은 한 사람이 ${site.limits.brand_limit}개까지 만들 수 있어요.</span></li>
    </ol>
    <div class="shots">
      ${shot('login', 600, 988, "로그인 화면 아래쪽의 'Google로 시작하기' 단추", "로그인 화면에서도 시작할 수 있어요.")}
      ${shot('consent', 600, 1260, "가입 화면. 필수 동의 세 칸에 체크하고 '동의하고 가입하기'를 누른다", '세 칸에 체크하면 가입할 수 있어요.')}
    </div>
  </div>
</section>

<section class="part" id="connect">
  <h2>SNS 연결하기</h2>
  <p class="sub">메뉴에서 '계정 연결'을 누르고 SNS를 골라요. 휴대폰에서는 왼쪽 위 <svg class="menu" viewBox="0 0 16 16" role="img" aria-label="메뉴"><path d="M2 4h12M2 8h12M2 12h12"/></svg> 단추를 누르면 메뉴가 나와요.</p>
  <div class="split">
    <div>
      <ol class="do">
        <li><strong>'자동 게시'가 되는 곳은 로그인해요</strong><span><span class="key">○○에서 로그인</span>을 누르고, 그 SNS 화면에서 로그인한 뒤 '허용'을 눌러요.</span></li>
        <li><strong>'직접 게시'인 곳은 아이디만 적어요</strong><span>내 프로필 주소를 그대로 붙여 넣어도 돼요. 비밀번호는 묻지 않아요.</span></li>
      </ol>
      <div class="note"><ul>
        <li>'데모 계정'은 연습용이에요. 여기에 예약한 글은 실제로 올라가지 않아요.</li>
        <li>직접 게시로 쓰던 SNS에 자동 게시가 열리면, 계정 줄의 '자동 게시로 바꾸기'를 눌러 로그인만 하면 돼요. 예약해 둔 글은 그대로 이어져요.</li>
      </ul></div>
    </div>
    <div class="shots">
      ${shot('connect-auto', 640, 858, "Bluesky 계정 추가 창. '자동 게시'를 고르고 'Bluesky에서 로그인'을 누른다", '자동 게시는 로그인해서 연결해요.')}
      ${shot('connect-manual', 640, 885, "Instagram 계정 추가 창. '직접 게시'를 고르고 아이디를 적는다", '직접 게시는 아이디만 적어요.')}
    </div>
  </div>
</section>

<section class="part" id="post">
  <h2>글 예약하기</h2>
  <p class="sub">글 하나를 여러 SNS에 한꺼번에 예약할 수 있어요.</p>
  <div class="split">
    <div>
      <ol class="do">
        <li><strong>'플래너'에서 새 글을 열어요</strong><span><span class="key">새 게시물</span>을 눌러요.</span></li>
        <li><strong>올릴 계정을 골라요</strong><span>여러 개를 골라도 돼요.</span></li>
        <li><strong>글을 쓰고 사진이나 영상을 붙여요</strong><span>글 위의 계정 이름을 누르면 그 SNS에만 다른 글을 쓸 수 있어요.</span></li>
        <li><strong>시각을 고르고 '예약'을 눌러요</strong><span>바로 올리려면 <span class="key">지금 게시</span>를 눌러요.</span></li>
      </ol>
      <div class="note"><ul>
        <li>따로 바꾸지 않았다면 한국 시각이에요.</li>
        <li>올라가기 전에는 플래너에서 고치거나 지울 수 있어요.</li>
        <li>사진과 영상은 파일 하나에 50MB까지, 모두 합쳐 ${mb}MB까지 올릴 수 있어요. 가득 차면 플래너에서 지난 글을 지워 자리를 만들어요. SNS에 이미 올라간 글은 그대로 남아요.</li>
      </ul></div>
    </div>
    <div class="shots">
      ${shot('write', 640, 1298, '새 게시물 화면. 계정 두 개를 고르고 글을 썼다', '계정을 고르고 글을 써요.')}
      ${shot('schedule', 640, 526, "예약 시각을 고르고 오른쪽 아래 '예약' 단추를 누르는 화면", "시각을 고르고 '예약'을 눌러요.")}
    </div>
  </div>
</section>

<section class="part" id="by-hand">
  <h2>직접 올리기</h2>
  <p class="sub">'직접 게시'로 연결한 SNS는 정한 시간이 되면 이렇게 올려요.</p>
  <div class="split">
    <div>
      <ol class="do">
        <li><strong>플래너에서 '직접 게시 대기 보기'를 눌러요</strong><span>시간이 된 글이 있으면 플래너 위쪽에 알림이 떠요.</span></li>
        <li><strong>글을 복사하고 사진을 받아요</strong><span>휴대폰에서는 <span class="key">사진·영상 보내기</span>를 누르고 올릴 앱을 고르면 돼요. 글은 함께 복사돼요.</span></li>
        <li><strong>그 SNS에서 올려요</strong><span>복사한 글을 붙여 넣고 올려요.</span></li>
        <li><strong>'게시 완료'를 눌러요</strong><span>올린 글 주소를 적어 두면 나중에 바로 열 수 있어요.</span></li>
      </ol>
    </div>
    <div class="shots">
      ${shot('by-hand', 640, 1456, "직접 올리기 화면. 사진을 보내고 글을 복사한 뒤 '게시 완료'를 누른다", '사진과 글을 꺼내 바로 올려요.')}
    </div>
  </div>
</section>

<section class="part" id="each">
  <h2>SNS마다 알아 둘 것</h2>
  <p class="sub">여러 곳을 한꺼번에 고르면 글자 수와 사진 수는 가장 적은 곳에 맞춰요.</p>
  ${auto.length ? `<h3 class="kind">올림이 대신 올리는 곳</h3>
  <div class="cards">${auto.map((n) => `<article class="panel net"><header>${icon(n)}<h3>${labelOf(n)}</h3></header><dl><dt>준비할 것</dt><dd>${NET_GUIDE[n].need}</dd><dt>올릴 수 있는 것</dt><dd>${NET_GUIDE[n].post}</dd><dt>알아 둘 것</dt><dd>${NET_GUIDE[n].note}</dd></dl></article>`).join('')}</div>` : ''}
  <h3 class="kind">직접 올리는 곳</h3>
  <ul class="panel short">${manual.map((n) => `<li><b>${icon(n, 's')}${labelOf(n)}</b><span class="t">${NET_GUIDE[n].manual}</span></li>`).join('')}</ul>
</section>

<section class="part" id="ai">
  <h2>AI와 함께 쓰기</h2>
  <p class="sub">안 해도 되는 기능이에요. 필요할 때만 켜세요.</p>
  <div class="cards extra">
    <div class="panel">
      <h3>글 초안과 답장 초안 받기</h3>
      <p>'AI · MCP' 화면에서 Claude나 Grok을 고르고 내 API 키를 넣으면 켜져요.</p>
      <p>키는 <a href="https://console.anthropic.com/settings/keys">Claude 콘솔</a>이나 <a href="https://console.x.ai">Grok 콘솔</a>에서 만들어요. 요금은 쓴 만큼 그 회사가 청구해요. 매달 내는 구독 요금과는 따로예요.</p>
    </div>
    <div class="panel">
      <h3>Claude에게 예약 맡기기</h3>
      <ol>
        <li>'AI · MCP' 화면에서 <b>키 만들기</b>를 눌러 올림 키를 만들어요.</li>
        <li>Claude의 커넥터 설정에서 커스텀 커넥터를 추가하고 이 주소를 넣어요.<code>${escapeHtml(site.baseUrl)}/mcp</code></li>
        <li>로그인 방식은 <b>API key</b>, 보내는 방식은 <b>Authorization: Bearer</b>를 고르고 올림 키를 넣어요.</li>
      </ol>
      <p>이제 Claude에게 "다음 주 화요일 저녁 7시에 신메뉴 글 예약해 줘"라고 말하면 돼요.</p>
    </div>
  </div>
</section>

<section class="part" id="help">
  <h2>막혔을 때</h2>
  <p class="sub">궁금한 것을 누르면 답이 열려요.</p>
  <div class="panel qa">
    <details open><summary>연결이 끊겼어요</summary><p>'계정 연결'에서 그 계정의 '다시 연결'을 누르고 로그인하면 돼요. 예약한 글과 지난 기록은 그대로 남아요. SNS 비밀번호를 바꿨거나 연결 기간이 끝나면 이런 일이 생겨요.</p></details>
    <details><summary>예약한 글이 안 올라갔어요</summary><p>플래너에서 그 글을 열면 까닭이 적혀 있어요. 확인한 뒤 '실패한 계정 다시 시도'를 누르면 실패한 곳에만 다시 올려요. '직접 게시'로 연결한 곳은 저절로 올라가지 않으니 위의 '직접 올리기'를 봐 주세요.</p></details>
    <details><summary>왜 어떤 SNS는 직접 올려야 하나요?</summary><p>SNS가 허락하지 않았거나 아직 심사를 받고 있어서예요. 네이버 블로그는 글을 대신 올리는 공식 기능이 없고, X는 사용료를 받아요.</p></details>
    <details><summary>다른 사람이 내 글을 볼 수 있나요?</summary><p>다른 회원은 볼 수 없어요. 운영자의 관리 화면에도 이름, 이메일, 가입일, 최근 로그인, 브랜드 수, 저장 용량만 나와요.</p></details>
    <details><summary>SNS 연결을 끊고 싶어요</summary><p>'계정 연결'에서 그 계정의 휴지통 단추를 눌러요. 올림에 쌓인 숫자와 기록은 지워지지만, SNS에 이미 올라간 글은 그대로 남아요.</p></details>
    <details><summary>탈퇴하고 싶어요</summary><p>'설정 → 내 계정 → 계정 삭제(탈퇴)'에서 할 수 있어요. 브랜드, 글, 사진, 키가 모두 지워져요.</p></details>
  </div>
</section>`,
  })
}
