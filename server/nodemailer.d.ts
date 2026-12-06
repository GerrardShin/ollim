// nodemailer 10은 타입 정의를 함께 내놓지 않는다. 올림이 쓰는 부분만 적어 둔다.
declare module 'nodemailer' {
  export interface SmtpOptions {
    host: string
    port: number
    /** true면 처음부터 TLS(보통 465), false면 평문으로 붙은 뒤 STARTTLS(보통 587) */
    secure: boolean
    /** STARTTLS를 꼭 쓰게 한다(서버가 지원하지 않으면 보내지 않는다) */
    requireTLS?: boolean
    auth?: { user: string; pass: string }
    connectionTimeout?: number
    greetingTimeout?: number
    socketTimeout?: number
  }
  export interface MailMessage {
    from: string
    to: string
    subject: string
    text: string
  }
  export interface Transporter {
    sendMail(message: MailMessage): Promise<{ messageId: string }>
    /** 서버에 붙어 로그인까지만 해 본다(메일은 보내지 않는다) */
    verify(): Promise<true>
    close(): void
  }
  export function createTransport(options: SmtpOptions): Transporter
}
