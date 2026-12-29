# T3 Monitor

T3 Monitor mounts a usage capsule between the attachment and model controls in the T3 Code composer. Click it to inspect requests, context, running threads, usage by provider and model, or settings. Narrow windows hide metrics as space runs out. Select the footer metrics, overview metrics and detail columns in Settings.

## Windows setup

Use a recent Node.js release with built-in SQLite and Zstandard support. From the repository directory run

    npm run build
    npm start

In T3 Code choose **View → Use Custom Frontend…** and select the absolute path of the **dist** folder. Restore the bundled frontend from the same menu. The build reads the installed server archive and leaves the installation untouched.

The collector runs until stopped. Start it again after signing in to Windows. There is no scheduled task or startup entry. For a one-time refresh with the collector stopped, run **node scripts/watch.mjs --once**. Removing **.work/collector.pid** stops a hidden instance on its next polling cycle.

The build discovers the installed ChatView and checks its structure. It has no version allowlist or fixed asset digest. The collector watches the installed archive for updates. If integration points cannot be identified unambiguously, the build keeps the native client and reports exit code 2. Future layout or database changes can require an adapter update.

## Measurement sources

- T3 provides the session directory, provider turns, context limit and environment-wide usage summary. The collector reads local, non-archived provider turns. It never adds context usage to billed tokens. The Usage tab follows T3 permissions, scope and pricing.
- AGY Monitor contributes its accounting tuple reader, speed measurement, sample filters, median, TTFT summary, model normalization and pricing code. Run **npm run sync:agy** to refresh the vendored modules from the sibling AGY-Monitor checkout, then rebuild and restart the collector.
- Codex request records are deduplicated by response ID. When T3 supplies complete turn totals, native input and output must reconcile with those totals. Otherwise the monitor keeps the turn summary. It never derives latency or generation rate from the arrival of a final chat message.
- For requests routed through Magpie, the optional reader matches local usage records by native session, response ID and token counts. The first-content time uses **ttft_ms**. Earlier reasoning can start the speed measurement. The prompt mix comes from matching route records, including compressed daily logs. The breakdown is estimated by Magpie and must reconcile with the counted input. T3 supplies the context limit and the latest output is counted once.
- Without a matching gateway record, Codex can report first-token time for the first request of a completed turn. A stream item can supply a speed observation without establishing TTFT. Missing measurements appear as a dash. Without prompt categories the monitor uses the input, cache and output counters available for that snapshot.
- Local inputs default to the T3 user data directory, Codex home, AGY Monitor panel data directory and the portable Magpie data directory or user configuration directory. Override with **T3_USERDATA_DIR**, **CODEX_HOME**, **USAGE_MONITOR_DATA_DIR** and **MAGPIE_DATA_DIR**. Start portable Magpie before the collector for automatic discovery.

## Privacy and tests

The local snapshots in **dist/monitor/local** contain thread and turn identifiers, model labels, timing and numeric usage. The collector opens no network listener and exports no prompts, tool arguments, account names or credentials. Keep **dist** and **.work** private. Both are ignored by Git. Never publish or serve the built folder as a public site.

    npm test
    python test/browser.py

Build first for the Playwright test. Its Chromium context intercepts all requests and uses synthetic data.

## License

The monitor implementation is derived from AGY Monitor and remains GPL-3.0-only. T3 Code remains under its own license. See LICENSE and LICENSE-T3.
