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
- **`localPlatform.ts`:** the `PlatformApi` the shared UI runs on, one per page for its whole lifetime. Leaving the app for the sign-in page and coming back finds the same running timer. The timer is described below. Settings are kept in memory for it, refreshed on save and when another tab changes them. Features the browser doesn't have yet are reported unavailable, so the UI hides them: separate windows, global shortcuts, backup and export files (#127). Changes reach the app's other tabs over a `BroadcastChannel`.

If the browser won't store data (some private windows), the page says so instead of failing silently.

## Signed in (sync)

Signed in, `/` runs the app on the account's own copy in this browser, kept in sync with the account (#124). The pieces, in `src/local/`:

- **Storage:** a separate IndexedDB database per account, `ekagram-<userId>`, next to the browser's signed-out `ekagram`. Every write also queues its sync mutation in the same transaction (`store.ts` with `syncing`).
- **`syncStorage.ts`:** the `SyncStorage` the sync engine runs on, the IndexedDB twin of the desktop's SQLite adapter:
  - a queued newer local edit wins over a pulled copy
  - pulled deletes become tombstones
  - a resync prunes what the server didn't resend, except queued or held records
  - the cursor is saved with the changes
- **`accountPlatform.ts`:** the `PlatformApi`. Requests use the session cookie. Settings → Account works as on the desktop: sync status, Sync now, plan and limits, export (downloaded as JSON), devices, deletion. If the session expires, Settings asks to sign in again.
- **Tabs:** every tab has its own store and timer, but one tab, picked by a Web Lock, runs the sync engine. Other tabs pass their changes to it and show its status over a `BroadcastChannel`. When that tab closes, the next one takes over.
- **First sign-in in a browser that was used signed out:** the user chooses between two options.
  - **Add it to the account:** the data is copied in, queued for upload, and removed from local mode.
  - **Keep it separate:** it stays for signed-out use, and this account isn't asked again.
- **Signing out:** pending changes are pushed first. The account's database is removed from the browser only once nothing is left unsynced; otherwise it stays until that account signs in here again.
- **A synced device:** a signed-in browser counts toward the plan's synced-devices limit, like the desktop.

Switching identity (signing in or out) with the app already open reloads the page once (`useAppPlatform.ts`), so the UI's stores never hold the previous identity's data.

## The timer

`src/local/browserTimer.ts` (#126) runs `TimerHost` from `@ekagram/core`, the same host the desktop uses, with what a browser needs on top:

- **Ticks from a worker** (`tickWorker.ts`): browsers throttle a hidden tab's own timers (to once a minute after a few minutes) but not a dedicated worker's. The machine works from timestamps, so the display is always right, and a phase ends within a second of being due even in a background tab.
- **One timer per browser:** separate for local mode and for each account. Its state is saved in `localStorage`, so it survives a reload, and every tab follows it over a `BroadcastChannel`. Only one tab, picked by a Web Lock, completes phases and saves the finished session, so it's recorded once. The other tabs take its new state and its "phase done" event, so they chime and reload their lists too.
- **Notifications:** permission is asked on the first start (a click; browsers allow the prompt only then). When a phase ends while the page is hidden, a notification says so.
- **Wake lock:** the screen stays on during a focus phase while the tab is visible.
- **Audio:** browsers keep audio locked until the first click or key press. A timer restored running after a reload starts its ambient sound on that first interaction.

## Installing and offline (#128)

- **Installable:** a web app manifest (`vite.config.ts`, with icons made from `branding/Ekagram.png`, including a maskable one) lets Chrome and Edge install the app.
- **Offline:** a Workbox service worker (`vite-plugin-pwa`) precaches the whole built app: code, styles, images and sounds. After the first visit, every address opens offline. The data was already local (IndexedDB), and sync catches up when the connection returns.
- **Signed in or out, offline:** the browser remembers who was signed in when the server last answered (`ekagram.lastSession` in `localStorage`; the session itself stays the API's cookie). The app opens straight from it (offline too, or on a connection that hangs, since account requests time out after 10 s), and the server's answer corrects it. Only a browser that has never had an answer shows the retry screen. It holds the user's id, name and email; it's cleared on sign-out (as soon as the server confirms) and whenever the server says nobody is signed in. A captive portal's page answering the check counts as "can't reach the server", never as signed out.
- **Updates:** when a new version is deployed, a prompt offers to load it (`UpdatePrompt.tsx`). Open apps check hourly. It never reloads by itself, because that would interrupt a running timer: only the tab where Reload was pressed reloads.
- **API addresses:** where the API is served from the same host (`/api`, `/auth`), the service worker leaves those addresses to the server.

The service worker runs only in production builds. Try it with `npm run build -w @ekagram/web`, then `npm run preview -w @ekagram/web`.

## Public pages (#129)

| Page       | What                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------- |
| `/welcome` | The landing page: features, where to get Ekagram, and pricing (the free limits come from `LIMIT_CATALOG`) |
| `/privacy` | The privacy policy                                                                                        |
| `/terms`   | The terms of service                                                                                      |

All three are reachable signed in or out, and every account page links to them. A storage notice explains, once, that Ekagram only uses the sign-in cookie and the browser's storage, which needs no consent. When ads or analytics arrive (ADR 0007), a consent choice must replace it before they load.

The legal pages are **drafts**: the highlighted placeholders (company, contacts, providers, retention periods, jurisdiction) are for the owner to fill in, and they should be reviewed before launch. The privacy policy describes what the code actually does. Change it in the same PR as anything that collects, keeps or shares data differently.

## Structure

- `src/router.tsx`: routes. Each page is its own chunk. `SessionGate` checks the session once; `SignedIn` and `SignedOut` redirect.
- `src/pages/`: sign in, sign up, email confirmed, forgot and reset password, home.
- `src/components/RouteError.tsx`: the error boundary (crashes, failed chunk loads, unknown addresses).
- Strings live with the rest of the app's in `packages/ui/src/i18n/en.json`, under `web.*`.

The first load imports only translations and the theme (`@ekagram/ui/i18n`, `@ekagram/ui/styles/theme.css`). The app's screens and storage load with `/` (`src/pages/StartPage.tsx`).

Lighthouse on a local production build (mobile emulation):

- **`/sign-in`:** performance 98, accessibility 100, best practices 100, SEO 100.
- **`/` (the full app):** performance 84, the rest 100. LCP is 4.1 s, waiting on the chain from app chunk to IndexedDB to settings to the timer background.
