import nodemailer from 'nodemailer'

export interface MailMessage {
  to: string
  subject: string
  text: string
  html: string
}

export interface Mailer {
  send(message: MailMessage): Promise<void>
}

/** Sends through any SMTP server: Mailpit locally, Resend's SMTP relay (or similar) in production. */
export function createSmtpMailer(smtpUrl: string, from: string): Mailer {
  const transport = nodemailer.createTransport(smtpUrl)
  return {
    async send(message) {
      await transport.sendMail({ from, ...message })
    }
  }
}

/** Keeps messages in memory instead of sending them; for tests. */
export function createMemoryMailer(): Mailer & { messages: MailMessage[] } {
  const messages: MailMessage[] = []
  return {
    messages,
    async send(message) {
      messages.push(message)
    }
  }
}

/** Text made safe to put in HTML. */
export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** A plain transactional email with one call-to-action link, as text and minimal HTML. */
export function actionEmail(options: {
  to: string
  subject: string
  intro: string
  action: string
  url: string
  outro: string
}): MailMessage {
  const { to, subject, intro, action, url, outro } = options
  return {
    to,
    subject,
    text: `${intro}\n\n${action}: ${url}\n\n${outro}\n`,
    html: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p><p>${escapeHtml(outro)}</p>`
  }
}
