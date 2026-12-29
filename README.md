# T3 Monitor

T3 Monitor is a Custom Frontend extension for T3 Code. It mounts an AGY Monitor-style usage capsule inside the T3 Code composer footer. The capsule sits between the attachment control and the model controls, and opens a compact live panel without adding another row to the composer.

## Features

- Live speed, estimated first-token latency, cache hit rate, billed session tokens, and context usage
- Click-to-open overview, usage history, and settings views
- Provider-wide usage history through T3 Code's server.usageSummary contract
- Model, provider, time-series, cache, cost, and export views reused from AGY Monitor
- Running-thread and subagent indicators from T3 Code's thread state
- Composer-only mounting with no sidebar, title-bar, floating, or CDP injection mode
- Context totals kept separate from billed input tokens
- Unknown or ambiguous prices remain shown as unavailable

## Compatibility

The initial build targets T3 Code 0.1.19-nightly.20261229.6965. The build checks the installed T3 Code version and the ChatView asset digest before producing a frontend. A T3 Code frontend change therefore fails during build instead of silently mounting at an incompatible location.

## Build and test

Run these commands from the project directory.

    npm run build
    npm test
    python test/browser.py

The build reads the installed T3 Code server.asar and writes only to dist/. It does not modify the T3 Code installation. The browser test uses a fresh Chromium context. The isolated T3 integration test uses a temporary T3 profile and does not touch the normal profile.

## Install in T3 Code

1. Run npm run build.
2. Open T3 Code and choose View followed by Use Custom Frontend…
3. Select the absolute dist folder from this project.

Restore the bundled frontend from the same menu when needed.

## Data accuracy

T3 Code reports context snapshots and provider-turn usage through different fields. T3 Monitor displays the context snapshot as a context meter and uses completed provider-turn usage for billed token totals. Speed and first-token latency are calculated from available timestamps and are marked as estimates. Cost is calculated only when the provider usage is complete, the model is unambiguous, cache fields are available, and the model exists in the bundled pricing snapshot.

## License

The monitor implementation is derived from AGY Monitor and remains GPL-3.0-only. T3 Code is used as the host frontend and remains under its own license. See LICENSE and LICENSE-T3.
