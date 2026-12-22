import { readdirSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SQLInputValue, StatementSync } from 'node:sqlite'

export type Param = SQLInputValue | boolean | undefined

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  -- 빈 값이면 비밀번호 없이 Google로만 로그인하는 계정이다
  pw_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- 묶은 Google 계정의 고유 번호(sub)와 그 계정 이메일
  google_sub TEXT,
  google_email TEXT,
  -- admin: 올림 전체 설정(Google 로그인·메일·가입)과 사용자 관리를 맡는다. member: 가입한 일반 사용자
  -- 어느 쪽이든 자기 브랜드와 그 데이터만 본다. 관리자도 다른 사용자의 브랜드는 볼 수 없다.
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  -- 관리자가 이용을 멈춘 때. 멈춘 계정은 로그인·API 키·예약 게시가 모두 막힌다
  disabled_at INTEGER,
  -- 가입할 때 동의한 개인정보처리방침 판과 그때(만 14세 이상 확인도 함께 받는다)
  privacy_version TEXT,
  privacy_agreed_at INTEGER,
  -- 동의한 이용약관 판과 그때
  terms_version TEXT,
  terms_agreed_at INTEGER,
  last_login_at INTEGER
);

-- 사용자마다 따로 두는 설정(AI 제공자·모델, 암호화한 AI API 키 등)
CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
) WITHOUT ROWID;

-- Google로 처음 들어온 사람이 동의 화면에서 가입을 마치기 전까지 잠깐 두는 정보(토큰은 해시만, 30분)
CREATE TABLE IF NOT EXISTS pending_signups (
  token_hash TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  -- 임시 비밀번호로 로그인한 세션이면 1. 새 비밀번호를 정하기 전까지 다른 기능을 막는다.
  must_change INTEGER NOT NULL DEFAULT 0
);

-- 비밀번호를 잊었을 때 메일로 보낸 임시 비밀번호(사용자마다 하나, 해시만, 한 번 쓰면 지움)
CREATE TABLE IF NOT EXISTS password_resets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- 비밀번호를 계속 틀리는 시도를 막는다
CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS brands (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  timezone TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  -- 브랜드 주인. 브랜드와 그 아래 계정·게시물·지표·인박스·리포트는 주인만 본다. 사용자를 지우면 함께 지운다
  owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  network TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('demo','live','manual')),
  handle TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL DEFAULT '',
  credentials TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','error','paused')),
  status_message TEXT NOT NULL DEFAULT '',
  followers INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL,
  -- 실제 계정의 로그인 방식('oauth': Bluesky 로그인, 그 밖: 앱 비밀번호)과 로그인 유지 기한(모르면 NULL)
  auth TEXT NOT NULL DEFAULT '',
  auth_expires_at INTEGER,
  UNIQUE (brand_id, network, handle)
);

-- 계정의 하루 지표. 네트워크가 주지 않는 값은 NULL
CREATE TABLE IF NOT EXISTS account_daily (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  followers INTEGER NOT NULL,
  impressions INTEGER,
  reach INTEGER,
  profile_views INTEGER,
  link_clicks INTEGER,
  PRIMARY KEY (account_id, date)
) WITHOUT ROWID;

-- 플래너에서 쓰고 예약한 게시물
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY,
  brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  text TEXT NOT NULL DEFAULT '',
  media TEXT NOT NULL DEFAULT '[]',
  link TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('draft','scheduled','publishing','manual','published','partial','failed')),
  scheduled_at INTEGER,
  published_at INTEGER,
  source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web','mcp','ai')),
  note TEXT NOT NULL DEFAULT '',
  labels TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_brand_time ON posts(brand_id, scheduled_at);
CREATE INDEX IF NOT EXISTS posts_due ON posts(status, scheduled_at);

CREATE TABLE IF NOT EXISTS post_targets (
  id INTEGER PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  text_override TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','publishing','manual','published','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  error TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  published_at INTEGER,
  UNIQUE (post_id, account_id)
);

