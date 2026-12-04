import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 소셜 계정 비밀번호·API 키 같은 비밀값을 DB에 넣기 전에 AES-256-GCM으로 잠근다.
 * 열쇠는 OLLIM_SECRET 환경 변수가 있으면 그것으로, 없으면 data/secret.key 파일에 만들어 둔다.
 * DB 파일만 새어 나가서는 비밀값을 읽을 수 없다.
 */
export class Secrets {
  private readonly key: Buffer

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('비밀 열쇠는 32바이트여야 합니다.')
    this.key = key
  }

  static load(dataDir: string): Secrets {
    const fromEnv = process.env.OLLIM_SECRET
    if (fromEnv) return new Secrets(createHash('sha256').update(fromEnv).digest())
    const file = join(dataDir, 'secret.key')
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
    const hex = readFileSync(file, 'utf8').trim()
    return new Secrets(Buffer.from(hex, 'hex'))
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
