<div align="center">

<img src="src/icons/t3-monitor-icon.png" alt="T3 Monitor icon" width="128" height="128" />

# T3 Monitor

**Track generation speed, context usage and token costs in the T3 Code composer**

<a href="https://github.com/infinitex233/T3-Monitor/releases/latest"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/v/release/infinitex233/T3-Monitor?style=flat-square&amp;labelColor=53516B&amp;color=7054CC" />
  <img src="https://img.shields.io/github/v/release/infinitex233/T3-Monitor?style=flat-square&amp;labelColor=403E55&amp;color=7054CC" alt="Latest release" />
</picture></a>
<a href="https://github.com/infinitex233/T3-Monitor/releases"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/downloads/infinitex233/T3-Monitor/total?style=flat-square&amp;labelColor=53516B&amp;color=166DB1" />
  <img src="https://img.shields.io/github/downloads/infinitex233/T3-Monitor/total?style=flat-square&amp;labelColor=403E55&amp;color=166DB1" alt="Total release downloads" />
</picture></a>
<a href="https://github.com/infinitex233/T3-Monitor/stargazers"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/stars/infinitex233/T3-Monitor?style=flat-square&amp;labelColor=53516B&amp;color=AB5B12" />
  <img src="https://img.shields.io/github/stars/infinitex233/T3-Monitor?style=flat-square&amp;labelColor=403E55&amp;color=AB5B12" alt="GitHub stars" />
</picture></a>
<a href="LICENSE"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/license-GPL--3.0--only-6553B8?style=flat-square&amp;labelColor=53516B" />
  <img src="https://img.shields.io/badge/license-GPL--3.0--only-6553B8?style=flat-square&amp;labelColor=403E55" alt="GPL-3.0-only license" />
</picture></a>
<a href="#setup"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/OS-Windows-2366AC?style=flat-square&amp;labelColor=53516B" />
  <img src="https://img.shields.io/badge/OS-Windows-2366AC?style=flat-square&amp;labelColor=403E55" alt="Windows setup" />
</picture></a>
<a href="#setup"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/npm%20deps-0-087769?style=flat-square&amp;labelColor=53516B" />
  <img src="https://img.shields.io/badge/npm%20deps-0-087769?style=flat-square&amp;labelColor=403E55" alt="No npm runtime dependencies" />
</picture></a>

[简体中文](README.zh-CN.md) · English