-- 분석 대상: 계정에 실제로 올라간 게시물(올림 밖에서 올린 글 포함)
CREATE TABLE IF NOT EXISTS network_posts (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'text',
  thumbnail TEXT NOT NULL DEFAULT '',
  published_at INTEGER NOT NULL,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  saves INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER,
  reach INTEGER,
  video_views INTEGER,
  clicks INTEGER NOT NULL DEFAULT 0,
  followers_at INTEGER NOT NULL DEFAULT 0,
  post_target_id INTEGER REFERENCES post_targets(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (account_id, external_id)
);
CREATE INDEX IF NOT EXISTS network_posts_time ON network_posts(account_id, published_at);

CREATE TABLE IF NOT EXISTS competitors (
  id INTEGER PRIMARY KEY,
  brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  network TEXT NOT NULL,
  handle TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('demo','live')),
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','error')),
  status_message TEXT NOT NULL DEFAULT '',
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (brand_id, network, handle)
);

CREATE TABLE IF NOT EXISTS competitor_daily (
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  followers INTEGER NOT NULL,
  posts_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (competitor_id, date)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS competitor_posts (
  id INTEGER PRIMARY KEY,
  competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'text',
  published_at INTEGER NOT NULL,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  UNIQUE (competitor_id, external_id)
);
CREATE INDEX IF NOT EXISTS competitor_posts_time ON competitor_posts(competitor_id, published_at);

CREATE TABLE IF NOT EXISTS inbox_items (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('comment','mention','reply','message')),
  external_id TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '',
  author_avatar TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  post_url TEXT NOT NULL DEFAULT '',
  post_excerpt TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL DEFAULT '',
  received_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','read','replied','archived')),
  reply_text TEXT NOT NULL DEFAULT '',
  replied_at INTEGER,
  sentiment TEXT NOT NULL DEFAULT '',
  UNIQUE (account_id, external_id)
);
CREATE INDEX IF NOT EXISTS inbox_time ON inbox_items(account_id, received_at);

