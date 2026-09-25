# 0006. Native Android with Kotlin + Jetpack Compose

- Status: Accepted
- Date: 2026-09-25

## Context

The timer has to be reliable on Android: it must keep counting in the background, survive the process being killed, and fire on time. The app needs Play Billing, AdMob and a local offline store as first-class features.

## Decision

- **Language and UI:** Kotlin, Jetpack Compose, Material 3, MVVM with unidirectional data flow, Hilt.
- **Storage and background work:** Room (local mode, and the cache in remote mode), DataStore, WorkManager (sync).
- **Networking:** a Ktor client generated from the published OpenAPI spec, with kotlinx.serialization.
- **Timer:** timestamp-based, the same model as desktop. It runs from a foreground service, with an exact alarm for the end of each phase and notification actions.
- **Modules:** `:app`, `:core:{model,database,network,data,timer,designsystem}`, `:feature:{timer,tasks,stats,settings,auth,notes,calendar,ai}`.
- **SDK levels:** minSdk 26, target the latest SDK.
- **Parity:** unit tests run the golden fixtures from `packages/core` (recurrence, date groups, stats).

## Consequences

- The best native behaviour and the smoothest platform integration.
- The UI is written separately from the React UI, so features ship on Android after desktop and web.
- iOS would need its own decision later (Compose Multiplatform or SwiftUI).