[Features](#features) · [Setup](#setup) · [Metrics](#metrics) · [Troubleshooting](#updates-and-troubleshooting) · [Changelog](CHANGELOG.md) · [Development](#development)

</div>

---

## Features

The **usage capsule** sits between the attachment button and the model picker. It shows generation speed, time to first token (TTFT), cache hit rate and context usage. Secondary metrics disappear as the window narrows. Hover for the latest request or click to open the panel.

| View | What you can do |
| --- | --- |
| **Live** | Check session totals and inspect individual requests in time order. Select an agent badge to filter requests from the parent or a direct subagent. Each agent has its own context window. |
| **Usage** | Compare token composition, trends and model rankings for today, the last 24 hours, 7, 14 or 30 days, all history or a custom range. Hover over a model for per-route cost subtotals. |
| **Settings** | Switch between English and Simplified Chinese, choose Liquid Glass or Classic, adjust the accent color, font size and model labels, or update the plugin in one click. |

Export request details and usage summaries as Excel workbooks (`.xlsx`) or copy them as Markdown reports.

## Setup

These instructions cover the Windows desktop app. Install T3 Code and a Node.js build with built-in SQLite and Zstandard support. You can skip `npm install`. AGY Monitor is not required.

### 1. Build the custom frontend

**Release ZIP** · Starting with v0.1.2, download [t3-monitor.zip](https://github.com/infinitex233/T3-Monitor/releases/latest/download/t3-monitor.zip), extract it and open PowerShell in the `t3-monitor` folder. This asset includes the manifest needed for one-click updates. GitHub’s automatic source archives omit it.

**Git** · To use a checkout, run these commands in PowerShell.

```powershell
git clone https://github.com/infinitex233/T3-Monitor.git
Set-Location T3-Monitor
```

For either installation, run the following commands in the project folder. The last three lines print the paths to Node, the collector script and the frontend directory for the next steps.

```powershell
npm run build
(Get-Command node.exe).Source
(Resolve-Path .\scripts\watch.mjs).Path
(Resolve-Path .\dist).Path
```

Look for `composer monitor` in the build output. For a custom T3 Code installation, run `npm run build -- "<resources-directory>"` with the folder containing `server.asar`. The build reads the installed frontend assets and leaves the installation untouched.

### 2. Start the local collector

In **T3 Code → Settings → MCP**, add a command server to the current environment.

| Field | Value |
| --- | --- |
| Name | `t3-monitor` |
| Command | The absolute path to `node.exe` from step 1 |
| Arguments | The absolute path to `scripts\watch.mjs` as the only argument |
| Start with every session | Enabled |

T3 manages the collector over stdio when a session starts. The server exposes no tools to the model. Only one instance collects data at a time. A waiting instance takes over when the owner exits. No OS startup entry is needed.

### 3. Load and verify

Choose **View → Use Custom Frontend…** and select the `dist` directory from step 1. Open a session and look for the capsule in the composer. After a request finishes, click the capsule to check its details in Live. Use the same menu to restore the bundled frontend.

<details>
<summary>Optional · Enable request timing for Codex</summary>

Wait until the target Codex instance is idle before changing launch arguments. Run these commands from the repository root.

```sh
node scripts/telemetry.mjs enable
node scripts/telemetry.mjs status
```

`enable` configures local OTLP export for the T3-managed Codex instance and disables prompt logging. The next Codex App Server picks up the change. `status` checks configuration only. Actual timings require fresh request samples.

Run `node scripts/telemetry.mjs disable` to remove these arguments. All three actions accept an optional provider instance ID after the action name. The default is `codex`. The script refuses changes during unfinished runs and leaves global Codex settings, model routes and proxies untouched.

</details>

<details>
<summary>Custom data directories</summary>

Set these environment variables on the MCP server as needed for a non-default profile. Use the corresponding environment when running the telemetry script manually.

| Variable | Purpose |
| --- | --- |
| `T3_USERDATA_DIR` | T3 user data, default `~/.t3/userdata` |
| `CODEX_HOME` | Codex home directory, default `~/.codex` |
| `CLAUDE_CONFIG_DIR` | Claude configuration directory, default `~/.claude`. History lives under `projects`. |
| `T3_MONITOR_DATA_DIR` | Private collector data, default `t3-monitor` under T3 user data |
| `LOCALAPPDATA` | Set this if the Windows child process does not inherit it so the collector can detect T3 updates at the default install location. |

</details>

## Metrics

| Session summary | How to read it |
| --- | --- |
| Speed | Median generation rate across eligible requests. Very short or unreliable observations are excluded. |
| TTFT | Mean time from request start to the first text or tool argument delta across valid samples. Earlier reasoning can start the decode window. |
| Cache | Cached input tokens divided by total input tokens. **Cache (partial)** includes only records with both counts available. |
| Cost | Reported costs take precedence. **Cost subtotal** sums the records with known prices. Hover to see how many records could not be priced. |

For long conversations, the monitor matches earlier turns from local history by ID. While history is loading or has a gap, all four summary values show **—**. You can still inspect individual requests. Hover over a dash to see why the value is unavailable, or over Cost to see any known subtotal.

<details>
<summary>Why can a historical session show a context total without a full breakdown?</summary>

T3 can report the amount of context in use and the window limit. Classifying that content also requires matching local request records. The monitor estimates text usage from instructions, tools, messages, tool results and post-compaction history, then reconciles those estimates to the reported input. It excludes Base64 image data from text counts and counts the latest reply once.

While local records catch up, Codex can keep the previous input breakdown and mark new input as pending. Imported Codex sessions can recover the last request and window limit when the native session ID matches. If a verified Antigravity breakdown accounts for only part of the reported total, the difference stays unclassified. Missing evidence leaves gaps in the display.

**Context usage and cumulative usage are separate.** Later requests may reuse earlier input. The monitor never adds the context window to billed tokens.

</details>

<details>
<summary>How are historical requests and subagent totals reconciled?</summary>

The collector reads local history in read-only mode. Native requests replace a completed T3 turn summary only when all reported billing dimensions agree. The monitor never sums both sources.

- **Codex** reads plain and Zstandard-compressed rollouts and deduplicates by response ID. Imported records must reconcile with the provider ledger or match each host billing record by time and token counts.
- **Claude** reads local project transcripts and deduplicates by assistant message ID. After log rotation, the monitor can reuse T3’s local numeric cache when both transcript and record IDs match.
- **Antigravity** uses the bundled AGY Monitor SQLite and Protobuf readers. Other providers use available T3 summaries.

Direct subagents keep separate contexts. Reusing a child thread counts its history once. Confirmed turns remain visible after a child finishes until the local snapshot catches up. Rollbacks remove only linked turns. Where evidence is incomplete, the monitor shows the available turn count or a dash. It never estimates request counts from chat messages.

The collector matches stream observations by session, input, cache, output and completion time. It ignores ambiguous matches. Late samples invalidate cached sessions, even across restarts. Previously measured timings can carry over when the turn, request position, model, token counts and completion time agree.

</details>

<details>
<summary>Why do model names and costs differ between Live and Usage?</summary>

Live preserves recorded reasoning effort, for example `6.3-astra high`. Usage prices each route first, then groups matching models across providers and effort levels under stable names such as `gpt-6.3-astra`.

If a whole group lacks prices, the monitor estimates costs using the local catalog. A single request can qualify for long-context rates. Grouped records without individual prompt sizes use standard rates. Partially priced groups retain their known subtotal and mark the remainder unknown.

Custom ranges use whole calendar days in the middle and hourly queries at the exact edges. Each hourly query covers at most 24 hours. If any part of the selected range requires authorization, Usage clears cached results and disables export.

</details>

## Updates and troubleshooting

- **Update the plugin.** Select **Update** in **Settings → Data & Maintenance**. If a stable release is available, Monitor installs it, rebuilds locally and swaps the panel and collector worker while keeping the chat page and draft. Git installs require a clean official main branch that can fast-forward to the release tag. ZIP installs verify the GitHub asset SHA-256 and the managed files, stopping on local edits.
- **Upgrading from v0.1.2 or earlier.** Some Nightly builds strip the request origin. If the old version cannot check for updates, follow the setup instructions to upgrade manually. After either type of upgrade, reconnect `t3-monitor` once while sessions are idle and reload the frontend. Subsequent routine updates keep the chat page open.
- **The install could not be confirmed.** Monitor never automatically repeats an install after a lost connection. Select **Update** again later to check the installed version first.
- **The capsule disappeared after a T3 update.** The collector detects changes to the default installation and rebuilds the frontend. A build reporting `native fallback` (exit code 2) could not identify a unique mount point and kept the native interface. Check the installation path and build output.
- **The build failed during a plugin update.** Monitor keeps the last working frontend and attempts to roll back the installation. If files changed during the build, review and save your edits before retrying.
- **The capsule is visible but empty.** Start a session and confirm that `t3-monitor` is running in the current environment. Opening the desktop alone may leave the collector idle. For a one-time refresh, run `node scripts/watch.mjs --once` only while the collector is stopped.

## Data and privacy

The receiver listens only on loopback, at `127.0.0.1:43187` by default. OTLP uses a private per-installation path, rejects telemetry requests with browser origins and discards event bodies and unrelated attributes. Timing records retain hashed session keys, timestamps and counts.

> **Keep `dist/` private.** Snapshots in `dist/monitor/local` contain thread, turn, run and task identifiers, model labels, recorded effort and numeric measurements. Do not publish the receiver path, database, `dist/` or `.work/`.

## Development

```sh
npm test
npm run build
python test/browser.py
```

The browser suite requires Python Playwright and Chromium. It uses synthetic data in an isolated browser. Building replaces this checkout’s `dist/` directory. See the [contributing guide](CONTRIBUTING.md#english) for setup instructions.

Only maintainers refreshing shared sources need a sibling AGY-Monitor checkout. Running `npm run sync:agy` overwrites selected readers, shared modules and the price catalog. Review the generated diff.

## Credits and license

T3 Monitor reuses telemetry calculations, model pricing and UI components from [AGY Monitor](https://github.com/infinitex233/AGY-Monitor). The icon pairs AGY Monitor’s waveform with the night sky palette of T3 Code Nightly. AGY Monitor began as a fork of [yuhuan-dev/antigravity-usage-monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor). Thanks to the original author and contributors for the collector, SQLite and Protobuf readers, and overlay architecture.

T3 Monitor is licensed under [GPL-3.0-only](LICENSE). The local build copies frontend assets from your T3 Code installation and includes [T3 Code’s MIT notice](third-party/T3-Code-MIT.txt) in `dist/LICENSE-T3`.
