import { randomUUID } from 'node:crypto'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin, bearer } from 'better-auth/plugins'
import type { Config } from '../config'
import type { Db } from '../db/client'
import { authSchema } from '../db/auth-schema'
import { actionEmail, type Mailer } from '../mail/mailer'

/** Mount point of the auth endpoints, e.g. POST /auth/sign-in/email. */
export const AUTH_BASE_PATH = '/auth'

export const PASSWORD_MIN_LENGTH = 10

export interface AuthOptions {
  config: Config
  db: Db
  mailer: Mailer
}

/**
 * Self-hosted accounts (ADR 0003): email + password with verification and reset, optional Google
 * sign-in, cookie sessions for web/admin, bearer tokens (`Authorization: Bearer <token>`) for desktop
 * and Android, session listing/revocation, and a `role` (user | admin) from the admin plugin.
 */
export function createAuth({ config, db, mailer }: AuthOptions) {
  return betterAuth({
    appName: 'Ekagram',
    baseURL: config.publicUrl,
    basePath: AUTH_BASE_PATH,
    secret: config.authSecret,
    trustedOrigins: config.trustedOrigins,
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema, usePlural: true }),

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: 60 * 60,
      // A reset usually means the password may be known to someone else: sign out everywhere.
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await mailer.send(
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
        await mailer.send(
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
      expiresIn: 60 * 60 * 24 * 30,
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
      useSecureCookies: config.publicUrl.startsWith('https://')
    },

    plugins: [admin({ defaultRole: 'user', adminRoles: ['admin'] }), bearer()]
  })
}

export type Auth = ReturnType<typeof createAuth>
