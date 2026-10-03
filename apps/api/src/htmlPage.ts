import type { FastifyReply } from 'fastify'
import { escapeHtml } from './mail/mailer'

/** A one-message page for a browser tab the API ends up in (sign-in and calendar flows), with a
 *  policy that lets it load nothing but its own inline style. */
export function htmlMessagePage(reply: FastifyReply, status: number, title: string, message: string) {
  return reply
    .status(status)
    .type('text/html; charset=utf-8')
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
    .send(
      '<!doctype html><meta charset="utf-8"><title>Ekagram</title>' +
        '<body style="font:16px system-ui;margin:4rem auto;max-width:32rem;text-align:center">' +
        `<h1 style="font-size:1.4rem">${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body>`
    )
}
