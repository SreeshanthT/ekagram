import { randomUUID } from 'node:crypto'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@ekagram/contract/constants'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin, bearer } from 'better-auth/plugins'
import type { Config } from '../config'
import type { Db } from '../db/client'
import { authSchema } from '../db/auth-schema'
import { actionEmail, type MailMessage, type Mailer } from '../mail/mailer'

/** Mount point of the auth endpoints, e.g. POST /auth/sign-in/email. */
export const AUTH_BASE_PATH = '/auth'

/** How long a session lasts; it's extended on use once a day (updateAge). */
export const SESSION_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 30

/** Cookies are marked Secure whenever the API is served over https. */
export const usesSecureCookies = (config: Pick<Config, 'publicUrl'>) => config.publicUrl.startsWith('https://')

/** The session cookie's name; Better Auth adds the __Secure- prefix when cookies are Secure. */
export const sessionCookieName = (config: Pick<Config, 'publicUrl'>) =>
  `${usesSecureCookies(config) ? '__Secure-' : ''}better-auth.session_token`

export interface AuthOptions {
  config: Config
  db: Db
  mailer: Mailer
  /** Reports emails that failed to send (they are sent in the background). */
  onMailError?: (err: unknown, subject: string) => void
}

/**
 * Self-hosted accounts (ADR 0003): email + password with verification and reset, optional Google
 * sign-in, cookie sessions for web/admin, bearer tokens (`Authorization: Bearer <token>`) for desktop
 * and Android, session listing/revocation, and a `role` (user | admin) from the admin plugin.
 */
export function createAuth({ config, db, mailer, onMailError }: AuthOptions) {
  // Emails go out without awaiting: Better Auth only sends a reset email when the address has an
  // account, so waiting for SMTP would make those responses measurably slower and reveal which
  // emails are registered. It also keeps a slow or failing mail server from stalling sign-up.
  const sendInBackground = (message: MailMessage) => {
    mailer.send(message).catch((err: unknown) => onMailError?.(err, message.subject))
  }

  return betterAuth({
    appName: 'Ekagram',
    // The full URL of the auth endpoints. Better Auth ignores basePath when baseURL already has a
    // path, so a PUBLIC_URL with a prefix (https://host/api) needs the auth path spelled out here.
    baseURL: `${config.publicUrl}${AUTH_BASE_PATH}`,
    basePath: AUTH_BASE_PATH,
    secret: config.authSecret,
    trustedOrigins: config.trustedOrigins,
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema, usePlural: true }),

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      resetPasswordTokenExpiresIn: 60 * 60,
      // A reset usually means the password may be known to someone else: sign out everywhere.
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        sendInBackground(
          actionEmail({
            to: user.email,
            subject: 'Reset your Ekagram password',
            intro: 'Someone (hopefully you) asked to reset the password for your Ekagram account.',
            action: 'Choose a new password',
            url,
            outro: "The link expires in 1 hour. If you didn't ask for this, you can ignore this email."
          })
        )
      }
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: 24 * 60 * 60,
      sendVerificationEmail: async ({ user, url }) => {
        sendInBackground(
          actionEmail({
            to: user.email,
            subject: 'Confirm your email for Ekagram',
            intro: 'Welcome to Ekagram! Please confirm this is your email address.',
            action: 'Confirm email',
            url,
            outro: "The link expires in 24 hours. If you didn't create an account, you can ignore this email."
          })
        )
      }
    },
    socialProviders: config.google
      ? { google: { clientId: config.google.clientId, clientSecret: config.google.clientSecret } }
      : {},

    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: 60 * 60 * 24
    },

    // Stored in Postgres so limits hold across API instances. Tighter budgets on the endpoints that
    // guess passwords or send email.
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-up/email': { window: 60, max: 5 },
        '/request-password-reset': { window: 300, max: 3 },
        '/send-verification-email': { window: 300, max: 3 }
      }
    },

    advanced: {
      database: { generateId: () => randomUUID() },
      // The Fastify route overwrites this header with the client IP Fastify computed (which honours
      // TRUST_PROXY), so a client can't spoof its way around the rate limits.
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
      useSecureCookies: usesSecureCookies(config)
    },

    // OAuth failures Better Auth hits before reaching a flow's own error URL (an expired state, a lost
    // cookie) land here: a desktop sign-in waiting on them is told, and otherwise (a web sign-in) the
    // browser goes back to the web app's sign-in page (src/auth/desktopSignIn.ts).
    onAPIError: { errorURL: `${config.publicUrl}/desktop-sign-in/error` },

    plugins: [admin({ defaultRole: 'user', adminRoles: ['admin'] }), bearer()]
  })
}

export type Auth = ReturnType<typeof createAuth>
