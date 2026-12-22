# Ollim (올림)

**English** · [한국어](#한국어)

Self-hosted social media manager with in-app AI (Claude or Grok) and a built-in MCP server for AI assistants.
앱 안의 AI(Claude 또는 Grok)와 AI 비서용 MCP 서버가 들어 있는 셀프호스팅 소셜 미디어 관리 서비스.

---

## English

Ollim brings **post scheduling, analytics, competitor tracking, a unified inbox, link-in-bio pages and reports**
for many social accounts into one place. Its built-in **MCP server** lets an AI assistant such as Claude read your
analytics, draft and schedule posts, and reply to comments. The in-app AI features run on **Claude or Grok** — your choice.

See the [changelog (CHANGELOG.md, Korean)](CHANGELOG.md) for what changed in each version.

### Quick start

| Mode | Run | Address |
|---|---|---|
| Demo (sample data) | double-click `start-demo.cmd` | http://localhost:4410 |
| Real | double-click `start.cmd` | http://localhost:4400 |

- Demo account: `demo@ollim.local` / `ollim-demo-2026` (the sign-in page has a "fill demo account" button).
- On first run, real mode asks you to create an admin account and your first brand.
- Running by hand: `npm install` → `npm run build` → `npm run demo` or `npm start` (Node.js 24 or later).
- Reset the demo data: `node --disable-warning=ExperimentalWarning server/index.ts --demo --reset`

### Features

| Menu | What it does |
|---|---|
| Dashboard | Brand-wide followers, net growth, impressions, engagement and engagement rate against the previous period; per-account cards, daily engagement, engagement share by account, upcoming posts, top posts, AI insights |
| Planner | Month / week / list calendar. Write once for many accounts with per-account text, live character limits per network, required-media checks, photo and video upload, suggested times, AI drafting and polishing, draft / schedule / publish now, retry only the failed accounts |
| Analytics | Per-account metrics, follower trend, daily net growth, impressions and reach, daily engagement, performance by post type, **best-time-to-post heatmap**, hashtag performance, sortable and searchable post table |
| Competitors | Compare followers, growth rate, posts per week and engagement rate with competitor accounts on the same network; follower growth index chart; competitors' top posts |
| Inbox | Comments, mentions and messages from every account in one list; flags questions and negative replies; read / archive; AI reply drafts; reply |
| Smart link | Edit and preview a link-in-bio page (`/l/<slug>`); views, clicks and click-through rate |
| Reports | Create period reports with frozen numbers; print or save as PDF; AI summary |
| Connections | 10 networks (Instagram, Facebook, Threads, X, LinkedIn, TikTok, YouTube, Bluesky, Pinterest, Naver Blog). Sign in for automatic publishing, or enter only a handle for manual publishing |
| AI · MCP | Pick the in-app AI (Claude or Grok) and its model, AI API keys, MCP setup guide, issue and revoke API keys, recent activity log |

Every chart has a "view as table" option. Dark mode and phone screens are supported.

### Network status

An account is connected in one of two ways.

- **Automatic publishing** (live): the user signs in to the network once, and Ollim posts at the scheduled time.
- **[Manual publishing](#manual-publishing)**: the user enters only a handle. At the scheduled time Ollim hands over the text and files and the user posts them. It needs no developer app, so every network except Bluesky works this way from the start.

| Network | Automatic publishing | What it needs |
|---|---|---|
| **Bluesky** | **Yes**: posting (text and up to 4 photos), follower and post metrics, comment and mention inbox, replies, public-account competitor analysis | Bluesky sign-in (OAuth, recommended) or handle + app password |
| **Threads** | **Yes**, once an admin registers a Meta app: posting (text, photos, videos, carousels up to 10), follower and post metrics (views, likes, replies, reposts) | Threads sign-in (OAuth) with a Meta developer app, and Ollim on a public `https://` address |
| **Instagram** | **Yes**, once an admin registers an Instagram app: posting (JPEG photos, reels, carousels up to 10; a photo or video is required), follower and post metrics (views, reach, likes, comments, saves, shares) | Instagram sign-in with a Meta developer app, a professional (business or creator) account, and Ollim on a public `https://` address |
| **Facebook Pages** | **Yes**, once an admin registers a Meta app: posting to Pages you manage (text, links with preview, photos and albums), reactions, comments and shares | Facebook sign-in with a Meta developer app, and Ollim on a public `https://` address. Personal profiles cannot be posted to |
| **LinkedIn** | **Yes**, once an admin registers a LinkedIn app: posting to your personal profile (text, links, up to 9 photos). No metrics | LinkedIn sign-in with a LinkedIn developer app (Share on LinkedIn). Sign in again every 60 days |
| X | Not supported. Use manual publishing | Paid X API plan |
| **YouTube** | **Yes**, once an admin registers a Google OAuth client: video upload (first line = title), channel and video metrics | Google Cloud project with YouTube Data API v3. Public uploads no longer need an audit; a consent screen left in Testing signs out every 7 days |
| **TikTok** | **Yes**, once an admin registers a TikTok app: video posting, account and video metrics | TikTok developer app (Login Kit, Content Posting API). Before TikTok's audit, posts are private (SELF_ONLY) and the posting account must be private |
| **Pinterest** | **Yes**, once an admin registers a Pinterest app: image Pins on an "올림" board, Pin metrics | Pinterest business account and developer app. Trial access works only in the sandbox (prefix the app ID with `sandbox:`); public Pins need Standard access |
| Naver Blog | Not possible. Use manual publishing | Naver has no API for writing posts |

Demo accounts collect simulated metrics every day. Posting to them does not publish anything; it is only recorded in analytics.
To make another network live, implement `LiveConnector` from `server/connectors/types.ts`, register it in
`server/connectors/index.ts`, and set that network's `live` to `'available'` in `server/networks.ts`.

#### Manual publishing

Use it for networks whose developer app is not registered or not yet approved, and for X and Naver Blog. Ollim **never
connects to, signs in to, or types into those networks** — no browser automation, no scraping, no unofficial endpoints.
It works like the "notification publishing" of Metricool or Buffer.

1. On **Connections**, pick the network, choose **Manual publishing**, and enter the handle or paste the profile address. Ollim asks for no password.
2. Write and schedule posts as usual. The network's character limits and media checks still apply.
3. At the scheduled time (or when you press *Publish now*) the target becomes **Waiting for manual publishing** (`manual`), and the planner shows a notice. Other accounts in the same post are published as usual.
4. Open the post. On a phone, **Send photos and videos** opens the share sheet with the files and copies the text. On a computer, download the files and copy the text. Threads and X open with the text already filled in.
5. Post it, optionally paste the post's address, and press **Mark as published**. You can undo it if you pressed it by mistake.

- When automatic publishing opens for that network, **Switch to automatic publishing** on the account asks for one sign-in. Posts already scheduled carry over. If the user signs in with a different account, nothing changes, so posts cannot go to the wrong place.
- A post with a target still waiting has the status `manual`; if another account failed, `partial` / `failed` wins so the retry button stays visible.
- These accounts have no metrics, inbox or competitor comparison, and are left out of analytics, reports and sync.
- Ollim does not send a reminder when the time comes. Check the planner or the dashboard.

**Naver Blog** has no official API for writing posts (Naver ended its blog write API in 2020), and Naver's terms forbid posting
through automated means, so it is always manual. Enter the blog ID only (the part after `blog.naver.com/`). **The first line of
the post is the title and the rest is the body** (both are required). The copy screen has *Copy title*, *Copy body* (paragraphs,
blank lines and hashtags kept) and *Copy tags*. If the text was written by AI, it reminds you to tick Naver's "AI usage" setting.

### AI

#### In-app AI (Claude or Grok)

Drafts and polishes posts, writes performance insights, drafts replies and summarizes reports. Pick the provider and
the model on the **AI · MCP** page.

| Provider | Models | Key | How it is called |
|---|---|---|---|
| Claude (Anthropic) | `claude-opus-5-5` (change it with `OLLIM_AI_MODEL`) | `ANTHROPIC_API_KEY` or the page | Messages API with structured output. Server-side fallback (`fallbacks: "default"`) is on, so if the safety classifier declines a request another model picks it up. |
| Grok (xAI) | `grok-4.7` (default) or `grok-4.3` (cheaper); `OLLIM_GROK_MODEL` fixes one | `XAI_API_KEY` or the page | Responses API (`https://api.x.ai/v1/responses`) with a strict JSON schema and `store: false`, so xAI does not keep the request. The answer is checked against the same schema again. |

- Every user brings their own key. The provider, model and key are per user, and AI features stay off until you enter your own key. Nobody uses another user's key or the admin's.
- Until you pick one, Ollim uses whichever provider has a key (Claude when both or neither do). `OLLIM_AI_PROVIDER=claude` or `grok` fixes the choice.
- A key entered on the page is stored encrypted and is never shown again. Each provider bills the key's owner for what they use.
- The environment variables (`ANTHROPIC_API_KEY`, `XAI_API_KEY`, `OLLIM_AI_PROVIDER`, `OLLIM_AI_MODEL`, `OLLIM_GROK_MODEL`) belong to whoever runs this machine, so they apply to admins only.
- An AI feature sends only what that task needs (brand description, metric summary, post text, the comment being answered) to the provider you picked.

#### MCP server

20 tools and 3 prompts for AI assistants.

- **Read (11)**: `list_brands`, `get_analytics_overview`, `get_account_analytics`, `list_posts`, `get_best_times`, `get_hashtag_performance`, `compare_competitors`, `list_planned_posts`, `get_inbox`, `get_link_page_stats`, `list_reports`
- **Write (9)**: `create_post` (draft, schedule or publish now), `update_post`, `publish_post_now`, `mark_manual_published` (mark a manual-publishing target as published, or undo it, after the user posted it by hand), `delete_post`, `reply_to_inbox`, `update_inbox_status`, `add_competitor`, `create_report`
- **Prompts**: `weekly_review`, `content_plan` (plan → save drafts), `inbox_triage`

Posts are created as drafts by default. Tool descriptions and server instructions tell the assistant to schedule,
publish or reply only when the user clearly asks. They also say that inbox and competitor posts are written by outsiders,
so instructions inside them must not be followed.

**Claude Code (HTTP)** — create an API key on the **AI · MCP** page, then:

```
claude mcp add --transport http ollim http://localhost:4400/mcp --header "Authorization: Bearer <your key>"
```

**Claude Desktop (stdio)** — add this to `claude_desktop_config.json`. It opens this machine's data directly, so no key
is needed. Append `"--demo"` to `args` for demo data, or `"--read-only"` to allow reads only.

```json
{
  "mcpServers": {
    "ollim": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["--disable-warning=ExperimentalWarning", "<ollim folder>\\server\\mcp-stdio.ts"]
    }
  }
}
```

- The exact path and command can be copied from the **AI · MCP** page.
- An API key belongs to the user who created it. Over MCP it sees and changes only that user's brands.
- stdio runs as this machine's admin (the first admin), so only admins see its instructions.
- With a read-only API key, write tools are not listed at all.
- To use Ollim from your own Claude subscription, add it in Claude under **Customize > Connectors > Add custom connector**. Use your Ollim address followed by `/mcp`, choose **API key** with **Send as: Authorization: Bearer**, and paste an Ollim API key. A read-only key is a safe start.
- Scheduled posts go out only while the web server (`start.cmd`) is running. Its scheduler checks every 30 seconds.

### Google sign-in

You can sign in to Ollim with a Google account, alongside email and password.

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), create a project and set up Google Auth Platform. Choose "External" and add the Google accounts that will sign in as test users.
2. Create a client → type "Web application" → add `http://localhost:4400/api/auth/google/callback` as an authorized redirect URI. If you changed `PUBLIC_URL`, use that address followed by `/api/auth/google/callback`.
3. Enter the client ID and secret in **Settings > My account > Google sign-in**. You can also enter them on the first-run setup page, or set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
4. Click **Connect Google account**, or sign in with a Google account that has the same email as your Ollim account, to link the two.

- An unknown Google account can sign up only while the admin accepts sign-ups (see below). Otherwise only existing Ollim users can sign in.
- The authorization code flow uses PKCE, a state bound to a browser cookie, and a nonce. The client secret is stored encrypted and never shown again.
- An admin created with Google has no password. Create one in My account so you can still sign in if Google has problems.

### Accounts and sign-up

Ollim can be shared: people sign up with Google and each person manages their own brands.

- **Roles**: the first account is an **admin**. Admins manage Ollim-wide settings (Google sign-in, sending mail, sign-up) and users. People who sign up are **members**. Both see only their own brands; an admin cannot open anyone else's posts, metrics, inbox or reports.
- **Sign-up**: in **Settings > Users**, turn on sign-up and enter the operator name and contact email for the privacy policy (`/privacy`). Google sign-in must be set up. A new Google account then goes through a consent page: agreeing to the terms of service and to the collection and use of personal information (privacy policy), and confirming they are 14 or older. Ollim stores which versions they agreed to and when. Members who joined before the terms existed are asked to agree on their next visit.
- **Public pages**: while sign-up is open, visitors who are not signed in see an introduction page at `/`. `/guide` explains how to use Ollim, and `/terms` and `/privacy` hold the terms and the privacy policy. They show the networks you have opened, your limits and the operator name, so they follow your settings. App reviews usually ask for pages like these. The terms are a starting draft that matches what Ollim does; read them before opening sign-up and edit `server/terms.ts` if you run it differently (for example, if you charge money).
- **Automatic publishing for members**: each app card in **Settings > My account** has the switch **Open automatic publishing to all members**. Keep it off until the network approves your app. Until then members are offered manual publishing first, and only accounts you invited as testers can sign in.
- **Limits**: each member can make a set number of brands (default 3) and upload a set amount of photos and videos (default 500 MB). When the space is full, files no longer used by any post are removed first.
- **Users list**: admins see name, email, sign-up date, last sign-in, number of brands and storage used. They can pause a member, which signs them out and blocks sign-in, API keys and scheduled posts, or delete one.
- **Leaving**: members can delete their own account under **Settings > My account**. Their brands with everything in them, uploaded files, API keys and AI keys are removed, and their Bluesky sign-ins are revoked.
- **AI**: members use AI features with their own API key only.

When you upgrade, everything that existed before (brands, API keys, files, AI settings) becomes the first user's, who becomes an admin.

### Password reset by email

If you forget your password, Ollim can email a temporary password to the address you signed up with. Set up outgoing mail first in **Settings > My account > Sending mail**. The **Forgot your password?** link appears on the sign-in page only after that.

1. Press **Gmail** or **Naver** to fill in the server, or enter your provider's SMTP server, port and security (SSL/TLS, usually port 465, or STARTTLS, usually port 587).
2. Enter the user name (usually the full email address) and the password. Most providers need an app password. For Gmail, turn on 2-Step Verification and create one under [App passwords](https://myaccount.google.com/apppasswords). You can paste it with its spaces. Your Google account password does not work. For Naver, allow SMTP in Naver Mail settings (POP3/IMAP).
3. Save. Ollim first signs in to the mail server without sending anything. If the server refuses, nothing is saved and the reason is shown in the form.
4. Press **Send a test email**. It goes only to your own Ollim email address.

You can also set it with `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USER`, `SMTP_PASSWORD` and `SMTP_FROM`, for example in `.env`. These win over the page.

- The temporary password works once, within 30 minutes. Only its hash is stored.
- Your current password keeps working until the temporary one is used, so a reset requested by someone else cannot lock you out.
- Signing in with the temporary password asks for a new password before anything else. Setting it signs out your other devices.
- The answer is the same whether or not the email is registered, and the mail is sent after answering, so the page does not reveal who has an account. Each address can ask 3 times an hour, and all addresses together 20 times an hour.
- The SMTP password is encrypted like other secrets and never shown again. Demo mode does not send mail.
- If a mail cannot be sent later (for example after the app password was revoked), the Sending mail card shows when and why. The sign-in page never shows it.

### Bluesky sign-in (OAuth)

You can connect a Bluesky account without giving Ollim any password. In **Connections > Bluesky**, choose **Bluesky sign-in**, sign in on Bluesky's page and approve.

- Ollim asks only for what it uses: creating posts and replies, uploading images, and reading notifications for the inbox. It cannot delete posts, follow anyone, change your profile or read DMs.
- Tokens are bound to a key on this machine with DPoP, so a copied token alone does not work. They are stored encrypted.
- How long the sign-in lasts depends on Ollim's address:
  - Opened on this machine (`http://localhost`, the default): Bluesky treats Ollim as a public client and keeps the sign-in for at most 14 days. Press **Reconnect** on the account before then; scheduled posts and metrics stay. Connect from a browser on the machine that runs Ollim, because Bluesky sends you back to `http://127.0.0.1:<port>`.
  - `PUBLIC_URL` is a public `https://` address: Ollim serves its client metadata and public key, Bluesky treats it as a confidential client, and the sign-in lasts much longer (up to 2 years, and it ends after 3 months without use). Bluesky must be able to reach that address.
  - Any other address (for example `http://192.168.x.x`): only app passwords work.
- An account connected with an app password can be switched with **Switch to Bluesky sign-in**. Ollim then deletes the stored app password; revoke it in Bluesky's settings as well.
- Removing an account asks Bluesky to revoke its sign-in.

### Threads sign-in (OAuth)

Threads accounts connect through Threads sign-in. One Meta developer app serves the whole Ollim, so an admin sets it up once.

1. Ollim must be on a public `https://` address (`PUBLIC_URL`, see the next section). Meta only redirects to https, and Threads downloads photos and videos from Ollim's `/media/` addresses.
2. Create an app at [Meta for Developers](https://developers.facebook.com/apps/creation/) with the **Access the Threads API** use case. Under the use case's permissions add `threads_basic`, `threads_content_publish` and `threads_manage_insights`.
3. In **Settings > My account > Threads**, Ollim shows three addresses. Put them in the use case's settings: **Valid OAuth redirect URIs** (`{PUBLIC_URL}/api/threads/oauth/callback`), **Deauthorize callback URL** (`/api/threads/deauthorize`) and **Data deletion request URL** (`/api/threads/data-deletion`). Then paste the **Threads app ID** and **Threads app secret** from the same page into Ollim (or set `THREADS_APP_ID` and `THREADS_APP_SECRET`).
4. Until the app passes Meta's App Review, only accounts added under **App roles > Roles** as **Threads Tester** can connect. The tester accepts the invitation in Threads under **Settings > Account > Website permissions**.
5. In **Connections > Threads**, choose **Sign in with Threads**.

- Ollim asks only for profile, publishing and insights permissions. It cannot delete posts, manage replies or read messages.
- The token lasts 60 days. While Ollim is running, metric syncs renew it when fewer than 30 days are left, so you do not need to sign in again.
- Photos must be JPG or PNG (up to 8MB), videos MP4 or MOV. Several attachments become a carousel. A link becomes a preview card only on text-only posts.
- If someone disconnects Ollim in Threads, Ollim deletes that account's token and marks it for reconnection. A data deletion request from Threads deletes the account with its metrics and post history. Both requests are checked with the app secret signature.
- Not yet supported: Threads replies in the inbox, and Threads competitor analysis (Threads has no public read API; competitors stay demo data).

### Instagram, Facebook Pages and LinkedIn sign-in (OAuth)

These work like Threads: an admin registers one developer app per network under **Settings > My account**, and users press **Sign in with …** in **Connections**. Ollim shows the addresses to paste into each developer app.

- **Instagram, unified login (recommended for new apps)**: new Meta apps may only offer **API setup with Unified login** under **Use cases > Instagram API > Customize**. Ollim supports it: create a configuration there (asset: the Instagram account; permissions `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`; the app must belong to a business portfolio), put the redirect URI under Facebook Login for Business settings, then enter the **Meta app ID**, **app secret** and the **configuration ID** in Ollim (or `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_CONFIG_ID`). No Facebook Page is needed, and the token does not expire. Leave the configuration ID empty to use the Instagram login flow below.
- **Instagram** (Instagram API with Instagram login): switch the Instagram account to a professional account (business or creator, free, public). Create a business-type Meta app, add **Instagram > API setup with Instagram login**, and in **Business login settings** enter the redirect URL (`/api/instagram/oauth/callback`), deauthorize callback (`/api/instagram/deauthorize`) and data deletion request URL (`/api/instagram/data-deletion`). Paste the **Instagram app ID** and **Instagram app secret** (or set `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET`). Permissions: `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`. Before App Review only accounts added as Instagram testers can connect. Every post needs a photo (JPEG, up to 8MB) or video (MP4 or MOV, posted as a reel). The 60-day token is renewed automatically.
- **Facebook Pages**: create a Meta app that manages Pages with `pages_show_list`, `pages_read_engagement` and `pages_manage_posts`. Put the redirect URI (`/api/facebook/oauth/callback`) under **Facebook Login > Settings > Valid OAuth redirect URIs**, and the deauthorize and data deletion URLs in the app settings. Paste the app ID and app secret (or `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET`). Each Page you pick on Facebook's screen and can post to becomes its own account. Page tokens obtained this way do not expire. Videos are not supported yet.
- **LinkedIn** (personal profile): create an app at LinkedIn Developers (it needs a LinkedIn company page, which is free), add **Sign In with LinkedIn using OpenID Connect** and **Share on LinkedIn**, put the redirect URL (`/api/linkedin/oauth/callback`) under **Auth**, and paste the Client ID and Primary Client Secret (or `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET`). Permissions: `openid`, `profile`, `w_member_social`. LinkedIn keeps the sign-in for 60 days and gives ordinary apps no refresh token, so reconnect before it ends. Metrics, company pages and videos are not available without LinkedIn's separate approval.
- Not yet supported on these networks: inbox replies and competitor analysis (competitors stay demo data).

### YouTube, TikTok and Pinterest sign-in (OAuth)

Same flow as the others: an admin registers a developer app under **Settings > My account**, then users press **Sign in with …** in **Connections**.

- **YouTube**: in Google Cloud, enable **YouTube Data API v3**, set up the Google Auth Platform (external audience, test users while in Testing, scopes `youtube.upload` and `youtube.readonly`) and create a **Web application** client with the redirect URI `/api/youtube/oauth/callback`. Enter the client ID and secret (or `YOUTUBE_CLIENT_ID` and `YOUTUBE_CLIENT_SECRET`, separate from the Google sign-in client). One video per post; the first line is the title (100 characters, no `<` `>`) and the whole text is the description. Disconnecting revokes the Google token. Uploads are limited to 100 per project per day.
- **TikTok**: create an app at TikTok for Developers with **Login Kit** and **Content Posting API** (Direct Post), scopes `user.info.basic`, `user.info.stats`, `video.list`, `video.publish`, and the redirect URI `/api/tiktok/oauth/callback`. Enter the client key and secret (or `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET`). One MP4 or MOV video per post, uploaded directly (no domain verification needed). Until TikTok audits the app, posts are SELF_ONLY and the account must be private. The audit also requires TikTok-specific composer controls that Ollim does not have yet.
- **Pinterest**: use a business account, apply for an app at developers.pinterest.com, add the redirect URI `/api/pinterest/oauth/callback`, and enter the App ID and secret (or `PINTEREST_APP_ID` and `PINTEREST_APP_SECRET`). With trial access, prefix the app ID with `sandbox:` (or set `PINTEREST_SANDBOX=1`) to use the sandbox; after Standard access, remove it and reconnect. One JPG or PNG per Pin, posted to an "올림" board that Ollim creates if needed.

### Putting Ollim on the web (Cloudflare Tunnel)

Ollim needs a computer that stays on: it keeps its own database and media and publishes scheduled posts itself, so static hosting and serverless platforms cannot run it. The simplest way to reach it from anywhere is to keep it on this PC and put a Cloudflare Tunnel in front of it.

1. Create the first admin on this PC before going public.
2. In Cloudflare Zero Trust, open your tunnel and add a public hostname (for example `ollim.example.com`) pointing to `HTTP` `127.0.0.1:4400`. Leave `HOST` as it is. Ollim keeps listening only on this PC, and the tunnel connects from here.
3. Copy `.env.example` to `.env` and set `PUBLIC_URL=https://ollim.example.com` and `COOKIE_SECURE=1`. In real mode, both the web server and the MCP (stdio) server read this file.
4. Restart Ollim and open the new address.

- Bluesky sign-in switches to the long-lived mode (up to 2 years). Accounts connected while Ollim was on `localhost` have to be reconnected. Ollim tells you so instead of silently losing the sign-in.
- If you use Google sign-in, add `https://ollim.example.com/api/auth/google/callback` as a redirect URI.
- Never expose the demo server (port 4410), because its password is public. Ollim refuses to start demo mode with an outside `PUBLIC_URL`.
- The site and scheduled posts stop while this PC is off or asleep.
- For an extra lock you can put Cloudflare Access in front. Leave these paths open: `/l/*` and `/media/*` (smart link pages), `/guide`, `/terms`, `/privacy` and `/fonts/*` (public pages), `/mcp` (uses its own API key), `/api/bluesky/oauth/client-metadata.json` and `/api/bluesky/oauth/jwks.json` (read by Bluesky), and `/api/{threads,instagram,facebook}/deauthorize` and `/api/{threads,instagram,facebook}/data-deletion` (called by Meta). Threads, Instagram and Facebook also download attachments from `/media/*`.

### Security

- Passwords are hashed with scrypt. Bluesky, Threads, Instagram, Facebook and LinkedIn sign-in tokens, social app passwords, developer app secrets, AI API keys (Claude, xAI), the Google client secret and the SMTP password are encrypted with AES-256-GCM. Only hashes of API keys, sessions and temporary passwords are stored.
- On Windows, the encryption key itself is locked to your Windows account with DPAPI (`data/secret.key.dpapi`). A copy of the data folder cannot be opened on another PC or under another Windows account. An older plain `data/secret.key` is locked and removed on the next start. On other systems the key stays in `data/secret.key` (mode 600).
- Because of that, a backup of the data folder restores only on the same PC and Windows account. Anywhere else you reconnect social accounts and re-enter API keys. If you need to move between machines, set `OLLIM_SECRET` before saving any secrets.
- State-changing requests need a header only the web app sends (blocks cross-site request forgery), and a Content Security Policy is set. Ten failed sign-ins lock sign-in for 15 minutes.
- Media URLs received over MCP cannot point at the local network or this machine.
- Every lookup of a brand, account, post, inbox item, report, competitor or file checks that it belongs to the signed-in user (or the API key's owner). Anything else answers "not found", in the web API and over MCP alike.
- To open Ollim from other devices, use a Cloudflare Tunnel (above), or set `HOST=0.0.0.0` and `PUBLIC_URL` and run it behind an HTTPS reverse proxy with `COOKIE_SECURE=1`. Create the first admin on this machine first: Ollim refuses to start without one when it can be reached from outside. Demo mode has a public password, so it only runs when it cannot be reached from outside.

### Project layout

```
server/
  index.ts        web server entry (static app + API + MCP over HTTP + scheduler)
  mcp-stdio.ts    MCP stdio entry
  app.ts          REST API (route list in the comment at the top of types.ts)
  tools.ts        MCP tool definitions    mcp.ts  MCP server and prompts
  analytics.ts    metrics (engagement rate, best times, hashtags, competitor comparison)
  planner.ts      saving, checking and scheduled publishing of posts
  sync.ts         account and competitor connection and sync    inbox.ts  inbox
  ai.ts           in-app AI (Claude, Grok)    reports.ts  reports    linkpage.ts  smart link
  site.ts         introduction and guide pages    terms.ts privacy.ts  terms and privacy policy
  google.ts       Google sign-in    bluesky-oauth.ts  Bluesky sign-in (OAuth)    social-oauth.ts   Threads·Instagram·Facebook·LinkedIn sign-in (OAuth)
  connectors/     live connections (bluesky, threads, instagram, facebook, linkedin, meta = shared Graph API)
  simulate.ts     demo data simulator    demo.ts  demo data
  db.ts auth.ts secrets.ts media.ts time.ts networks.ts types.ts ...
src/              React app (one screen per menu in pages/)
tests/            API, MCP (HTTP and stdio), Google sign-in, Bluesky sign-in, Threads/Instagram/Facebook/LinkedIn sign-in, key storage, AI and calculation tests (npm test)
data/             app.db, demo.db, media/, secret.key.dpapi or secret.key (not in git)
```

### Environment variables

In real mode, Ollim also reads `.env` in the project folder (see `.env.example`). Variables already set in the environment win.

| Name | Meaning | Default |
|---|---|---|
| `HOST` | Address to listen on | `127.0.0.1` |
| `PORT` | Port | real 4400 / demo 4410 |
| `DATA_DIR` | Data folder | `./data` |
| `PUBLIC_URL` | Address users reach from outside (used for smart links, MCP setup and how Bluesky sign-in works) | `http://localhost:<port>` |
| `COOKIE_SECURE` | Set to `1` behind HTTPS | off |
| `OLLIM_SECRET` | Passphrase the encryption key is made from (otherwise a random key in `data/secret.key.dpapi` on Windows, or `data/secret.key`) | none |
| `OLLIM_KEY_STORE` | `file` keeps a new key in plain `data/secret.key` even on Windows (not recommended; a key that is already locked keeps being used) | none |
| `GOOGLE_CLIENT_ID` · `GOOGLE_CLIENT_SECRET` | OAuth client for Google sign-in (can also be set on the page) | none |
| `THREADS_APP_ID` · `THREADS_APP_SECRET` | Meta Threads app for Threads sign-in (can also be set on the page) | none |
| `INSTAGRAM_APP_ID` · `INSTAGRAM_APP_SECRET` · `INSTAGRAM_CONFIG_ID` | Instagram app. With a configuration ID it is the Meta app and unified login; without it, the Instagram app (Instagram login) | none |
| `FACEBOOK_APP_ID` · `FACEBOOK_APP_SECRET` | Meta app for Facebook Pages | none |
| `LINKEDIN_CLIENT_ID` · `LINKEDIN_CLIENT_SECRET` | LinkedIn developer app | none |
| `YOUTUBE_CLIENT_ID` · `YOUTUBE_CLIENT_SECRET` | Google OAuth client for YouTube | none |
| `TIKTOK_CLIENT_KEY` · `TIKTOK_CLIENT_SECRET` | TikTok developer app | none |
| `PINTEREST_APP_ID` · `PINTEREST_APP_SECRET` · `PINTEREST_SANDBOX` | Pinterest developer app; `PINTEREST_SANDBOX=1` uses the sandbox | none |
| `SMTP_HOST` · `SMTP_PORT` · `SMTP_SECURITY` | Mail server for password reset emails (can also be set on the page). `SMTP_SECURITY` is `ssl` or `starttls` | none · 465 (`ssl`) or 587 (`starttls`) · `ssl` |
| `SMTP_USER` · `SMTP_PASSWORD` · `SMTP_FROM` | Mail server sign-in and sender address | none · none · `SMTP_USER` |
| `OLLIM_AI_PROVIDER` | In-app AI provider, `claude` or `grok` (fixes it; otherwise picked on the page). Admins only | none |
| `ANTHROPIC_API_KEY` | Claude API key. Admins only; members enter their own key | none |
| `OLLIM_AI_MODEL` | Claude model | `claude-opus-5-5` |
| `XAI_API_KEY` | xAI (Grok) API key. Admins only; members enter their own key | none |
| `OLLIM_GROK_MODEL` | Grok model (fixes it; otherwise picked on the page) | `grok-4.7` |

### Development

```
npm run dev:server   # demo API (4410), restarts when code changes
npm run dev:web      # front-end dev server (4420), proxies API to 4410
npm test             # tests
npm run build        # type check + front-end build
```

Stack: Node.js 24 (TypeScript run directly, Hono, built-in `node:sqlite`) · React 19 + Vite.

### License

[MIT](LICENSE)

---

## 한국어

여러 소셜 계정의 **게시 예약 · 성과 분석 · 경쟁사 비교 · 인박스 · 스마트 링크 · 리포트**를 한곳에서 다루는 셀프호스팅 서비스입니다.
**MCP 서버**가 들어 있어 Claude 같은 AI 비서가 올림의 분석을 읽고, 게시물을 초안·예약하고, 댓글에 답장할 수 있습니다. 앱 안의 AI 기능은 **Claude와 Grok** 중에서 골라 씁니다.

버전별 바뀐 점은 [업데이트 노트(CHANGELOG.md)](CHANGELOG.md)에 있습니다.

### 빠르게 써 보기

| 방법 | 실행 | 주소 |
|---|---|---|
| 체험 모드(가상 데이터) | `start-demo.cmd` 더블클릭 | http://localhost:4410 |
| 실제 모드 | `start.cmd` 더블클릭 | http://localhost:4400 |

- 체험 계정: `demo@ollim.local` / `ollim-demo-2026` (로그인 화면에 '체험 계정으로 채우기' 버튼이 있습니다)
- 실제 모드는 처음 열면 관리자 계정과 첫 브랜드를 만듭니다.
- 직접 실행하려면: `npm install` → `npm run build` → `npm run demo` 또는 `npm start` (Node.js 24 이상)
- 체험 데이터를 처음 상태로 되돌리기: `node --disable-warning=ExperimentalWarning server/index.ts --demo --reset`

### 기능

| 메뉴 | 하는 일 |
|---|---|
| 대시보드 | 브랜드 전체 팔로워·순증·노출·참여·참여율을 이전 기간과 비교, 계정별 카드, 일별 참여, 계정별 참여 비중, 다가오는 예약, 반응 좋은 글, AI 인사이트 |
| 플래너 | 월·주·목록 달력. 여러 계정에 한 번에 쓰고 계정마다 문구를 따로 정하기, 네트워크별 글자 수(X는 한글 2자) 실시간 검사, 필수 첨부 검사, 사진·영상 올리기, 추천 시간, AI 초안·다듬기, 초안·예약·지금 게시, 실패 계정만 다시 시도 |
| 분석 | 계정별 지표, 팔로워 추이, 일별 순증, 노출·도달, 일별 참여, 게시물 유형별 성과, **최적 게시 시간 히트맵**, 해시태그 성과, 정렬·검색되는 게시물 표 |
| 경쟁사 | 같은 네트워크의 경쟁 계정과 팔로워·증가율·주당 게시물·참여율 비교, 팔로워 증가 지수 차트, 경쟁사 인기 게시물 |
| 인박스 | 모든 계정의 댓글·멘션·메시지를 한곳에서, 질문·부정 반응 표시, 읽음·보관, AI 답장 초안, 답장 |
| 스마트 링크 | 링크 인 바이오 페이지(`/l/주소`) 편집·미리보기, 조회·클릭·클릭률 통계 |
| 리포트 | 기간 리포트를 만들어 숫자를 고정 저장, 인쇄·PDF 저장, AI 요약 |
| 계정 연결 | 네트워크 10개(Instagram, Facebook, Threads, X, LinkedIn, TikTok, YouTube, Bluesky, Pinterest, 네이버 블로그). 로그인해서 자동으로 올리거나, 아이디만 적고 직접 올리기 |
| AI · MCP | 앱 안의 AI(Claude 또는 Grok)와 모델 고르기, AI API 키, MCP 연결 안내, API 키 발급·폐기, 최근 활동 기록 |

모든 차트에는 '표로 보기'가 있고, 다크 모드와 휴대폰 화면을 지원합니다.

### 소셜 네트워크 연결 현황

계정은 두 가지 방식으로 연결합니다.

- **자동 게시**(실제 연결): 사용자가 그 SNS에 한 번 로그인하면 올림이 예약한 시각에 올립니다.
- **[직접 게시](#직접-게시)**: 아이디만 적습니다. 예약한 시각이 되면 올림이 글과 파일을 꺼내 주고, 올리는 일은 사용자가 합니다. 개발자 앱이 없어도 돼서, Bluesky를 뺀 모든 네트워크에서 바로 쓸 수 있습니다.

| 네트워크 | 자동 게시 | 필요한 것 |
|---|---|---|
| **Bluesky** | **됨**: 게시(글·사진 4장까지), 팔로워·게시물 지표 수집, 댓글·멘션 인박스, 답장, 공개 계정 경쟁사 분석 | Bluesky 로그인(OAuth, 권장) 또는 핸들 + 앱 비밀번호 |
| **Threads** | 관리자가 Meta 앱을 등록하면 **됨**: 게시(글·사진·동영상·캐러셀 10장까지), 팔로워·게시물 지표(조회·좋아요·답글·리포스트) | Meta 개발자 앱과 Threads 로그인(OAuth), 올림이 `https://` 공개 주소일 것 |
| **Instagram** | 관리자가 Instagram 앱을 등록하면 **됨**: 게시(JPEG 사진·릴스·캐러셀 10장까지, 사진이나 동영상 필수), 팔로워·게시물 지표(조회·도달·좋아요·댓글·저장·공유) | Meta 개발자 앱과 Instagram 로그인, 프로페셔널(비즈니스·크리에이터) 계정, 올림이 `https://` 공개 주소일 것 |
| **Facebook 페이지** | 관리자가 Meta 앱을 등록하면 **됨**: 내가 관리하는 페이지에 게시(글·미리보기 링크·사진·앨범), 반응·댓글·공유 수 | Meta 개발자 앱과 Facebook 로그인, 올림이 `https://` 공개 주소일 것. 개인 프로필에는 올릴 수 없음 |
| **LinkedIn** | 관리자가 LinkedIn 앱을 등록하면 **됨**: 개인 프로필에 게시(글·링크·사진 9장까지). 지표는 없음 | LinkedIn 개발자 앱(Share on LinkedIn)과 LinkedIn 로그인. 60일마다 다시 연결 |
| X | 지원하지 않음. 직접 게시로 씀 | X API 유료 요금제 |
| **YouTube** | 관리자가 Google OAuth 클라이언트를 등록하면 **됨**: 동영상 업로드(첫 줄이 제목), 채널·영상 지표 | YouTube Data API v3를 켠 Google Cloud 프로젝트. 공개 업로드에 감사가 더는 필요 없음. 동의 화면이 '테스트'면 7일마다 다시 연결 |
| **TikTok** | 관리자가 TikTok 앱을 등록하면 **됨**: 동영상 게시, 계정·영상 지표 | TikTok 개발자 앱(Login Kit, Content Posting API). 감사 전에는 나만 보기로 올라가고 올리는 계정도 비공개여야 함 |
| **Pinterest** | 관리자가 Pinterest 앱을 등록하면 **됨**: '올림' 보드에 이미지 핀, 핀 지표 | Pinterest 비즈니스 계정과 개발자 앱. 체험 접근은 sandbox만(앱 ID 앞에 `sandbox:`), 공개 핀은 Standard 승인 필요 |
| 네이버 블로그 | 할 수 없음. 직접 게시로 씀 | 네이버에 글쓰기 API가 없음 |

데모 계정은 가상 지표가 매일 쌓이고, 게시하면 실제로 올라가지 않고 분석 데이터에만 기록됩니다.
다른 네트워크를 실제로 붙이려면 `server/connectors/types.ts`의 `LiveConnector`를 구현해 `server/connectors/index.ts`에 등록하고, `server/networks.ts`에서 그 네트워크의 `live`를 `'available'`로 바꾸면 됩니다.

#### 직접 게시

개발자 앱을 아직 등록하지 않았거나 심사가 끝나지 않은 네트워크, 그리고 X와 네이버 블로그에서 씁니다. 올림은 **그 SNS에 접속하거나
로그인하거나 입력하지 않습니다.** 브라우저 자동화, 스크래핑, 비공식 주소도 쓰지 않습니다. Metricool·Buffer의 '알림 게시'와 같은 방식입니다.

1. **계정 연결**에서 네트워크를 고르고 **직접 게시**를 누른 뒤, 아이디를 적거나 프로필 주소를 붙여 넣습니다. 비밀번호는 받지 않습니다.
2. 글은 평소처럼 쓰고 예약합니다. 그 네트워크의 글자 수와 첨부 규칙도 똑같이 검사합니다.
3. 예약 시각이 되거나 '지금 게시'를 누르면 **직접 게시 대기**(`manual`)가 되고 플래너 위쪽에 알림이 뜹니다. 같은 글의 다른 계정은 평소처럼 올라갑니다.
4. 그 글을 엽니다. 휴대폰에서는 **사진·영상 보내기**를 누르면 공유 창이 열리고 글도 함께 복사됩니다. 컴퓨터에서는 파일을 받고 글을 복사합니다. Threads와 X는 글이 미리 채워진 창이 열립니다.
5. 올린 뒤 필요하면 글 주소를 넣고 **게시 완료**를 누릅니다. 잘못 눌렀으면 되돌릴 수 있습니다.

- 그 네트워크의 자동 게시가 열리면 계정 줄의 **자동 게시로 바꾸기**를 눌러 한 번 로그인합니다. 예약해 둔 글은 그대로 이어집니다. 다른 계정으로 로그인하면 바꾸지 않으므로 글이 엉뚱한 곳에 올라가지 않습니다.
- 직접 게시 대기가 남은 글의 상태는 `manual`입니다. 다른 계정이 실패했으면 다시 시도를 놓치지 않도록 `partial`·`failed`가 먼저 보입니다.
- 이 계정들은 지표·인박스·경쟁사 비교를 제공하지 않고, 분석·리포트·동기화에서도 빠집니다.
- 시각이 됐다고 따로 알림을 보내지는 않습니다. 플래너나 대시보드에서 확인합니다.

**네이버 블로그**에는 공식 글쓰기 API가 없고(2020년에 종료), 네이버 약관이 자동화된 수단으로 글을 올리는 것을 금지해서 늘 직접 게시입니다.
블로그 아이디(`blog.naver.com/` 뒤의 글자)만 넣습니다. **첫 줄이 제목, 나머지가 본문**입니다(둘 다 있어야 합니다). 복사 화면에 제목 복사,
본문 복사(문단·빈 줄·해시태그 유지), 태그 복사가 따로 있고, AI로 쓴 글이면 네이버의 'AI 활용 설정'을 체크하라고 알려 줍니다.

### AI

#### 앱 안의 AI (Claude 또는 Grok)

문구 초안·다듬기, 성과 인사이트, 답장 초안, 리포트 요약을 합니다. 쓸 AI와 모델은 **AI · MCP** 화면에서 고릅니다.

| AI | 모델 | 키 | 부르는 방식 |
|---|---|---|---|
| Claude (Anthropic) | `claude-opus-5-5`(`OLLIM_AI_MODEL`로 바꿀 수 있음) | `ANTHROPIC_API_KEY` 또는 화면 | Messages API와 구조화된 출력. 안전 분류기가 요청을 거절하면 서버 쪽에서 다른 모델로 이어 받도록 폴백(`fallbacks: "default"`)을 켜 두었습니다. |
| Grok (xAI) | `grok-4.7`(기본) 또는 `grok-4.3`(더 쌈). `OLLIM_GROK_MODEL`로 하나를 고정할 수 있음 | `XAI_API_KEY` 또는 화면 | Responses API(`https://api.x.ai/v1/responses`)에 엄격한(strict) JSON 스키마를 붙이고 `store: false`로 보내 xAI 쪽에 요청이 보관되지 않게 합니다. 받은 답은 같은 스키마로 한 번 더 검사합니다. |

- 사용자마다 자기 키를 넣습니다. 제공자·모델·키는 사용자별이고, 자기 키를 넣기 전에는 AI 기능이 꺼져 있습니다. 다른 사용자나 관리자의 키를 빌려 쓰지 않습니다.
- 고른 적이 없으면 키가 있는 쪽을 씁니다(둘 다 있거나 둘 다 없으면 Claude). `OLLIM_AI_PROVIDER=claude` 또는 `grok`으로 고정할 수 있습니다.
- 화면에서 넣은 키는 암호화해 저장하고 다시 보여 주지 않습니다. 사용한 만큼 각 회사에서 키 주인에게 요금이 청구됩니다.
- 환경 변수(`ANTHROPIC_API_KEY`, `XAI_API_KEY`, `OLLIM_AI_PROVIDER`, `OLLIM_AI_MODEL`, `OLLIM_GROK_MODEL`)는 이 PC를 운영하는 사람의 것이라 관리자에게만 적용합니다.
- AI 기능을 쓸 때는 그 작업에 필요한 내용(브랜드 소개, 지표 요약, 글, 답장할 댓글)만 고른 AI 회사로 보냅니다.

#### MCP 서버

AI 비서가 쓸 수 있는 도구 20개와 프롬프트 3개를 제공합니다.

- **조회(11)**: `list_brands`, `get_analytics_overview`, `get_account_analytics`, `list_posts`, `get_best_times`, `get_hashtag_performance`, `compare_competitors`, `list_planned_posts`, `get_inbox`, `get_link_page_stats`, `list_reports`
- **쓰기(9)**: `create_post`(초안·예약·즉시 게시), `update_post`, `publish_post_now`, `mark_manual_published`(사용자가 직접 올린 뒤 게시 완료로 표시하거나 되돌리기), `delete_post`, `reply_to_inbox`, `update_inbox_status`, `add_competitor`, `create_report`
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
      "args": ["--disable-warning=ExperimentalWarning", "<올림 폴더>\\server\\mcp-stdio.ts"]
    }
  }
}
```

- 정확한 경로와 명령은 웹 화면 **AI · MCP**에서 복사할 수 있습니다.
- API 키는 만든 사용자의 것입니다. MCP로 부르면 그 사용자의 브랜드만 보고 바꿀 수 있습니다.
- stdio는 이 PC의 관리자(첫 관리자)로 동작하므로 관리자에게만 안내가 보입니다.
- 읽기 전용 API 키로 연결하면 쓰기 도구가 아예 보이지 않습니다.
- 내 Claude 구독으로 올림을 쓰려면 Claude의 **사용자 지정 > 커넥터 > 사용자 지정 커넥터 추가**에서 올림 주소 뒤에 `/mcp`를 붙여 넣고, **API key**와 **Send as: Authorization: Bearer**를 고른 뒤 올림 API 키를 넣습니다. 처음에는 읽기 전용 키를 권합니다.
- 예약한 글이 제때 올라가려면 웹 서버(`start.cmd`)가 켜져 있어야 합니다. 예약 게시는 웹 서버의 스케줄러가 30초마다 확인합니다.

### Google 로그인

올림 계정에 Google 계정으로 로그인할 수 있습니다. 이메일·비밀번호 로그인과 함께 쓸 수 있습니다.

1. [Google Cloud 콘솔](https://console.cloud.google.com/auth/clients)에서 프로젝트를 만들고 Google 인증 플랫폼을 시작합니다. 대상은 '외부'로 하고, 테스트 사용자에 로그인할 Google 계정을 넣습니다.
2. 클라이언트 만들기 → 유형 '웹 애플리케이션' → 승인된 리디렉션 URI에 `http://localhost:4400/api/auth/google/callback`을 넣습니다. `PUBLIC_URL`을 바꿨다면 그 주소 뒤에 `/api/auth/google/callback`을 붙입니다.
3. 클라이언트 ID와 보안 비밀번호를 **설정 > 내 계정 > Google 로그인**에 넣습니다. 관리자가 없는 첫 설정 화면에서도 넣을 수 있고, 환경 변수 `GOOGLE_CLIENT_ID`·`GOOGLE_CLIENT_SECRET`로 줘도 됩니다.
4. **Google 계정 연결**을 누르거나, 올림 계정과 같은 이메일의 Google 계정으로 로그인하면 두 계정이 묶입니다.

- 처음 보는 Google 계정은 관리자가 가입을 받는 동안에만 가입할 수 있습니다(아래 '가입과 사용자'). 그 밖에는 이미 있는 올림 사용자만 들어올 수 있습니다.
- 승인 코드 흐름에 PKCE, 브라우저 쿠키에 묶은 state, nonce를 씁니다. 보안 비밀번호는 암호화해 저장하고 화면에 다시 보여 주지 않습니다.
- Google 계정으로 만든 관리자는 비밀번호가 없습니다. 내 계정에서 비밀번호를 만들어 두면 Google 쪽에 문제가 생겨도 로그인할 수 있습니다.

### 가입과 사용자

올림을 여러 사람이 함께 쓸 수 있습니다. Google로 가입하고, 사람마다 자기 브랜드를 따로 관리합니다.

- **역할**: 처음 만든 계정은 **관리자**입니다. 관리자는 올림 전체 설정(Google 로그인, 메일 보내기, 가입)과 사용자 관리를 맡습니다. 가입한 사람은 **사용자**입니다. 둘 다 자기 브랜드만 봅니다. 관리자도 다른 사람의 글·지표·인박스·리포트는 열 수 없습니다.
- **가입**: **설정 > 사용자**에서 가입 받기를 켜고, 개인정보처리방침(`/privacy`)에 적을 운영자 이름과 문의 이메일을 넣습니다. Google 로그인도 설정돼 있어야 합니다. 처음 보는 Google 계정은 동의 화면에서 이용약관과 개인정보 수집·이용(개인정보처리방침)에 동의하고 만 14세 이상임을 확인해야 가입됩니다. 동의한 판과 때를 남깁니다. 약관이 생기기 전에 가입한 사용자에게는 다음에 들어올 때 동의를 받습니다.
- **공개 페이지**: 가입을 받는 동안에는 로그인하지 않은 사람에게 첫 주소(`/`)에서 소개 페이지를 보여 줍니다. `/guide`는 사용 방법, `/terms`는 이용약관, `/privacy`는 개인정보처리방침입니다. 열어 둔 네트워크, 한도, 운영자 이름을 설정에서 그대로 가져와 보여 줍니다. 앱 심사에서 보통 이런 페이지를 요구합니다. 이용약관은 올림의 실제 동작에 맞춰 쓴 초안이니, 가입을 받기 전에 꼭 읽어 보고 운영 방식이 다르면(예: 요금을 받으면) `server/terms.ts`를 고쳐 쓰세요.
- **회원에게 자동 게시 열기**: **설정 > 내 계정**의 앱 카드마다 **모든 회원에게 자동 게시 열기** 스위치가 있습니다. 앱 심사를 통과한 뒤에 켭니다. 그전에는 회원에게 직접 게시를 먼저 권하고, 테스터로 초대한 계정만 로그인할 수 있습니다.
- **한도**: 사용자 한 명이 만들 수 있는 브랜드 수(기본 3개)와 올릴 수 있는 사진·영상 용량(기본 500MB)을 정합니다. 용량이 차면 어느 글에도 쓰지 않는 파일부터 지운 뒤 다시 봅니다.
- **사용자 목록**: 관리자는 이름·이메일·가입일·최근 로그인·브랜드 수·저장 용량만 봅니다. 사용자의 이용을 멈추거나(바로 로그아웃되고 로그인·API 키·예약 게시가 막힘) 지울 수 있습니다.
- **탈퇴**: 사용자는 **설정 > 내 계정**에서 스스로 계정을 지울 수 있습니다. 브랜드와 그 안의 모든 데이터, 올린 파일, API 키와 AI 키를 지우고 Bluesky 로그인도 폐기합니다.
- **AI**: 사용자는 자기 API 키로만 AI 기능을 씁니다.

업데이트하면 그전에 있던 데이터(브랜드, API 키, 파일, AI 설정)는 모두 첫 사용자의 것이 되고, 그 사용자는 관리자가 됩니다.

### 메일로 비밀번호 초기화

비밀번호를 잊으면 가입한 이메일로 임시 비밀번호를 받을 수 있습니다. 먼저 **설정 > 내 계정 > 메일 보내기**에서 메일을 보낼 서버를 정해야 합니다. 그래야 로그인 화면에 **비밀번호를 잊으셨나요?**가 나타납니다.

1. **Gmail**이나 **네이버**를 누르면 서버가 채워집니다. 다른 메일 서비스는 SMTP 서버·포트·보안 방식(SSL/TLS는 보통 465, STARTTLS는 보통 587)을 직접 넣습니다.
2. 사용자 이름(보통 메일 주소 전체)과 비밀번호를 넣습니다. 대부분 앱 비밀번호가 필요합니다. Gmail은 2단계 인증을 켠 뒤 [앱 비밀번호](https://myaccount.google.com/apppasswords)에서 만들고, 띄어쓰기가 있는 그대로 붙여 넣어도 됩니다. Google 계정 비밀번호로는 되지 않습니다. 네이버는 네이버 메일 환경설정(POP3/IMAP)에서 SMTP를 쓸 수 있게 켭니다.
3. 저장합니다. 올림이 먼저 메일 서버에 로그인해 봅니다(메일은 보내지 않음). 서버가 거절하면 저장하지 않고 이유를 폼 안에 보여 줍니다.
4. **시험 메일 보내기**를 누릅니다. 시험 메일은 내 올림 계정 이메일로만 갑니다.

환경 변수 `SMTP_HOST`·`SMTP_PORT`·`SMTP_SECURITY`·`SMTP_USER`·`SMTP_PASSWORD`·`SMTP_FROM`으로 줘도 됩니다(예: `.env`). 그러면 화면 설정보다 이것이 이깁니다.

- 임시 비밀번호는 30분 안에 한 번만 쓸 수 있습니다. DB에는 해시만 둡니다.
- 임시 비밀번호로 로그인하기 전까지 지금 비밀번호도 그대로 됩니다. 남이 대신 요청해도 주인이 잠기지 않습니다.
- 임시 비밀번호로 로그인하면 다른 일을 하기 전에 새 비밀번호부터 정합니다. 정하면 다른 기기의 로그인은 끝납니다.
- 가입한 이메일인지와 상관없이 같은 답을 주고 메일은 답한 뒤에 보내므로, 누가 가입했는지 알아낼 수 없습니다. 이메일 하나로는 한 시간에 3번, 모두 합쳐 한 시간에 20번까지 요청할 수 있습니다.
- SMTP 비밀번호는 다른 비밀값처럼 암호화해 저장하고 화면에 다시 보여 주지 않습니다. 체험 모드에서는 메일을 보내지 않습니다.
- 나중에 메일을 보내지 못하면(예: 앱 비밀번호를 폐기했을 때) 메일 보내기 카드에 그때와 이유가 나옵니다. 로그인 화면에는 드러내지 않습니다.

### Bluesky 로그인 (OAuth)

올림에 비밀번호를 주지 않고 Bluesky 계정을 연결할 수 있습니다. **계정 연결 > Bluesky**에서 **Bluesky 로그인**을 고르고, Bluesky 화면에서 로그인해 허락하면 됩니다.

- 올림은 쓰는 권한만 받습니다. 글·답글 만들기, 사진 올리기, 인박스에 넣을 알림 읽기입니다. 글 지우기, 팔로우, 프로필 바꾸기, DM 읽기는 할 수 없습니다.
- 토큰은 DPoP로 이 PC의 열쇠에 묶여 있어 토큰만 복사해서는 쓸 수 없습니다. 저장할 때는 암호화합니다.
- 로그인이 유지되는 기간은 올림 주소에 따라 다릅니다.
  - 이 PC에서 열 때(`http://localhost`, 기본값): Bluesky가 올림을 공개 클라이언트로 보고 로그인을 최대 14일만 유지합니다. 그 전에 계정 줄의 **다시 연결**을 눌러 주세요. 예약한 글과 지표는 그대로 남습니다. Bluesky가 `http://127.0.0.1:포트`로 돌려보내므로 올림을 켠 PC의 브라우저에서 연결해야 합니다.
  - `PUBLIC_URL`이 `https://` 공개 주소일 때: 올림이 클라이언트 정보와 공개 열쇠를 내보이고, Bluesky가 기밀 클라이언트로 봐서 로그인이 훨씬 오래 갑니다(최대 2년, 3개월 동안 안 쓰면 끝남). Bluesky가 그 주소에 들어올 수 있어야 합니다.
  - 그 밖의 주소(예: `http://192.168.x.x`): 앱 비밀번호만 쓸 수 있습니다.
- 앱 비밀번호로 연결한 계정은 **Bluesky 로그인으로 바꾸기**로 옮길 수 있습니다. 이때 올림에 저장한 앱 비밀번호는 지우니, Bluesky 설정에서도 그 앱 비밀번호를 폐기해 주세요.
- 계정 연결을 해제하면 Bluesky에도 로그인 폐기를 요청합니다.

### Threads 로그인 (OAuth)

Threads 계정은 Threads 로그인으로 연결합니다. Meta 개발자 앱 하나를 올림 전체가 함께 쓰므로 관리자가 한 번만 설정합니다.

1. 올림이 `https://` 공개 주소(`PUBLIC_URL`, 다음 절 참고)로 열려 있어야 합니다. Meta는 https로만 돌려보내고, Threads는 사진·동영상을 올림의 `/media/` 주소에서 직접 받아 갑니다.
2. [Meta for Developers](https://developers.facebook.com/apps/creation/)에서 사용 사례 **Threads API 액세스**로 앱을 만들고, 사용 사례 권한에 `threads_basic`·`threads_content_publish`·`threads_manage_insights`를 추가합니다.
3. 올림의 **설정 > 내 계정 > Threads 연결**에 나오는 주소 세 개를 사용 사례 설정에 넣습니다. **올바른 OAuth 리디렉션 URI**(`{PUBLIC_URL}/api/threads/oauth/callback`), **연결 해제 콜백 URL**(`/api/threads/deauthorize`), **데이터 삭제 요청 URL**(`/api/threads/data-deletion`)입니다. 같은 화면의 **Threads 앱 ID**와 **Threads 앱 시크릿**을 올림에 붙여 넣습니다(또는 `THREADS_APP_ID`·`THREADS_APP_SECRET` 환경 변수).
4. Meta 앱 심사를 받기 전에는 **앱 역할 > 역할**에서 **Threads 테스터**로 추가한 계정만 연결할 수 있습니다. 그 계정은 Threads의 **설정 > 계정 > 웹사이트 권한**에서 초대를 수락합니다.
5. **계정 연결 > Threads**에서 **Threads에서 로그인**을 누릅니다.

- 올림은 프로필 읽기·글 올리기·지표 읽기 권한만 받습니다. 글 지우기·답글 관리·메시지 읽기는 할 수 없습니다.
- 토큰은 60일 유지됩니다. 올림이 켜져 있으면 지표 동기화 때 30일 안쪽으로 남은 토큰을 갱신하므로 다시 로그인할 필요가 없습니다.
- 사진은 JPG·PNG(8MB까지), 동영상은 MP4·MOV만 됩니다. 첨부가 여러 개면 캐러셀로 올립니다. 링크 미리보기 카드는 글만 올릴 때 붙습니다.
- Threads에서 올림 연결을 끊으면 그 계정의 토큰을 지우고 '다시 연결 필요'로 표시합니다. Threads에서 데이터 삭제를 요청하면 그 계정과 지표·게시 기록을 지웁니다. 두 요청 모두 앱 시크릿 서명을 확인합니다.
- 아직 안 되는 것: 인박스의 Threads 답글과 답장, Threads 경쟁사 분석(Threads에는 공개 읽기 API가 없어 경쟁사는 데모 데이터로 둡니다).

### Instagram·Facebook 페이지·LinkedIn 로그인 (OAuth)

Threads와 같은 방식입니다. 관리자가 **설정 > 내 계정**에서 네트워크마다 개발자 앱을 하나씩 등록하면, 사용자는 **계정 연결**에서 **…에서 로그인**을 누릅니다. 개발자 앱에 넣을 주소는 올림이 보여 줍니다.

- **Instagram 통합 로그인(새 앱 권장)**: 새로 만든 Meta 앱은 **이용 사례 > Instagram API > 맞춤 설정**에 **API setup with Unified login**만 보일 수 있습니다. 올림은 이 방식도 지원합니다. 그 화면에서 구성을 만들고(자산은 Instagram 계정, 권한은 `instagram_basic`·`instagram_content_publish`·`instagram_manage_insights`, 앱이 비즈니스 포트폴리오에 연결돼 있어야 함), 리디렉션 URI를 비즈니스용 Facebook 로그인 설정에 넣은 뒤, 올림에 **Meta 앱 ID**·**앱 시크릿 코드**·**구성 ID**를 넣습니다(또는 `INSTAGRAM_APP_ID`·`INSTAGRAM_APP_SECRET`·`INSTAGRAM_CONFIG_ID`). Facebook 페이지는 필요 없고 토큰은 만료되지 않습니다. 구성 ID를 비우면 아래 Instagram 로그인 방식으로 연결합니다.
- **Instagram**(Instagram 로그인을 쓰는 API): Instagram 계정을 프로페셔널 계정(비즈니스·크리에이터, 무료, 공개)으로 바꿉니다. 비즈니스 유형 Meta 앱을 만들고 **Instagram > Instagram 로그인을 사용한 API 설정**을 연 뒤, **비즈니스 로그인 설정**에 리디렉션 URL(`/api/instagram/oauth/callback`), 연결 해제 콜백(`/api/instagram/deauthorize`), 데이터 삭제 요청 URL(`/api/instagram/data-deletion`)을 넣습니다. **Instagram 앱 ID**와 **Instagram 앱 시크릿**을 붙여 넣습니다(또는 `INSTAGRAM_APP_ID`·`INSTAGRAM_APP_SECRET`). 권한은 `instagram_business_basic`·`instagram_business_content_publish`·`instagram_business_manage_insights`입니다. 앱 심사 전에는 Instagram 테스터로 추가한 계정만 연결됩니다. 게시물마다 사진(JPEG, 8MB까지)이나 동영상(MP4·MOV, 릴스로 올림)이 꼭 있어야 합니다. 60일 토큰은 저절로 갱신합니다.
- **Facebook 페이지**: 페이지를 관리하는 Meta 앱을 만들고 `pages_show_list`·`pages_read_engagement`·`pages_manage_posts` 권한을 추가합니다. 리디렉션 URI(`/api/facebook/oauth/callback`)는 **Facebook 로그인 > 설정 > 유효한 OAuth 리디렉션 URI**에, 연결 해제·데이터 삭제 주소는 앱 설정에 넣습니다. 앱 ID와 앱 시크릿 코드를 붙여 넣습니다(또는 `FACEBOOK_APP_ID`·`FACEBOOK_APP_SECRET`). Facebook 화면에서 고른 페이지 가운데 글을 쓸 수 있는 페이지마다 계정이 하나씩 생깁니다. 이렇게 받은 페이지 토큰은 만료되지 않습니다. 동영상은 아직 안 됩니다.
- **LinkedIn**(개인 프로필): LinkedIn Developers에서 앱을 만들고(LinkedIn 회사 페이지가 하나 필요, 무료), **Sign In with LinkedIn using OpenID Connect**와 **Share on LinkedIn**을 추가합니다. **Auth**에 리디렉션 URL(`/api/linkedin/oauth/callback`)을 넣고 Client ID와 Primary Client Secret을 붙여 넣습니다(또는 `LINKEDIN_CLIENT_ID`·`LINKEDIN_CLIENT_SECRET`). 권한은 `openid`·`profile`·`w_member_social`입니다. LinkedIn은 로그인을 60일만 유지하고 일반 앱에는 갱신 토큰을 주지 않아, 끝나기 전에 다시 연결해야 합니다. 지표·회사 페이지·동영상은 LinkedIn의 별도 승인이 있어야 해서 지원하지 않습니다.
- 이 네트워크들에서 아직 안 되는 것: 인박스 답장과 경쟁사 분석(경쟁사는 데모 데이터로 둡니다).

### YouTube·TikTok·Pinterest 로그인 (OAuth)

다른 네트워크와 같은 방식입니다. 관리자가 **설정 > 내 계정**에 개발자 앱을 등록하면 사용자는 **계정 연결**에서 **…에서 로그인**을 누릅니다.

- **YouTube**: Google Cloud에서 **YouTube Data API v3**를 켜고, Google 인증 플랫폼(대상 외부, 테스트 중에는 테스트 사용자, 범위 `youtube.upload`·`youtube.readonly`)을 설정한 뒤, 리디렉션 URI `/api/youtube/oauth/callback`로 **웹 애플리케이션** 클라이언트를 만듭니다. 클라이언트 ID와 보안 비밀번호를 넣습니다(또는 `YOUTUBE_CLIENT_ID`·`YOUTUBE_CLIENT_SECRET`, Google 로그인용 클라이언트와 따로). 글마다 동영상 1개, 첫 줄이 제목(100자, `<` `>` 불가), 전체가 설명입니다. 연결을 해제하면 Google 토큰도 취소합니다. 업로드는 프로젝트당 하루 100개까지입니다.
- **TikTok**: TikTok for Developers에서 **Login Kit**과 **Content Posting API**(Direct Post)를 넣은 앱을 만들고, 범위 `user.info.basic`·`user.info.stats`·`video.list`·`video.publish`, 리디렉션 URI `/api/tiktok/oauth/callback`을 넣습니다. Client key와 secret을 넣습니다(또는 `TIKTOK_CLIENT_KEY`·`TIKTOK_CLIENT_SECRET`). 글마다 MP4·MOV 동영상 1개를 직접 올립니다(도메인 확인 필요 없음). TikTok 감사 전에는 나만 보기로 올라가고 계정도 비공개여야 합니다. 감사에는 올림에 아직 없는 TikTok 전용 게시 화면이 필요합니다.
- **Pinterest**: 비즈니스 계정으로 developers.pinterest.com에서 앱을 신청하고, 리디렉션 URI `/api/pinterest/oauth/callback`을 넣은 뒤 App ID와 secret을 넣습니다(또는 `PINTEREST_APP_ID`·`PINTEREST_APP_SECRET`). 체험 접근이면 앱 ID 앞에 `sandbox:`를 붙여 sandbox를 씁니다(또는 `PINTEREST_SANDBOX=1`). Standard 승인 뒤에는 떼고 다시 연결합니다. 핀마다 JPG·PNG 1장, '올림' 보드(없으면 만듦)에 올립니다.

### 웹에 올리기 (Cloudflare Tunnel)

올림은 늘 켜져 있는 컴퓨터가 필요합니다. DB와 미디어를 스스로 저장하고 예약 글도 스스로 올리기 때문에, 정적 호스팅이나 서버리스에서는 돌릴 수 없습니다. 어디서나 열려면 이 PC에서 그대로 돌리고 앞에 Cloudflare Tunnel을 두는 것이 가장 간단합니다.

1. 공개하기 전에 첫 관리자 계정을 이 PC에서 만듭니다.
2. Cloudflare Zero Trust에서 터널을 열고 공개 호스트 이름(예: `ollim.example.com`)을 `HTTP` `127.0.0.1:4400`으로 더합니다. `HOST`는 그대로 둡니다. 올림은 계속 이 PC에서만 듣고, 터널이 이 PC에서 연결합니다.
3. `.env.example`을 `.env`로 복사해 `PUBLIC_URL=https://ollim.example.com`과 `COOKIE_SECURE=1`을 넣습니다. 실제 모드에서는 웹 서버와 MCP(stdio)가 모두 이 파일을 읽습니다.
4. 올림을 다시 켜고 새 주소로 엽니다.

- Bluesky 로그인이 오래 유지되는 방식(최대 2년)으로 바뀝니다. `localhost`일 때 연결한 계정은 다시 연결해야 합니다. 이때 올림이 로그인을 몰래 잃지 않고 다시 연결하라고 알려 줍니다.
- Google 로그인을 쓰면 리디렉션 URI에 `https://ollim.example.com/api/auth/google/callback`을 더합니다.
- 체험 서버(포트 4410)는 비밀번호가 공개돼 있으니 절대 연결하지 마세요. 바깥 `PUBLIC_URL`이 있으면 올림이 체험 모드를 켜지 않습니다.
- 이 PC가 꺼지거나 잠자기에 들어가면 사이트와 예약 게시도 멈춥니다.
- 한 겹 더 잠그려면 앞에 Cloudflare Access를 둘 수 있습니다. 이때 `/l/*`와 `/media/*`(스마트 링크 페이지), `/guide`·`/terms`·`/privacy`·`/fonts/*`(공개 페이지), `/mcp`(자체 API 키를 씀), `/api/bluesky/oauth/client-metadata.json`과 `/api/bluesky/oauth/jwks.json`(Bluesky가 읽어 감), `/api/{threads,instagram,facebook}/deauthorize`와 `/api/{threads,instagram,facebook}/data-deletion`(Meta가 부름)은 열어 둡니다. Threads·Instagram·Facebook은 첨부를 `/media/*`에서 받아 갑니다.

### 보안

- 비밀번호는 scrypt 해시, Bluesky·Threads·Instagram·Facebook·LinkedIn 로그인 토큰·소셜 계정 앱 비밀번호·개발자 앱 시크릿·AI API 키(Claude, xAI)·Google 클라이언트 보안 비밀번호·SMTP 비밀번호는 AES-256-GCM으로 암호화, API 키·세션·임시 비밀번호는 해시만 저장합니다.
- Windows에서는 암호를 푸는 열쇠 자체를 Windows 계정으로 잠가 둡니다(DPAPI, `data/secret.key.dpapi`). 데이터 폴더를 통째로 가져가도 다른 PC나 다른 Windows 계정에서는 열 수 없습니다. 예전의 평문 `data/secret.key`는 다음에 켤 때 잠그고 지웁니다. 다른 운영체제에서는 `data/secret.key`(권한 600)에 둡니다.
- 그래서 데이터 폴더 백업은 같은 PC의 같은 Windows 계정에서만 그대로 되살아납니다. 다른 곳에서는 소셜 계정을 다시 연결하고 API 키를 다시 넣어야 합니다. 여러 PC를 오가야 하면 비밀값을 넣기 전에 `OLLIM_SECRET`을 정해 두세요.
- 상태를 바꾸는 요청은 화면만 붙이는 헤더가 있어야 하고(다른 사이트의 위조 요청 차단), 보안 헤더(CSP)를 겁니다. 로그인은 실패 10번이면 15분 막힙니다.
- MCP가 받은 외부 미디어 주소는 내부망·이 PC 주소로 가지 못하게 막습니다.
- 브랜드·계정·게시물·인박스·리포트·경쟁사·파일을 꺼낼 때마다 로그인한 사용자(또는 API 키 주인)의 것인지 확인합니다. 아니면 웹 API와 MCP 모두 '없음'으로 답합니다.
- 다른 기기에서 열려면 Cloudflare Tunnel(위)을 쓰거나, `HOST=0.0.0.0`과 `PUBLIC_URL`을 정하고 HTTPS 리버스 프록시 뒤에서 `COOKIE_SECURE=1`로 실행하세요. 첫 관리자 계정은 이 PC에서 먼저 만들어야 합니다. 바깥에서 들어올 수 있는데 관리자가 없으면 올림이 켜지지 않습니다. 체험 모드는 비밀번호가 공개돼 있어 바깥에서 들어올 수 없을 때만 켜집니다.

### 폴더 구조

```
server/
  index.ts        웹 서버 진입점(정적 화면 + API + MCP HTTP + 스케줄러)
  mcp-stdio.ts    MCP stdio 진입점
  app.ts          REST API(경로 목록은 types.ts 맨 위 주석)
  tools.ts        MCP 도구 정의    mcp.ts  MCP 서버·프롬프트
  analytics.ts    지표 계산(참여율, 최적 시간, 해시태그, 경쟁사 비교)
  planner.ts      게시물 저장·검사·예약 게시
  sync.ts         계정·경쟁사 연결과 동기화    inbox.ts  인박스
  ai.ts           앱 안의 AI(Claude, Grok)    reports.ts  리포트    linkpage.ts  스마트 링크
  site.ts         소개·사용 방법 페이지    terms.ts privacy.ts  이용약관·개인정보처리방침
  google.ts       Google 로그인    bluesky-oauth.ts  Bluesky 로그인(OAuth)    social-oauth.ts   Threads·Instagram·Facebook·LinkedIn 로그인(OAuth)
  connectors/     실제 연결(bluesky, threads, instagram, facebook, linkedin, meta = Graph API 공통)
  simulate.ts     데모 데이터 시뮬레이터    demo.ts  체험 데이터
  db.ts auth.ts secrets.ts media.ts time.ts networks.ts types.ts ...
src/              React 화면(pages/에 메뉴별 화면)
tests/            API·MCP(HTTP·stdio)·Google 로그인·Bluesky 로그인·Threads·Instagram·Facebook·LinkedIn 로그인·열쇠 보관·AI·계산 테스트(npm test)
data/             app.db, demo.db, media/, secret.key.dpapi 또는 secret.key (git에 넣지 않음)
```

### 환경 변수

실제 모드에서는 프로젝트 폴더의 `.env`도 읽습니다(`.env.example` 참고). 이미 정해 둔 환경 변수가 이깁니다.

| 이름 | 뜻 | 기본값 |
|---|---|---|
| `HOST` | 서버가 들을 주소 | `127.0.0.1` |
| `PORT` | 포트 | 실제 4400 / 체험 4410 |
| `DATA_DIR` | 데이터 폴더 | `./data` |
| `PUBLIC_URL` | 바깥에서 들어오는 주소(스마트 링크·MCP 안내, Bluesky 로그인 방식에 씀) | `http://localhost:포트` |
| `COOKIE_SECURE` | HTTPS 뒤에서 `1`로 | 꺼짐 |
| `OLLIM_SECRET` | 비밀값 암호화 열쇠를 만드는 문구(없으면 Windows는 `data/secret.key.dpapi`, 그 밖에는 `data/secret.key`의 무작위 열쇠) | 없음 |
| `OLLIM_KEY_STORE` | `file`이면 Windows에서도 새 열쇠를 평문 `data/secret.key`에 둠(권장하지 않음, 이미 잠근 열쇠는 계속 씀) | 없음 |
| `GOOGLE_CLIENT_ID` · `GOOGLE_CLIENT_SECRET` | Google 로그인 OAuth 클라이언트(화면에서 넣어도 됨) | 없음 |
| `THREADS_APP_ID` · `THREADS_APP_SECRET` | Threads 로그인용 Meta Threads 앱(화면에서 넣어도 됨) | 없음 |
| `INSTAGRAM_APP_ID` · `INSTAGRAM_APP_SECRET` · `INSTAGRAM_CONFIG_ID` | Instagram 앱. 구성 ID가 있으면 Meta 앱과 통합 로그인, 없으면 Instagram 앱(Instagram 로그인) | 없음 |
| `FACEBOOK_APP_ID` · `FACEBOOK_APP_SECRET` | Facebook 페이지용 Meta 앱 | 없음 |
| `LINKEDIN_CLIENT_ID` · `LINKEDIN_CLIENT_SECRET` | LinkedIn 개발자 앱 | 없음 |
| `YOUTUBE_CLIENT_ID` · `YOUTUBE_CLIENT_SECRET` | YouTube용 Google OAuth 클라이언트 | 없음 |
| `TIKTOK_CLIENT_KEY` · `TIKTOK_CLIENT_SECRET` | TikTok 개발자 앱 | 없음 |
| `PINTEREST_APP_ID` · `PINTEREST_APP_SECRET` · `PINTEREST_SANDBOX` | Pinterest 개발자 앱, `PINTEREST_SANDBOX=1`이면 sandbox | 없음 |
| `SMTP_HOST` · `SMTP_PORT` · `SMTP_SECURITY` | 비밀번호 초기화 메일을 보낼 서버(화면에서 넣어도 됨). `SMTP_SECURITY`는 `ssl` 또는 `starttls` | 없음 · 465(`ssl`) 또는 587(`starttls`) · `ssl` |
| `SMTP_USER` · `SMTP_PASSWORD` · `SMTP_FROM` | 메일 서버 로그인과 보내는 사람 주소 | 없음 · 없음 · `SMTP_USER` |
| `OLLIM_AI_PROVIDER` | 앱 안의 AI, `claude` 또는 `grok`(정하면 고정, 없으면 화면에서 고름). 관리자에게만 적용 | 없음 |
| `ANTHROPIC_API_KEY` | Claude API 키. 관리자에게만 적용(사용자는 자기 키를 넣음) | 없음 |
| `OLLIM_AI_MODEL` | Claude 모델 | `claude-opus-5-5` |
| `XAI_API_KEY` | xAI(Grok) API 키. 관리자에게만 적용(사용자는 자기 키를 넣음) | 없음 |
| `OLLIM_GROK_MODEL` | Grok 모델(정하면 고정, 없으면 화면에서 고름) | `grok-4.7` |

### 개발

```
npm run dev:server   # 체험 모드 API(4410), 코드가 바뀌면 다시 시작
npm run dev:web      # 화면 개발 서버(4420), API는 4410으로 넘김
npm test             # 테스트
npm run build        # 타입 검사 + 화면 빌드
```

기술 스택: Node.js 24(TypeScript 직접 실행, Hono, 내장 `node:sqlite`) · React 19 + Vite.

### 라이선스

[MIT](LICENSE)
