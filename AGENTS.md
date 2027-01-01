# AGENTS.md — T3 Monitor

Instructions for AI coding agents working in `infinitex233/T3-Monitor`.

## 1. Identity and scope

- Keep T3 Monitor a lightweight, local monitor inside the T3 Code composer. Match AGY Monitor's Live, Usage, and Settings behavior. Preserve the package and environment MCP server name `t3-monitor`.
- Use Node.js ESM with built-in SQLite and Zstandard. Keep the runtime free of third-party npm dependencies. A standalone checkout must build and run without AGY Monitor, its source tree, or Magpie.
- Reuse AGY Monitor's backend and display rules. Preserve its GPL-3.0 attribution and `LICENSE`. Copy `third-party/T3-Code-MIT.txt` unchanged to `dist/LICENSE-T3` alongside T3 Code's frontend assets.
- Mount only through T3 Code's Custom Frontend. Never modify the host installation, inject through a debugging port, or intercept or proxy model requests. Keep the fixed composer placement. Leave brand icon design to a separate task.

## 2. Repository map

| Area | Where to start |
| --- | --- |
| Host detection and frontend replacement | `scripts/host.mjs` matches ChatView. `scripts/build.mjs` reads the installed `server.asar`, stages the frontend, and swaps it into `dist/`. |
| Collector lifetime and updates | `scripts/watch.mjs` owns the MCP transport and update checks. `scripts/lock.mjs` manages exclusive ownership. `scripts/collect.mjs` runs history processing in a worker. |
| Request history and timing | `backend/local.mjs` assembles snapshots. `backend/history.mjs` and `backend/requests.mjs` read provider records. `backend/otel.mjs` and `backend/measurements.mjs` handle stream observations and local storage. |
| AGY reuse | Check the overwrite list in `scripts/sync-agy.mjs` before editing `trajectory-metrics.mjs`, readers, pricing, or shared helpers. Keep T3 adaptations outside files the sync replaces. |
| Thread and subagent data | Follow subscriptions in `src/host.js` and snapshots in `src/native.js` through `src/telemetry.js` to `src/store/telemetryStore.js`. Check billing reconciliation in `shared/reconcile.mjs`. |
| Model names, cost, and context | Start with `shared/model-identity.mjs`, `src/pricing.js`, and `src/context.js`. Check exports in `src/core/reportExporter.js`. |
| Capsule, overlays, and tabs | Start with `src/components/layout/WindowOverlayShell.js`, `src/components/widgets/CapsuleBarWidget.js`, and `src/views/`. Check keyboard handling in `src/escape.js`. |

## 3. Key invariants

### Host and UI

- Rediscover each integration point by structure after updates. Never pin a T3 version, asset filename, build hash, or minified identifier. Require exactly one match per role. Fall back to the native client on ambiguity. Preserve the last working frontend on build errors.
- Keep the clickable capsule between attachment and model controls. Hide secondary metrics first on narrow screens. Keep the hover preview and expanded panel centered on the capsule within the viewport. Long model names may widen details. Agent state changes alone must not shift the panel.
- Keep the session summary fixed at Speed, TTFT, Cache, and Cost. Do not add a metric editor, placement selector, placement explanation, or extra persistent bar.
- Reuse incremental DOM updates in `src/core/`, Shadow DOM isolation, and theme and scale tokens in `src/styles/`. Keep `src/i18n/zh-CN.js` and `src/i18n/en-US.js` keys aligned. Set and restore the locale in formatting tests.
- Release subscriptions, timers, observers, and pending requests on thread, environment, or window changes and on unmount. Consume Esc only when dismissing a monitor overlay. Preserve host shortcuts and IME behavior. Never send test keystrokes to the user's desktop.

### Measurement and accounting

