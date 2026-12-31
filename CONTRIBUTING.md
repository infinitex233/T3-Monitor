# Contributing to T3 Monitor / 参与贡献

[English](#english) · [简体中文](#简体中文)

## English

Bug reports, fixes, translations, and regression tests are welcome. For a change to the collector, billing rules, or composer layout, consider opening an issue first so we can agree on the expected behavior.

### Reporting a bug

Include your OS, T3 Code version, T3 Monitor commit, steps to reproduce, and what you expected and observed. If a metric looks wrong, include the provider, model, time range, and a small example with made-up numbers that shows the discrepancy. If the capsule is missing, include the build result and exit code.

Keep private data out of issues and pull requests. Never upload raw conversations, telemetry payloads, databases, credentials, private receiver URLs, or the contents of `dist/` or `.work/`. Crop or redact screenshots before sharing.

### Local development

Use Node.js with built-in SQLite and Zstandard support. Run commands from the repository root. The Node test suite needs no `npm install`, running collector, or provider configuration.

```sh
npm test
```

For UI changes, use a separate checkout if your daily T3 Code setup already points to this project's `dist/`. The build replaces that directory. Install Python Playwright and Chromium once in your test environment, then build and run the browser checks.

```sh
python -m pip install playwright
python -m playwright install chromium
npm run build
python test/browser.py
```

The build reads the installed T3 Code resources. For a custom location, use `npm run build -- "<resources-directory>"` with the folder containing `server.asar`. Look for `composer monitor`. Exit code 2 means T3 fell back to its native UI. The browser test uses synthetic data in isolated Chromium. See the [README](README.md) for testing the actual mount.

### Preparing a pull request

- **Keep the change focused.** Explain the user-visible effect, how to reproduce it, which checks you ran, and anything you could not verify.
- **Protect the host.** Use Custom Frontend and keep the capsule in the composer. Avoid version pins, installation edits, request interception, new runtime dependencies, and separate startup services.
- **Test the behavior.** Add a regression test with synthetic data for a bug fix. For accounting changes, check that retries and subagents count once and that missing prices stay unknown. For UI changes, compare both languages and narrow windows, keep translation keys aligned, and share sanitized before-and-after screenshots when useful.
- **Check shared code before editing.** [The sync script](scripts/sync-agy.mjs) overwrites selected files. Run `npm run sync:agy` only for an intentional refresh from a sibling AGY-Monitor checkout. Review the full diff and preserve attribution. Routine builds and tests work independently.

Contributions to T3 Monitor are licensed under [GPL-3.0-only](LICENSE). Keep [T3 Code's MIT notice](third-party/T3-Code-MIT.txt) with the frontend assets copied during the build.

---

## 简体中文

欢迎反馈问题、修复缺陷、改进翻译或补充回归测试。涉及采集方式、计费规则或输入框布局的改动，建议先开 Issue 讨论预期行为。

### 反馈问题

请提供操作系统、T3 Code 版本、T3 Monitor 提交号、复现步骤、预期结果和实际表现。如果统计有误，请注明供应商、模型和时间范围，并用一组简单的虚构数据说明差异。如果胶囊没有出现，请附上构建结果和退出码。

请保护隐私。不要在 Issue 或 PR 中上传原始对话、遥测报文、数据库、凭据、私有接收地址，以及 `dist/` 或 `.work/` 下的文件。分享截图前请裁剪或遮盖敏感信息。

### 本地开发

请使用内置 SQLite 和 Zstandard 支持的 Node.js，在仓库根目录执行命令。运行 Node 测试无需 `npm install`，也无需启动采集器或配置供应商。

```sh
npm test
```

如果日常使用的 T3 Code 已挂载本仓库的 `dist/`，建议另用一份仓库副本测试界面，避免构建时替换正在使用的前端。在测试环境中首次安装 Python Playwright 和 Chromium 后，即可构建并运行浏览器测试。

```sh
python -m pip install playwright
python -m playwright install chromium
npm run build
python test/browser.py
```

构建脚本会读取本机安装的 T3 Code 资源。自定义安装路径可用 `npm run build -- "<resources-directory>"` 指定包含 `server.asar` 的目录。构建输出应包含 `composer monitor`。退出码 2 表示已回退到原生界面。浏览器测试使用隔离的 Chromium 和合成数据，实际挂载的验证方法见 [README](README.md)。

### 提交 PR

- **聚焦一个问题。** 说明用户能感受到的变化、复现方法、已执行的检查和未能验证的部分。
- **保护宿主。** 通过 Custom Frontend 将胶囊固定在输入框内。不要锁定 T3 版本、修改安装文件、拦截模型请求、增加运行时依赖或设置独立自启服务。
- **验证改动。** 修复缺陷时用合成数据补充回归测试。调整统计逻辑时，检查重试和子代理有无重复计数，缺失的价格应保留为未知。修改界面时，请核对中英文和窄窗口表现，保持两种语言的翻译键一致，必要时附上脱敏的前后对比图。
- **修改共享代码前先核对来源。** [同步脚本](scripts/sync-agy.mjs) 会覆盖部分文件。仅在明确需要从同级 AGY-Monitor 仓库更新源码或价格时运行 `npm run sync:agy`，检查完整差异并保留来源说明。日常构建与测试可以独立完成。

对 T3 Monitor 的贡献遵循 [GPL-3.0-only](LICENSE)。构建时，请为复制的 T3 Code 前端资源保留[原有的 MIT 许可声明](third-party/T3-Code-MIT.txt)。
