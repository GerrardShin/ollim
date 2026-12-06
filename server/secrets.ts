import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 비밀 열쇠를 어디에 두었는지. 설정 > 정보 화면에 보여 준다.
 * - env: OLLIM_SECRET 환경 변수에서 만든다(파일 없음)
 * - dpapi: data/secret.key.dpapi. Windows 계정(DPAPI)으로 잠가 둔다
 * - file: data/secret.key. 열쇠가 그대로 적힌 파일(Windows가 아니거나 OLLIM_KEY_STORE=file)
 */
export type KeyStore = 'env' | 'dpapi' | 'file'

export const KEY_FILE = 'secret.key'
export const SEALED_KEY_FILE = 'secret.key.dpapi'
const SEALED_PREFIX = 'dpapi:v1:'
/** DPAPI에 함께 넣는 값. 같은 Windows 계정의 다른 프로그램이 이 파일을 무심코 풀지 못하게 한다. */
const DPAPI_ENTROPY = 'ollim-secret-v1'

/**
 * 소셜 계정 자격 증명·API 키 같은 비밀값을 DB에 넣기 전에 AES-256-GCM으로 잠근다.
 * 열쇠는 OLLIM_SECRET 환경 변수가 있으면 그것으로 만든다. 없으면 Windows에서는 데이터 폴더의
 * secret.key.dpapi에 Windows 계정으로 잠가 두고, 다른 운영체제에서는 secret.key 파일(권한 600)에 둔다.
 * DB 파일만 새어 나가서는 비밀값을 읽을 수 없고, Windows에서는 데이터 폴더를 통째로 가져가도
 * 같은 PC의 같은 Windows 계정이 아니면 열쇠를 풀 수 없다.
 */
export class Secrets {
  private readonly key: Buffer
  readonly store: KeyStore

  constructor(key: Buffer, store: KeyStore = 'file') {
    if (key.length !== 32) throw new Error('비밀 열쇠는 32바이트여야 합니다.')
    this.key = key
    this.store = store
  }

  static load(dataDir: string): Secrets {
    const fromEnv = process.env.OLLIM_SECRET
    if (fromEnv) return new Secrets(createHash('sha256').update(fromEnv).digest(), 'env')

    const plainFile = join(dataDir, KEY_FILE)
    const sealedFile = join(dataDir, SEALED_KEY_FILE)

    // 이미 잠가 둔 열쇠가 있으면 늘 그것을 쓴다.
    if (existsSync(sealedFile)) {
      const key = readSealed(sealedFile)
      cleanupPlain(plainFile, key)
      return new Secrets(key, 'dpapi')
    }

    const existing = existsSync(plainFile) ? readPlain(plainFile) : null
    if (process.platform !== 'win32' || process.env.OLLIM_KEY_STORE === 'file') {
      return new Secrets(existing ?? createPlain(plainFile), 'file')
    }

    // 새로 설치했거나 예전 평문 열쇠가 있으면 Windows 계정으로 잠근다.
    const key = existing ?? randomBytes(32)
    let sealed: string
    try {
      sealed = SEALED_PREFIX + dpapi('protect', key).toString('base64')
    } catch (error) {
      console.warn(`[올림] Windows 열쇠 잠금(DPAPI)을 쓰지 못해 열쇠를 ${KEY_FILE} 파일에 둡니다. ${(error as Error).message}`)
      return new Secrets(existing ?? createPlain(plainFile), 'file')
    }
    // 웹 서버와 MCP(stdio)가 동시에 처음 켜질 수 있다. 먼저 저장한 쪽의 열쇠를 함께 쓴다.
    const stored = publishOnce(sealedFile, sealed) ? key : readSealed(sealedFile)
    cleanupPlain(plainFile, stored)
    return new Secrets(stored, 'dpapi')
  }