- Read T3 and provider history in read-only mode. Match by environment, thread, and native turn. Reuse AGY's SQLite and Protobuf readers for Antigravity. Deduplicate Codex responses and Claude assistant messages by ID. Replace completed T3 totals with native rows only when all reported billing dimensions reconcile. Otherwise retain the T3 summary. Never sum both sources.
- Count each direct child's steps once, including reused threads. Keep contexts separate. Retain confirmed turns until snapshots catch up. Roll back only the affected turns. Never infer request counts from chat messages.
- Measure TTFT from request start to the first text or tool argument delta. Distinguish reasoning onset, decoding, and total turn duration. Leave ambiguous or insufficient observations unknown. Never time requests from UI message arrival. Use the median eligible speed and mean valid TTFT.
- Bound context estimates by reported totals. Keep context separate from billing and count cached and reasoning tokens once. Preserve T3's permissions and time boundaries. If access is restricted, clear cached results and disable export.
- Price each route before grouping models across providers and effort levels. Honor reported costs and apply the shared catalog to fully unpriced buckets. Preserve partial subtotals and unknown prices. Show recorded effort in Live (e.g. `6.3-astra high`) and stable names in Usage (e.g. `gpt-6.3-astra`). Check totals across tables, charts, and exports.

### Lifecycle and privacy

- Use T3's MCP management interface for the environment-level stdio service. Enable `eager`, expose zero tools, and exit on pipe closure. Allow one owner to listen, collect, and rebuild. Other sessions wait for takeover. Keep incremental reads, caching, and idle backoff. Never add OS startup entries, scheduled tasks, or a separate daemon.
- Never hand-edit MCP settings. Keep routine builds independent of provider settings, routing, proxies, and global Codex configuration. Before changing OTLP arguments, verify the provider is idle. This conversation counts as active. Never force a host restart or shutdown to test changes.
- Bind only to loopback. Keep prompt logging off. Retain only essential counts, timings, model metadata, and correlation IDs. Never collect credentials, persist raw requests, or embed raw conversations in the frontend.
- Keep `dist/`, `.work/`, databases, private receiver paths, local screenshots, and the user's `t3-monitor/` data out of commits and distributions. Use synthetic fixtures and temporary directories. Never test against live snapshots. Put agent-generated screenshots and scratch files under `.work/` and clean up your own artifacts after verification.

## 4. Commands and workflows

Run from the repository root. Follow the parent workspace's shell instructions. On Windows, use the designated Git Bash for routine commands and profile-free PowerShell for Windows-specific operations. Put complex operations in scripts.

- **Sync only when needed.** Run `npm run sync:agy` against the sibling AGY-Monitor checkout. Review the generated diff, catalog, and licensing.
- **Test changes.** Run `npm test`. For collector changes, cover two-instance handoff, shutdown, and recovery. For accounting changes, cover history restoration, retries, compaction, rollbacks, late samples, and missing data. Check child thread behavior in `test/agents.test.mjs` and host fallback in `test/update.test.mjs`.
- **Build and verify UI changes.** Run `npm run build`. Expect `composer monitor`. Exit code 2 means native fallback and must never be reported as a successful mount. Then run `python test/browser.py` in isolated Chromium. Check both languages, narrow layouts, thread switching, and Esc.
- **Inspect telemetry.** Run `node scripts/telemetry.mjs status` for configuration. Verify the listening process and fresh samples separately. Use `node scripts/watch.mjs --once` for a manual refresh only while the collector is stopped.

### Local verification and delivery

- Check that Custom Frontend points to this checkout's `dist/`. Compare `dist/.t3-archive` with the installed archive's modification time and size. Check the host version in `dist/.t3-monitor`. Verify the composer mount, managed process owner, single loopback listener, and history index updates. Distinguish configured settings, running processes, and behavior you directly verified.
- Push only when requested. Verify the target repository, commit contents, and remote branch SHA. Treat releases as separate tasks. Write concise user-facing notes in Chinese and English. AGY's plugin packaging workflow does not apply here.

### Release notes

- Keep `CHANGELOG.md` in descending version order. Add a `## vX.Y.Z` section matching `package.json`. The release workflow uses the tag alone as the title and copies this section's body to GitHub Releases.
- Write `### 更新内容` first and `### What's Changed` second. Use matching numbered lists with a **short bold headline** for each item. Lead with the change users will notice most. Give each change one or two sentences, aiming for at most 60 Chinese characters or 35 English words.
- Include migration steps only when users need to act. Omit routine installation instructions, development details, and test or build reports. Use inline code for visible settings, examples, commands, and versions.
- End with `[Full Changelog](https://github.com/infinitex233/T3-Monitor/compare/vPREVIOUS...vX.Y.Z)`. Preview the exact release body locally with `node .github/release-notes.mjs vX.Y.Z` before tagging.
