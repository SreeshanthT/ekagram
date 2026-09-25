# @ekagram/contract

The single source of truth for Ekagram's data shapes and validation rules: zod schemas plus the TypeScript types inferred from them. Every client (desktop, web, admin) and the API import from here, so a limit or a field only ever changes in one place. Android gets the same rules through the generated OpenAPI spec (#105).

## Entry points

| Import                        | Contents                                                     | Use from                                               |
| ----------------------------- | ------------------------------------------------------------ | ------------------------------------------------------ |
| `@ekagram/contract`           | All schemas (`taskSchema`, `newTaskSchema`, …) and all types | Anywhere for **types**; main process / API for schemas |
| `@ekagram/contract/constants` | `DEFAULT_SETTINGS`, `SETTINGS_LIMITS` — plain values, no zod | UI code that needs runtime values                      |

UI bundles must only take **types** from the main entry (`import type { … }`). Its schemas are built at import time, which would add zod to the bundle and trip strict CSPs (zod probes `new Function`). The desktop ESLint config enforces this for the renderer and preload.

## Conventions

- Define the schema, then derive the type with `z.infer` — never hand-write a parallel interface.
- Put field-level rules (ids, ISO dates, tags, colors) in `common.ts` and reuse them.
- Input shapes (`newTaskSchema`, `taskUpdateSchema`) are derived from the entity schema with `pick` / `omit` / `partial`, so they can't drift from it.
- Keep `constants.ts` free of runtime imports.

## Scripts

```bash
npm test -w @ekagram/contract        # schema edge-case tests
npm run typecheck -w @ekagram/contract
```

The package ships TypeScript source (no build step); Vite, electron-vite and Vitest compile it where it's used.