  encrypt(text: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`
  }

  decrypt(blob: string): string {
    if (!blob.startsWith('v1:')) throw new Error('알 수 없는 암호문 형식입니다.')
    const data = Buffer.from(blob.slice(3), 'base64')
    const decipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12))
    decipher.setAuthTag(data.subarray(12, 28))
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
  }

  encryptJson(value: unknown): string {
    return this.encrypt(JSON.stringify(value))
  }

  /** 열쇠가 바뀌었거나 값이 망가졌으면 null */
  decryptJson<T>(blob: string): T | null {
    if (!blob) return null
    try {
      return JSON.parse(this.decrypt(blob)) as T
    } catch {
      return null
    }
  }
}

// ───────────── 열쇠 파일 ─────────────

function readPlain(file: string): Buffer {
  const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex')
  if (key.length !== 32) throw new Error(`${file} 파일의 열쇠가 망가졌습니다(64자리 16진수여야 합니다).`)
  return key
}

function createPlain(file: string): Buffer {
  const key = randomBytes(32)
  try {
    writeFileSync(file, key.toString('hex'), { mode: 0o600, flag: 'wx' })
    return key
  } catch (error) {
    // 다른 프로세스가 먼저 만들었으면 그 열쇠를 쓴다.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return readPlain(file)
    throw error
  }
}

function readSealed(file: string): Buffer {
  if (process.platform !== 'win32') {
    throw new Error(`${file}는 Windows 계정으로 잠근 열쇠라 이 운영체제에서는 풀 수 없습니다.`)
  }
  // 다른 프로세스가 막 쓰는 중이면 잠깐 기다렸다 다시 읽는다.
  let text = ''
  for (let tries = 0; tries < 20; tries++) {
    text = readFileSync(file, 'utf8').trim()
    if (text.length > SEALED_PREFIX.length + 40) break
    sleep(100)
  }
  if (!text.startsWith(SEALED_PREFIX)) throw new Error(`${file}의 형식을 알 수 없습니다.`)
  let key: Buffer
  try {
    key = dpapi('unprotect', Buffer.from(text.slice(SEALED_PREFIX.length), 'base64'))
  } catch {
    throw new Error(
      `${file}의 열쇠를 풀지 못했습니다. 이 열쇠는 처음 만든 PC의 같은 Windows 계정에서만 풀립니다. ` +
        '다른 PC나 다른 Windows 계정으로 데이터 폴더를 옮겼다면 원래 계정에서 실행하거나, 이 파일을 지운 뒤 다시 켜고 ' +
        '비밀값(소셜 계정 연결, AI 키, Google 로그인 설정)을 다시 넣어 주세요.',
    )
  }
  if (key.length !== 32) throw new Error(`${file}의 열쇠 길이가 맞지 않습니다.`)
  return key
}

/** 파일이 없을 때만 내용을 통째로 만든다. 이번에 만들었으면 true, 이미 있었으면 false */
function publishOnce(file: string, content: string): boolean {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(temp, content, { mode: 0o600 })
  try {
    // 하드 링크는 이름이 이미 있으면 실패하므로 '없을 때만, 완성된 내용으로' 만들 수 있다.
    linkSync(temp, file)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return false
    // 하드 링크를 못 쓰는 드라이브(FAT 등)에서는 배타적 만들기로 대신한다.
    try {
      writeFileSync(file, content, { mode: 0o600, flag: 'wx' })
      return true
    } catch (inner) {
      if ((inner as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw inner
    }
  } finally {
    rmSync(temp, { force: true })
  }
}

/** 잠근 열쇠와 같은 평문 열쇠 파일이 남아 있으면 지운다. 다르면 건드리지 않고 알린다. */
function cleanupPlain(plainFile: string, key: Buffer) {
  if (!existsSync(plainFile)) return
  let same = false
  try {
    same = readPlain(plainFile).equals(key)
  } catch {
    same = false
  }
  if (same) {
    rmSync(plainFile, { force: true })
  } else {
    console.warn(`[올림] ${plainFile}가 지금 쓰는 열쇠와 달라 지우지 않았습니다. 옛 백업에서 온 파일이고 필요 없으면 지워 주세요.`)
  }
}

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// ───────────── Windows DPAPI ─────────────

/**
 * Windows DPAPI(현재 사용자 범위)로 잠그거나 푼다. Node에는 DPAPI가 없어 Windows에 들어 있는
 * PowerShell 5.1의 .NET ProtectedData를 부른다. 열쇠는 명령줄이 아닌 표준 입력으로만 넘긴다.
 * 잠글 때는 같은 스크립트 안에서 다시 풀어 보고 맞을 때만 결과를 돌려준다.
 */
function dpapi(mode: 'protect' | 'unprotect', input: Buffer): Buffer {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    'Add-Type -AssemblyName System.Security',
    '$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    `$entropy = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')`,
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    mode === 'protect'
      ? [
          '$out = [Security.Cryptography.ProtectedData]::Protect($in, $entropy, $scope)',
          '$check = [Security.Cryptography.ProtectedData]::Unprotect($out, $entropy, $scope)',
          "if ([Convert]::ToBase64String($check) -ne [Convert]::ToBase64String($in)) { throw 'verify' }",
        ].join('; ')
      : '$out = [Security.Cryptography.ProtectedData]::Unprotect($in, $entropy, $scope)',
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ')
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  let output: string
  try {
    output = execFileSync(
      powershell,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { input: input.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] },
    )
  } catch (error) {
    const timedOut = (error as NodeJS.ErrnoException).code === 'ETIMEDOUT'
    throw new Error(timedOut ? 'PowerShell이 제때 답하지 않았습니다.' : 'PowerShell에서 DPAPI를 부르지 못했습니다.')
  }
  const result = Buffer.from(output.trim(), 'base64')
  if (result.length === 0) throw new Error('DPAPI 결과가 비어 있습니다.')
  return result
}
