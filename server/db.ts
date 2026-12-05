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
  google_email TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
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
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  network TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('demo','live')),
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
  status TEXT NOT NULL CHECK (status IN ('draft','scheduled','publishing','published','partial','failed')),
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
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','publishing','published','failed')),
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
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  brand_id INTEGER
);
CREATE INDEX IF NOT EXISTS activity_at ON activity(at);

CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY,
  file TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
`

function normalize(params: Param[]): SQLInputValue[] {
  return params.map((value) => (value === undefined ? null : typeof value === 'boolean' ? (value ? 1 : 0) : value))
}

/** node:sqlite 위의 얇은 도구. 문장은 한 번만 준비해 다시 쓴다. */
export class Db {
  readonly raw: DatabaseSync
  private readonly statements = new Map<string, StatementSync>()
  private depth = 0

  constructor(file: string) {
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

  close() {
    this.statements.clear()
    this.raw.close()
  }
}
