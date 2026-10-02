# @ekagram/web

Ekagram in the browser: a Vite + React single-page app that renders the shared UI (`@ekagram/ui`).

## Running locally

1. Start the backend: `npm run stack:up` from the repo root (API on http://localhost:3000, Mailpit on http://localhost:8025).
2. Start the web app: `npm run dev:web` from the root. It serves http://localhost:5180.

The port is fixed because the local API trusts exactly that origin (`TRUSTED_ORIGINS` in `deploy/docker/compose.dev.yml`). It isn't Vite's default 5173, which the desktop app's dev server uses.

To try a production build: `npm run build -w @ekagram/web`, then `npm run preview -w @ekagram/web` (also on 5180).

## Configuration

| Variable       | Default                 | Meaning                                                                |
| -------------- | ----------------------- | ---------------------------------------------------------------------- |
| `VITE_API_URL` | `http://localhost:3000` | Where the API is. Read at build time; each deploy builds with its own. |

## Accounts

The browser signs in with Better Auth's cookie session. The API sets an HttpOnly, SameSite=Lax cookie, and every request sends it (`credentials: 'include'`). The app never handles a token.

Email links come back to the app's own pages:

| Page                     | Arrives from                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `/verified`              | The confirmation link (Better Auth signs the browser in, then redirects here; `?error=` if the link is invalid or expired) |
| `/reset-password?token=` | The password-reset link (`?error=INVALID_TOKEN` when expired)                                                              |

`src/auth/authClient.ts` wraps the endpoints and maps failures to the same reasons the desktop shows (`account.errors.*`).

## Without an account (local mode)

Signed out, `/` runs the whole app on this browser's own storage (#125). `src/local/` holds that mode:

- **`db.ts`:** the IndexedDB database (Dexie). Records keep the contract's shapes plus a `deletedAt` tombstone, the same as the desktop's SQLite, so signing in can later upload them as they are (#124).
- **`store.ts`:** every read and write, with the desktop's rules:
  - deletes leave tombstones, purged after 30 days
  - a deleted task can be restored while its undo window is open
  - each edit is stamped later than the last
  - settings are stored per key, only where they differ from the defaults
  - deleting a project unlinks its tasks
- **`localPlatform.ts`:** the `PlatformApi` the shared UI runs on, one per page for its whole lifetime. Leaving the app for the sign-in page and coming back finds the same running timer. The timer is `TimerHost` from `@ekagram/core`, the same host the desktop uses, ticking in the page; a worker, notifications and a wake lock are #126. Settings are kept in memory for it, refreshed on save and when another tab changes them. Features the browser doesn't have yet are reported unavailable, so the UI hides them: separate windows, global shortcuts, backup and export files (#127). Changes reach the app's other tabs over a `BroadcastChannel`.

If the browser won't store data (some private windows), the page says so instead of failing silently.

## Structure

- `src/router.tsx`: routes. Each page is its own chunk. `SessionGate` checks the session once; `SignedIn` and `SignedOut` redirect.
- `src/pages/`: sign in, sign up, email confirmed, forgot and reset password, home.
- `src/components/RouteError.tsx`: the error boundary (crashes, failed chunk loads, unknown addresses).
- Strings live with the rest of the app's in `packages/ui/src/i18n/en.json`, under `web.*`.

The first load imports only translations and the theme (`@ekagram/ui/i18n`, `@ekagram/ui/styles/theme.css`). The timer, tasks and stats arrive with the web platform layer (#124 signed in, #125 local).

Lighthouse on a local production build (mobile emulation):

- **`/sign-in`:** performance 98, accessibility 100, best practices 100, SEO 100.
- **`/` (the full app):** performance 84, the rest 100. LCP is 4.1 s, waiting on the chain from app chunk to IndexedDB to settings to the timer background.
