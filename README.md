# T3 Monitor

T3 Monitor mounts a usage capsule between the attachment and model controls in the T3 Code composer. Click it to inspect requests, context, running threads, usage by provider and model, or settings. The capsule shows speed, TTFT, cache hit rate and context usage. Narrow windows hide metrics as space runs out. The detail table shows time, model, speed, TTFT, cache hit rate and cost.

Session Summary always shows Speed, TTFT, Cache and Cost. Speed uses the AGY median of eligible request rates. TTFT averages valid first-token delays. Cache is the share of session input tokens served from cache. Session cost stays unknown if any price is missing. Hover over the value for the priced subtotal and missing count. Hover over the capsule for the latest request metrics.

Live groups direct subagents under their parent and shows each agent's step count. The detail table combines requests in time order. Select an agent badge to filter the rows. Reusing a child thread counts its history once. Each agent keeps its own context window.

When a child finishes, Live keeps its confirmed turns until the local snapshot catches up. Partial host updates are matched by turn ID. Rollbacks remove linked turns, and missing records leave the full session cost unknown. The Usage tab clears cached results and disables export if any part of a requested range requires access.

## Windows setup

Use a recent Node.js release with built-in SQLite and Zstandard support. From the repository directory run

    npm run build

In **T3 Code → Settings → MCP** add an environment command server named **t3-monitor**. Choose the absolute path to Node as the command and the absolute path to **scripts/watch.mjs** as its only argument. Enable **Start with every session**. For a non-default profile, supply the data paths below as environment variables. On Windows, pass **LOCALAPPDATA** if the child does not inherit it so the watcher can detect T3 updates. This zero-tool server uses stdio for its lifetime. No Windows startup item is needed.

For request-level Codex timing, run **node scripts/telemetry.mjs enable** once when T3 is idle. It adds local OTLP export to the T3 Codex launch arguments and disables prompt logging. The model provider, proxy and global Codex configuration stay unchanged. New Codex App Servers pick up the telemetry setting. Use **status** to check or **disable** to remove the OTLP arguments. Optionally pass a provider instance ID after the action. Changing provider configuration can interrupt active sessions, so the script refuses changes during unfinished runs. Builds and routine collection never write provider settings.

In T3 Code choose **View → Use Custom Frontend…** and select the absolute path of the **dist** folder. Restore the bundled frontend from the same menu. The build reads the installed server archive and leaves the installation untouched.

The first managed session starts collection. Opening the desktop alone may leave it idle until T3 starts a session. Additional sessions wait for ownership and take over when the owner exits. The OS releases the lock even on abrupt termination. The PID file is diagnostic only. After the last session closes, no collector is needed. For a one-time refresh with the collector stopped, run **node scripts/watch.mjs --once**.

The build discovers the installed ChatView and checks its structure. It has no version allowlist or fixed asset digest. The collector checks the archive timestamp and size for updates, including between restarts. It stages the new client separately and preserves the existing frontend on build errors. If integration points cannot be identified unambiguously, the build keeps the native client and reports exit code 2. Future layout or database changes can require an adapter update.

## Manual plugin updates

In **Settings → Data & Maintenance**, select **Check Updates**. A second click installs the offered version. The managed collector uses Git to check the official HTTPS origin’s main branch and compares the numeric package version. Installation requires a clean main checkout and a fast-forward. If the build fails after the fast-forward, the previous frontend stays available and another check offers a rebuild. Reload the frontend after installation. Restart the managed MCP service when idle to load changes to the watcher itself.

## Measurement sources

