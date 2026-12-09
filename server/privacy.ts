// 개인정보처리방침(/privacy). 가입할 때 이 판(PRIVACY_VERSION)에 동의를 받고, 동의한 판과 때를 사용자에게 남긴다.
// 운영자 이름과 문의 이메일은 관리자가 설정 > 사용자 > 가입 설정에서 넣는다.
// 올림이 실제로 다루는 정보(코드 기준)를 그대로 적었다. 운영 방식(백업, 네트워크 제공자 등)이 다르면 운영자가 확인해야 한다.
// 내용을 크게 바꾸면 PRIVACY_VERSION을 올린다.

export const PRIVACY_VERSION = '2026-12-07'

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

/** operator: 관리자가 넣은 운영자(개인정보 보호책임자) 이름과 문의 이메일 */
export function privacyHtml(operator: { name: string; email: string }): string {
  const name = escape(operator.name || '(운영자가 아직 정하지 않았습니다)')
  const email = operator.email ? `<a href="mailto:${escape(operator.email)}">${escape(operator.email)}</a>` : '(운영자가 아직 정하지 않았습니다)'
  const sections: [string, string][] = [
    ['1. 처리하는 개인정보', `
      <p>올림은 소셜 미디어 계정을 한곳에서 예약·게시·분석하는 서비스입니다. 서비스를 제공하는 데 필요한 아래 정보만 처리합니다.</p>
      <ul>
        <li><b>가입·로그인</b>: Google 계정의 이메일 주소, 이름, Google 계정 고유 번호. 비밀번호를 따로 만들면 비밀번호를 되돌릴 수 없게 바꾼 값(해시)만 둡니다.</li>
        <li><b>이용자가 넣는 정보</b>: 브랜드 이름·소개·글쓰기 안내, 연결한 소셜 계정의 아이디와 로그인 정보(토큰 또는 앱 비밀번호, 암호화), 쓰거나 예약한 글과 사진·영상, 스마트 링크 페이지 내용, 리포트, 비교하려고 넣은 공개 계정 아이디, AI API 키(암호화), MCP에 쓰는 올림 API 키(해시).</li>
        <li><b>연결한 소셜 계정에서 가져오는 정보</b>: 프로필(이름·사진·팔로워 수), 게시물과 반응 지표, 댓글·멘션·메시지. 댓글·메시지에는 그것을 쓴 다른 사람의 공개 아이디·이름·프로필 사진과 내용이 들어 있습니다.</li>
        <li><b>이용하면서 생기는 정보</b>: 마지막 로그인 시각, 활동 기록(예: 글 예약, 계정 연결), 로그인 상태를 지키는 쿠키, 비밀번호 찾기를 요청한 곳의 IP 주소.</li>
        <li><b>스마트 링크 방문 통계</b>: 날짜별 조회·클릭 수만 셉니다. 방문한 사람을 알아볼 수 있는 정보는 저장하지 않습니다.</li>
      </ul>`],
    ['2. 처리하는 목적', `
      <ul>
        <li>회원 확인과 로그인, 비밀번호 찾기 메일 보내기</li>
        <li>이용자가 연결한 소셜 계정에 글 예약·게시, 지표 분석, 댓글·메시지 모아 보기와 답장, 리포트와 스마트 링크 제공</li>
        <li>이용자가 넣은 AI API 키로 글 초안·다듬기·성과 정리·답장 초안·리포트 요약 만들기</li>
        <li>부정 이용 막기와 서비스 안정 운영(로그인 시도 제한, 활동 기록)</li>
      </ul>`],
    ['3. 보관 기간과 파기', `
      <p>이용자가 탈퇴(설정 &gt; 내 계정 &gt; 계정 삭제)하거나 운영자가 계정을 지우면 위의 정보를 지체 없이 지웁니다. 브랜드와 그 아래 글·지표·댓글·리포트, 올린 사진·영상 파일, API 키, 활동 기록이 함께 지워집니다.</p>
      <p>Threads·Instagram·Facebook 쪽에서 올림 연결을 끊으면 그 계정의 로그인 정보(토큰)를 바로 지우고, 그쪽에서 데이터 삭제를 요청하면 그 계정과 가져온 지표·게시 기록을 지웁니다.</p>
      <p>Google 로그인 뒤 가입을 마치지 않은 정보는 30분 뒤 지웁니다. 관계 법령에서 보관을 정한 경우에는 그 기간 동안만 따로 보관합니다. 운영자가 데이터를 백업해 두는 경우, 지운 정보가 백업에는 그 백업을 지울 때까지 남을 수 있습니다.</p>`],
    ['4. 다른 곳으로 보내는 경우와 국외 이전', `
      <p>운영자는 이용자의 개인정보를 다른 사람에게 팔거나 넘기지 않습니다. 다만 이용자가 직접 요청한 기능을 쓰면, 그 기능에 필요한 정보가 아래 회사로 전송됩니다. 그 기능을 쓰지 않으면 전송되지 않습니다.</p>
      <ul>
        <li><b>이용자가 연결한 소셜 네트워크</b>(예: Bluesky, Meta Platforms, Inc.(미국)의 Threads·Instagram·Facebook, LinkedIn Corporation(미국)의 LinkedIn, Google LLC(미국)의 YouTube, TikTok Pte. Ltd.(싱가포르)의 TikTok, Pinterest, Inc.(미국)의 Pinterest): 연결한 계정으로 글·사진·영상과 답장을 올리고 지표·댓글을 가져올 때. 각 네트워크의 정책을 따릅니다.</li>
        <li><b>YouTube</b>: YouTube 채널을 연결하면 올림은 YouTube API 서비스를 사용합니다. 이용자는 <a href="https://www.youtube.com/t/terms">YouTube 서비스 약관</a>에 따르며, Google이 다루는 정보는 <a href="https://policies.google.com/privacy">Google 개인정보처리방침</a>을 따릅니다. 올림의 접근 권한은 올림의 계정 연결 화면에서 연결을 해제하거나 <a href="https://myaccount.google.com/permissions">Google 계정의 보안 설정(서드 파티 연결)</a>에서 언제든 거둘 수 있습니다. 올림에서 연결을 해제하면 Google에 토큰 취소를 바로 요청하고, 받아 온 채널·영상 정보는 함께 지웁니다.</li>
        <li><b>AI 회사</b>: AI 기능을 쓸 때, 그 작업에 필요한 내용(브랜드 소개, 쓴 글, 지표 요약, 답장할 댓글 등)을 이용자의 API 키로 보냅니다. Anthropic PBC(미국, Claude) 또는 X.AI Corp.(미국, Grok) 가운데 이용자가 고른 곳입니다. 보관과 이용은 이용자가 그 회사와 맺은 약관을 따릅니다.</li>
        <li><b>Google LLC</b>(미국): Google 로그인을 확인할 때. 운영자가 Gmail로 메일을 보내도록 정해 두었으면 비밀번호 찾기 메일(받는 이메일 주소와 임시 비밀번호)도 Google을 거쳐 보냅니다.</li>
        <li><b>네트워크 제공자</b>: 올림은 운영자의 컴퓨터에서 돌아가며, 인터넷 연결을 위해 네트워크 제공자(예: Cloudflare, 미국)를 거칠 수 있습니다. 이때 접속 정보(IP 주소 등)와 주고받는 내용이 암호화된 채 그 회사의 서버를 지납니다.</li>
      </ul>
      <p>이 전송은 이용자가 해당 기능을 쓸 때 인터넷(암호화된 연결)으로 이루어집니다. 원하지 않으면 해당 기능을 쓰지 않거나 계정 연결을 끊으면 됩니다.</p>`],
    ['5. 이용자의 권리', `
      <p>이용자는 언제든 자기 정보를 보고, 고치고, 지울 수 있습니다. 대부분은 화면에서 바로 할 수 있고(계정 삭제는 설정 &gt; 내 계정), 그 밖의 열람·정정·삭제·처리정지 요구는 아래 문의 이메일로 보내 주세요. 지체 없이 처리하고 결과를 알려 드립니다.</p>
      <p>만 14세 미만은 가입할 수 없습니다.</p>`],
    ['6. 쿠키', `
      <p>로그인을 유지하는 쿠키(14일)와, Google 로그인·가입 중에 잠깐 쓰는 쿠키만 씁니다. 광고나 방문 분석을 위한 쿠키는 쓰지 않습니다. 화면 밝기와 마지막으로 고른 브랜드는 이용자의 브라우저에만 저장합니다.</p>`],
    ['7. 안전하게 지키는 방법', `
      <ul>
        <li>비밀번호는 되돌릴 수 없게 바꿔(해시) 둡니다. 소셜 계정 로그인 정보, AI API 키, 메일 서버 비밀번호는 AES-256-GCM으로 암호화하고, 암호를 푸는 열쇠는 따로 잠가 둡니다.</li>
        <li>로그인 쿠키와 API 키는 해시만 저장합니다. 외부에서는 암호화된 연결(https)로만 접속합니다.</li>
        <li>사용자마다 자기 브랜드와 그 데이터만 볼 수 있습니다. 운영자도 관리 화면에서 사용자 목록(이름·이메일·가입일·브랜드 수·저장 용량)만 봅니다.</li>
      </ul>`],
    ['8. 개인정보 보호책임자', `
      <p>이름: ${name}<br>문의: ${email}</p>`],
    ['9. 권익 침해 구제', `
      <p>개인정보 침해로 상담이 필요하면 아래 기관에 문의할 수 있습니다.</p>
      <ul>
        <li>개인정보침해 신고센터(한국인터넷진흥원): 국번 없이 118, privacy.kisa.or.kr</li>
        <li>개인정보 분쟁조정위원회: 1833-6972, www.kopico.go.kr</li>
        <li>대검찰청: 국번 없이 1301, www.spo.go.kr</li>
        <li>경찰청: 국번 없이 182, ecrm.police.go.kr</li>
      </ul>`],
    ['10. 시행일과 바뀔 때', `
      <p>이 방침은 ${PRIVACY_VERSION}부터 적용합니다. 내용을 바꾸면 이 페이지에 알리고, 중요한 내용이 바뀌면 다시 동의를 받습니다.</p>`],
  ]
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>개인정보처리방침 · 올림</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font-family: Pretendard, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; line-height: 1.75; background: #f6f6f8; color: #1b1b1f; }
  main { max-width: 760px; margin: 0 auto; padding: 40px 20px 80px; }
  h1 { font-size: 26px; margin: 0 0 6px; }
  h2 { font-size: 18px; margin: 32px 0 8px; }
  .meta { color: #6b6b76; font-size: 14px; margin: 0 0 24px; }
  ul { padding-left: 20px; }
  li { margin: 6px 0; }
  a { color: #4b3bcf; }
  @media (prefers-color-scheme: dark) {
    body { background: #141416; color: #ececf1; }
    .meta { color: #a1a1ab; }
    a { color: #a99cff; }
  }
</style>
</head>
<body>
<main>
<h1>개인정보처리방침</h1>
<p class="meta">올림 · 시행일 ${PRIVACY_VERSION} · 운영자 ${name}</p>
${sections.map(([title, body]) => `<section><h2>${title}</h2>${body}</section>`).join('\n')}
</main>
</body>
</html>`
}
