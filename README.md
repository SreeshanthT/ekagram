# Ekagram

A desktop Pomodoro timer and to-do list, built with Electron, React, and TypeScript. Tasks and focus sessions live in a local SQLite database — no account, no cloud, no tracking.

[![CI](https://github.com/SreeshanthT/ekagram/actions/workflows/ci.yml/badge.svg)](https://github.com/SreeshanthT/ekagram/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/SreeshanthT/ekagram)](https://github.com/SreeshanthT/ekagram/releases/latest)
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-blue)](https://github.com/SreeshanthT/ekagram/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

## Features

**Timer**

- Classic Pomodoro flow — work sessions, short breaks, and long breaks with a configurable cadence.
- Switch between countdown (work toward a set duration) and count-up (run until you stop) modes.
- Timestamp-based engine that runs in the main process, so the clock stays accurate even when a window is minimized, hidden, or the OS throttles background timers.
- Link a session to a task so completed pomodoros roll up onto that task automatically.
- Ambient sounds (rain, white noise, ticking clock) and a choice of completion chimes, each with independent volume control.
- Custom dial backgrounds, including an animated ambient background.
- A frameless, always-on-top **mini widget** for glanceable progress while you work in other apps, plus a dedicated **focus window** for a distraction-free full view. Opening one automatically closes the other.

**Tasks**

- Today / Tomorrow / This Week / Planned views, bucketed automatically from each task's due date — overdue tasks surface under Today so nothing gets lost.
- Subtasks, priority flagging, manual reordering, and projects (with color labels) to group related work.
- Daily and weekly recurring tasks — completing one auto-creates the next occurrence.
- Bulk actions for multi-select edits, quick-add for fast capture, and a focus-time stats bar backed by logged sessions.

**Data**

- Everything is stored locally in SQLite — nothing leaves your machine.
- One-click backup/export and restore/import of the database file, from Settings.

## Screenshots

_Coming soon — contributions welcome! See [Contributing](#contributing) if you'd like to add screenshots or a GIF of the app in action._

## Installation

Download the latest build for your platform from the [Releases page](https://github.com/SreeshanthT/ekagram/releases/latest):

- **Windows** — `ekagram-<version>-setup.exe` (NSIS installer)
- **macOS** — `.dmg`

Linux builds (AppImage) can be produced from source — see [Building](#building) below.

## Development

Requires Node.js 22+. This is an npm-workspaces monorepo driven by [Turborepo](https://turborepo.com/); run everything from the repo root.

```bash
npm install
npm run dev
```

`npm run dev` starts the desktop app with [electron-vite](https://electron-vite.org/) in watch mode with hot reload for the renderer.

### Backend (runs entirely on your machine)

The API and everything it needs run locally in Docker, with no cloud accounts:

```bash
npm run stack:up     # Postgres, Mailpit, S3 storage, migrations + demo data, and the API with hot reload
npm run stack:down   # stop it (add `-- -v` to wipe the data)
```

Then open the API at http://localhost:3000 (reference at http://localhost:3000/docs) and read the emails it sends at http://localhost:8025. Sign in as `demo@ekagram.local` / `ekagram-demo-1234`. See [deploy/docker](deploy/docker/README.md) for details, or [apps/api](apps/api/README.md) to run the API with Node on your machine instead.

### Web app

With the backend running, `npm run dev:web` serves the web app at http://localhost:5180. Sign up there and open the confirmation email in Mailpit. See [apps/web](apps/web/README.md).

### Useful scripts

| Script                 | Description                                  |
| ---------------------- | -------------------------------------------- |
| `npm run dev`          | Run the desktop app in development mode      |
| `npm run stack:up`     | Run the backend stack in Docker (hot reload) |
| `npm run dev:web`      | Run the web app (http://localhost:5180)      |
| `npm run typecheck`    | Type-check every workspace                   |
| `npm test`             | Run every workspace's unit tests (Vitest)    |
| `npm run lint`         | Lint every workspace                         |
| `npm run build`        | Production build of every workspace          |
| `npm run format:check` | Check formatting across the repo (Prettier)  |

Workspace-specific scripts run with `-w`, e.g. `npm start -w apps/desktop` to preview a production desktop build.

## Building

```bash
npm run build:win -w apps/desktop     # Windows (NSIS)
npm run build:mac -w apps/desktop     # macOS (DMG)
npm run build:unpack -w apps/desktop  # Unpacked build for the current platform, no installer
```

Releases are built and published automatically by [GitHub Actions](.github/workflows/release.yml) when a `v*.*.*` tag is pushed.

## Tech stack

- [Electron](https://www.electronjs.org/) + [electron-vite](https://electron-vite.org/) + [electron-builder](https://www.electron.build/)
- [React 19](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/)
- [Zustand](https://github.com/pmndrs/zustand) for renderer state
- SQLite for local persistence
- [Vitest](https://vitest.dev/) for unit tests

## Project structure

```
apps/
├── api/               # Backend: Fastify REST API (@ekagram/api)
├── web/               # Web app: Vite + React SPA (@ekagram/web)
└── desktop/           # Electron desktop app
    └── src/
        ├── main/      # Electron main process: windows, timer engine, SQLite, IPC handlers
        ├── preload/   # Context-bridge API exposed to the renderer
        └── renderer/  # Window entry points + the Electron PlatformApi adapter
packages/
├── api-client/        # Typed HTTP client generated from the API's OpenAPI spec (@ekagram/api-client)
├── contract/          # Shared zod schemas + types (@ekagram/contract)
├── core/              # Pure timer, date, recurrence and stats logic + golden fixtures (@ekagram/core)
└── ui/                # Shared React UI — screens, stores, i18n, sounds (@ekagram/ui)
branding/              # Logo sources shared by every app
docs/                  # Architecture overview and decision records
```

## Architecture

Ekagram is expanding into a multi-platform product (web, Android, backend with sync). See the [platform architecture](docs/architecture/README.md) and the [architecture decision records](docs/adr/).

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for setup instructions, the checks to run before opening a PR, and an overview of the codebase layout.

## License

[MIT](LICENSE) © Sreeshanth T