CREATE TABLE IF NOT EXISTS link_pages (
  id INTEGER PRIMARY KEY,
  brand_id INTEGER NOT NULL UNIQUE REFERENCES brands(id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
  title TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'light',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS link_items (
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL REFERENCES link_pages(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  position INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

-- 하루 단위 조회·클릭 수. item_id가 0이면 페이지 조회
CREATE TABLE IF NOT EXISTS link_events (
  page_id INTEGER NOT NULL REFERENCES link_pages(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL DEFAULT 0,
  date TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, item_id, date)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  account_ids TEXT NOT NULL,
  data TEXT NOT NULL,
  has_ai INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('read','write')),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  -- 키를 만든 사용자. MCP로 부르면 이 사용자의 브랜드만 다룬다
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  brand_id INTEGER,
  -- 그 일을 한 사용자(일정 작업이 한 일은 비어 있다). 활동 기록은 내 브랜드의 일과 내가 한 일만 보인다
  user_id INTEGER
);
CREATE INDEX IF NOT EXISTS activity_at ON activity(at);

CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY,
  file TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  -- 올린 사용자(저장 용량 계산과 탈퇴할 때 파일 지우기에 쓴다)
  user_id INTEGER
);

-- Bluesky 로그인(OAuth). 인가 중인 요청(한 시간 뒤 버림)과 Bluesky 계정(DID)별 로그인. 값은 모두 암호화해 둔다.
CREATE TABLE IF NOT EXISTS bluesky_oauth_states (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bluesky_oauth_sessions (did TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);

-- 웹 서버와 MCP(stdio) 프로세스가 같은 일을 동시에 하지 않게 하는 짧은 잠금
CREATE TABLE IF NOT EXISTS locks (name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL);
`

function normalize(params: Param[]): SQLInputValue[] {
  return params.map((value) => (value === undefined ? null : typeof value === 'boolean' ? (value ? 1 : 0) : value))
}

/** node:sqlite 위의 얇은 도구. 문장은 한 번만 준비해 다시 쓴다. */
export class Db {
  readonly raw: DatabaseSync
  private readonly statements = new Map<string, StatementSync>()
  private depth = 0

  private readonly file: string

  constructor(file: string) {
    this.file = file
    this.raw = new DatabaseSync(file)
    // 웹 서버와 MCP(stdio) 프로세스가 같은 파일을 함께 쓰므로 WAL과 대기 시간을 켠다.
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;')
    this.raw.exec(SCHEMA)
    this.migrate()
  }

  /** 예전에 만든 DB에 새로 생긴 열을 더한다. 새로 만든 DB는 SCHEMA에 이미 들어 있다. */
  private migrate() {
    const columns = new Set((this.raw.prepare("SELECT name FROM pragma_table_info('users')").all() as { name: string }[]).map((c) => c.name))
    for (const column of ['google_sub', 'google_email']) {
      if (columns.has(column)) continue
      try {
        this.raw.exec(`ALTER TABLE users ADD COLUMN ${column} TEXT`)
      } catch (error) {
        // 웹 서버와 MCP(stdio)가 동시에 열면 다른 쪽이 먼저 더했을 수 있다.
        if (!String(error).includes('duplicate column')) throw error
      }
    }
    this.raw.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub ON users (google_sub) WHERE google_sub IS NOT NULL')
    this.widenChecks()

    // 임시 비밀번호로 로그인한 세션 표시
    this.addColumns('sessions', [['must_change', 'INTEGER NOT NULL DEFAULT 0']])

    // 실제 계정의 로그인 방식(Bluesky 로그인 등)과 유지 기한
    this.addColumns('accounts', [['auth', "TEXT NOT NULL DEFAULT ''"], ['auth_expires_at', 'INTEGER']])
    this.migrateTenancy()
    this.addColumns('users', [['terms_version', 'TEXT'], ['terms_agreed_at', 'INTEGER']])
  }

  /** 없는 열만 더한다. 웹 서버와 MCP(stdio)가 동시에 열면 다른 쪽이 먼저 더했을 수 있다. */
  private addColumns(table: string, columns: [string, string][]) {
    const existing = new Set((this.raw.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]).map((c) => c.name))
    for (const [column, type] of columns) {
      if (existing.has(column)) continue
      try {
        this.raw.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
      } catch (error) {
        if (!String(error).includes('duplicate column')) throw error
      }
    }
  }

  /**
   * 여러 사용자가 각자 쓰게 바꾸면서(0.7.0) 생긴 열과, 한 번만 하는 데이터 이전.
   * - 이전 전에 있던 사용자는 모두 관리자다(예전에는 첫 관리자만 만들 수 있었다).
   * - 이전 전에 있던 브랜드·API 키·미디어·활동 기록은 가장 먼저 만든 사용자의 것으로 한다.
   * - 올림 전체에 하나였던 AI 설정(제공자·모델·암호화한 키)은 그 사용자의 설정으로 옮긴다.
   * 이전을 마치면 settings에 표시를 남겨 다시 하지 않는다. 한 트랜잭션이라 중간에 멈추면 통째로 되돌아간다.
   */
  private migrateTenancy() {
    this.addColumns('users', [
      ['role', "TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member'))"],
      ['disabled_at', 'INTEGER'],
      ['privacy_version', 'TEXT'],
      ['privacy_agreed_at', 'INTEGER'],
      ['last_login_at', 'INTEGER'],
    ])
    this.addColumns('brands', [['owner_id', 'INTEGER REFERENCES users(id) ON DELETE CASCADE']])
    this.addColumns('api_keys', [['user_id', 'INTEGER REFERENCES users(id) ON DELETE CASCADE']])
    this.addColumns('activity', [['user_id', 'INTEGER']])
    this.addColumns('media', [['user_id', 'INTEGER']])
    this.raw.exec(`
      CREATE INDEX IF NOT EXISTS brands_owner ON brands(owner_id);
      CREATE INDEX IF NOT EXISTS api_keys_user ON api_keys(user_id);
      CREATE INDEX IF NOT EXISTS activity_user ON activity(user_id);
      CREATE INDEX IF NOT EXISTS media_user ON media(user_id);
    `)
    const MARK = 'migrated_tenancy'
    if (this.setting(MARK)) return
    this.beginImmediateWithRetry()
    try {
      // 잠근 뒤 다시 본다(다른 프로세스가 먼저 끝냈을 수 있다).
      if (!this.setting(MARK)) {
        this.raw.exec("UPDATE users SET role = 'admin'")
        const first = this.value<number>('SELECT MIN(id) FROM users')
        if (first) {
          this.run('UPDATE brands SET owner_id = ? WHERE owner_id IS NULL', first)
          this.run('UPDATE api_keys SET user_id = ? WHERE user_id IS NULL', first)
          this.run('UPDATE media SET user_id = ? WHERE user_id IS NULL', first)
          this.run('UPDATE activity SET user_id = ? WHERE user_id IS NULL', first)
          for (const key of ['ai_provider', 'ai_model_claude', 'ai_model_grok', 'anthropic_api_key', 'xai_api_key']) {
            const value = this.setting(key)
            if (value === undefined) continue
            this.run('INSERT OR IGNORE INTO user_settings (user_id, key, value) VALUES (?, ?, ?)', first, key, value)
            this.run('DELETE FROM settings WHERE key = ?', key)
          }
        }
        this.run('INSERT INTO settings (key, value) VALUES (?, ?)', MARK, String(Date.now()))
      }
      this.raw.exec('COMMIT')
    } catch (error) {
      this.raw.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * 직접 게시(네이버 블로그)로 새로 생긴 값 'manual'을 예전 DB의 CHECK 제약에도 넣는다.
   * SQLite는 CHECK 제약을 ALTER로 바꿀 수 없어, SQLite 공식 안내(ALTER TABLE 문서의 표 고치기 절차)대로
   * 같은 모양의 새 표를 만들어 행을 옮기고 이름을 바꾼다. 다른 표가 참조하는 표라서 외래 키 검사를 잠시 끄고
   * (끄지 않으면 옛 표를 지울 때 ON DELETE CASCADE가 돌아 관련 행이 지워진다) 한 트랜잭션 안에서 한다.
   */
  private widenChecks() {
    const changes = [
      { table: 'accounts', from: "CHECK (mode IN ('demo','live'))", to: "CHECK (mode IN ('demo','live','manual'))" },
      {
        table: 'posts',
        from: "CHECK (status IN ('draft','scheduled','publishing','published','partial','failed'))",
        to: "CHECK (status IN ('draft','scheduled','publishing','manual','published','partial','failed'))",
      },
      {
        table: 'post_targets',
        from: "CHECK (status IN ('pending','publishing','published','failed'))",
        to: "CHECK (status IN ('pending','publishing','manual','published','failed'))",
      },
    ]
    const tableSql = (table: string) =>
      (this.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql ?? ''
    const pending = () => changes.filter((change) => tableSql(change.table).includes(change.from))
    if (pending().length === 0) return

    // 표를 다시 만들기 전에 지금 DB를 같은 폴더에 통째로 복사해 둔다(*.bak은 .gitignore 대상).
    // 일이 잘못돼도 이 사본으로 되돌릴 수 있게 하려는 것이다. VACUUM INTO는 트랜잭션 밖에서만 된다.
    // 앞서 이전이 실패해 사본이 이미 있으면, 켤 때마다 사본이 쌓이지 않게 다시 만들지 않는다.
    if (this.file !== ':memory:' && this.file !== '') {
      const prefix = `${basename(this.file)}.before-manual-`
      const exists = readdirSync(dirname(this.file)).some((name) => name.startsWith(prefix) && name.endsWith('.bak'))
      if (!exists) {
        const backup = `${this.file}.before-manual-${Date.now()}.bak`
        this.raw.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`)
      }
    }

    // 표를 고치기 전부터 있던 외래 키 어긋남은 이번 변경 탓이 아니므로, 새로 생긴 어긋남만 실패로 본다.
    const brokenKeys = () => new Set((this.raw.prepare('PRAGMA foreign_key_check').all() as Record<string, unknown>[]).map((row) => JSON.stringify(row)))
    const brokenBefore = brokenKeys()

    this.raw.exec('PRAGMA foreign_keys = OFF')
    try {
      this.beginImmediateWithRetry()
      try {
        // 웹 서버와 MCP(stdio)가 동시에 열 수 있어, 잠근 뒤에 다시 확인한다.
        for (const change of pending()) {
          const temp = `${change.table}__widen`
          const indexes = (this.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(change.table) as { sql: string }[])
          const create = tableSql(change.table).replace(change.from, change.to).replace(/^CREATE TABLE\s+"?\w+"?/i, `CREATE TABLE ${temp}`)
          this.raw.exec(create)
          this.raw.exec(`INSERT INTO ${temp} SELECT * FROM ${change.table}`)
          this.raw.exec(`DROP TABLE ${change.table}`)
          this.raw.exec(`ALTER TABLE ${temp} RENAME TO ${change.table}`)
          for (const index of indexes) this.raw.exec(index.sql)
        }
        if ([...brokenKeys()].some((row) => !brokenBefore.has(row))) throw new Error('DB 표를 고치는 중 외래 키가 어긋났습니다. 변경을 되돌립니다.')
        this.raw.exec('COMMIT')
      } catch (error) {
        this.raw.exec('ROLLBACK')
        throw error
      }
    } finally {
      this.raw.exec('PRAGMA foreign_keys = ON')
    }
  }

  /**
   * 웹 서버와 MCP(stdio)가 거의 동시에 켜지면 한쪽이 표를 고치는 동안 다른 쪽은 잠금을 기다린다.
   * busy_timeout(5초)을 넘겨도 바로 죽지 않게 몇 번 더 기다린다. 잠근 뒤에는 pending()으로 다시 확인하므로
   * 먼저 끝난 쪽이 이미 고쳤으면 아무것도 하지 않는다.
   */
  private beginImmediateWithRetry() {
    for (let attempt = 1; ; attempt++) {
      try {
        this.raw.exec('BEGIN IMMEDIATE')
        return
      } catch (error) {
        const busy = /database is locked|SQLITE_BUSY/i.test(error instanceof Error ? error.message : String(error))
        if (!busy || attempt >= 6) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
      }
    }
  }

  private statement(sql: string): StatementSync {
    let found = this.statements.get(sql)
    if (!found) {
      found = this.raw.prepare(sql)
      this.statements.set(sql, found)
    }
    return found
  }

  run(sql: string, ...params: Param[]): { changes: number; lastId: number } {
    const result = this.statement(sql).run(...normalize(params))
    return { changes: Number(result.changes), lastId: Number(result.lastInsertRowid) }
  }

  get<T>(sql: string, ...params: Param[]): T | undefined {
    return this.statement(sql).get(...normalize(params)) as T | undefined
  }

  all<T>(sql: string, ...params: Param[]): T[] {
    return this.statement(sql).all(...normalize(params)) as T[]
  }

  /** 첫 행의 첫 열 값 */
  value<T>(sql: string, ...params: Param[]): T | undefined {
    const row = this.statement(sql).get(...normalize(params)) as Record<string, unknown> | undefined
    return row ? (Object.values(row)[0] as T) : undefined
  }

  /** 함수 안의 변경을 한 번에 적용한다. 중첩되면 바깥 트랜잭션에 합쳐진다. 동기 함수만 넘긴다. */
  tx<T>(fn: () => T): T {
    const savepoint = `sp${this.depth}`
    this.raw.exec(this.depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`)
    this.depth++
    try {
      const result = fn()
      this.depth--
      this.raw.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`)
      return result
    } catch (error) {
      this.depth--
      this.raw.exec(this.depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`)
      throw error
    }
  }

  setting(key: string): string | undefined {
    return this.value<string>('SELECT value FROM settings WHERE key = ?', key)
  }

  setSetting(key: string, value: string | null) {
    if (value === null) this.run('DELETE FROM settings WHERE key = ?', key)
    else this.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value)
  }

  /** 사용자마다 따로 두는 설정 */
  userSetting(userId: number, key: string): string | undefined {
    return this.value<string>('SELECT value FROM user_settings WHERE user_id = ? AND key = ?', userId, key)
  }

  setUserSetting(userId: number, key: string, value: string | null) {
    if (value === null) this.run('DELETE FROM user_settings WHERE user_id = ? AND key = ?', userId, key)
    else {
      this.run(
        'INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value',
        userId, key, value,
      )
    }
  }

  close() {
    this.statements.clear()
    this.raw.close()
  }
}
