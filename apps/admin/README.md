# Ekagram Admin

The admin dashboard (ADR 0009). It's a separate app: nothing in the web app or the packages imports it (an ESLint rule enforces this), so it's never in their bundles. In production it's its own site on the `admin.` subdomain, deployed with v0.9.0.

## Run it

1. Start the local stack: `npm run stack:up`. It trusts `http://localhost:5175` (`TRUSTED_ORIGINS` in `deploy/docker/compose.dev.yml`). If your stack was already running before that origin was added, recreate the API container.
2. Start the dashboard: `npm run dev:admin`, which serves <http://localhost:5175>. It calls `VITE_API_URL` (default `http://localhost:3000`).
3. Sign in with an account that has the `admin` role. Other accounts are signed out with a message.

## How access works

- **The admin role:** every `/admin/*` API route requires it (`requireAdmin`). A test walks through all admin routes and checks that anonymous requests get 401 and non-admins 403.
- **Step-up re-authentication:** sensitive changes also need the admin's password, confirmed within the last 10 minutes (`POST /admin/step-up`, `requireStepUp`). The app asks for it when the API answers `step_up_required`, then retries the change.
- **Audit log:** every change, and every step-up whether it succeeded or failed, is written to the audit log.