- T3 provides the session directory, provider turns, context limit and environment-wide usage summary. The collector reads local, non-archived provider turns. It never adds context usage to billed tokens. The Usage tab respects T3 permissions, scope and reported costs.
- Live shows the recorded reasoning effort when available, for example `6.3-astra high` or `gpt-6.3-astra high`. Usage groups matching models across providers and effort levels after pricing. Rankings, charts and exports use stable names such as gpt-6.3-astra and gemini-helium. Hover over a ranking name for the original routes and their subtotals.
- For fully unpriced model buckets, Usage applies the same local price catalog as Live, including routed names such as `auto/gpt-6.3-astra`. A single request can qualify for long-context rates. For grouped requests, Usage estimates at standard rates because the summary omits individual prompt sizes. Mixed buckets keep the known subtotal and mark the remainder unknown.
- Antigravity uses the vendored AGY Monitor SQLite and Protobuf readers against native conversation databases. It shares model-step extraction, speed filters, median, TTFT summary and pricing code. No second monitor or gateway is required. Developers can run **npm run sync:agy** to refresh vendored sources from a sibling checkout.
- Codex reads plain and Zstandard-compressed rollouts and deduplicates by response ID. Claude reads local project transcripts under CLAUDE_CONFIG_DIR (by default ~/.claude) and keeps one usage record per assistant message ID. All reported billing dimensions must reconcile with completed T3 turns. Other providers fall back to T3 summaries.
- Imported sessions use the native session ID from the previous runtime. Codex history must balance against the provider ledger or match every host billing record by time and token counts. For rotated Claude logs the collector can use T3's local numeric usage cache when both transcript and record IDs agree. When a transcript is missing or inconsistent, the directory shows the available turn count or a dash. Chat messages never stand in for requests.
- Native history processing runs in one worker owned by the active collector. Late timing records invalidate cached sessions across restarts. Custom usage ranges use exact hourly edges and whole calendar days in the middle, with each hourly query limited to 24 hours.
- Prior numerical timings can migrate from existing snapshots if the turn, request position, model, token counts and completion time agree.
- The built-in receiver matches stream observations by session, input, cache, output and completion time. Ambiguous matches are ignored. First content is the first observed text or tool argument delta. Earlier reasoning can start the decode window. If reasoning is hidden, only answer tokens count toward observed decode speed. Unreliable rates stay blank. Without stream telemetry a completed turn can supply first-request latency and rollout items may provide a speed observation.
- Local context estimates use instructions, tools, messages, tool results and post-compaction history. UTF-8 length estimates are reconciled to the reported input. The latest output is counted once. While local records catch up within a running Codex turn, the last input breakdown stays visible and input growth is marked Pending. Missing data can remain unclassified. Cache hits stay in usage metrics. Base64 image content is excluded from text counts.
- Imported Codex history can restore the last request and its reported window limit when the active provider session matches. For Antigravity, a smaller prompt breakdown must match the request step and token counters. The difference from T3’s total stays unclassified.
- Override data locations with **T3_USERDATA_DIR**, **CODEX_HOME** and **T3_MONITOR_DATA_DIR**. The monitor keeps its own SQLite database and private receiver path in the **t3-monitor** subdirectory of T3 user data, outside the web frontend.

## Privacy and tests

The collector binds only to **127.0.0.1:43187**. It accepts OTLP JSON on a per-installation path, rejects browser origins and discards event bodies and unrelated attributes. Timing records contain hashed session keys, timestamps and counts. Local snapshots in **dist/monitor/local** contain T3 thread, turn, run and task identifiers, model labels, recorded effort and numeric measurements. Keep the database, receiver path, **dist** and **.work** private. Do not publish the built folder as a public site.

    npm test
    python test/browser.py

Build first for the Playwright test. Its Chromium context intercepts all requests and uses synthetic data.

## Acknowledgments

T3 Monitor builds on [AGY Monitor](https://github.com/infinitex233/AGY-Monitor), reusing its telemetry calculations, model pricing, and UI components. AGY Monitor began as a fork of [yuhuan-dev/antigravity-usage-monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor). Thanks to the original author and contributors for the telemetry collector, SQLite and Protobuf readers, and overlay architecture.

## License

T3 Monitor is licensed under [GPL-3.0-only](LICENSE).

The local build copies frontend assets from your T3 Code installation and includes [T3 Code's MIT notice](third-party/T3-Code-MIT.txt) in `dist/LICENSE-T3`.
