# Changelog

## v0.1.5

### 更新内容

1. **减少明细首屏截字**　液态玻璃主题会按文字位置微调卡片留白，尽量让面板底边落在行间。面板高度和明细行高保持不变。
2. **合并跨供应商的同款模型**　用量统计和导出会合并带不同供应商前缀的已识别模型。费用先按各自线路计算，优先采用已上报的金额。
3. **统一多会话浮窗样式**　浮窗和实时面板使用相同的状态圆点和子代理展开按钮。等待确认时保留文字提示。
4. **改进 Antigravity 上下文分类**　请求匹配时，按实际输入量校准偏高的分类估算，并将本轮已计入上下文的输出归入模型回复。

### What's Changed

1. **Fewer clipped rows on opening Live.** Liquid Glass adjusts card spacing to keep the bottom edge between lines of text. Panel and row heights stay the same.
2. **Combined usage across providers.** Usage and exports group recognized models across provider prefixes. Costs are calculated per route, with reported amounts taking priority.
3. **Consistent session controls.** The floating session list now uses the same status dots and subagent toggles as Live. Pending approvals keep their text labels.
4. **More accurate Antigravity context breakdowns.** For matched requests, inflated category estimates scale down to the actual input count. Current output included in context counts toward the assistant's reply.

[Full Changelog](https://github.com/infinitex233/T3-Monitor/compare/v0.1.4...v0.1.5)

## v0.1.4

### 更新内容

1. **明细首屏显示完整行**　液态玻璃主题下，打开实时监控时，底部放不下的明细行会在滚动后显示，面板高度保持不变。
2. **固定会话总览标题**　「缓存」和「费用」不再随数据完整度改名。悬停数值可查看缺失记录和已计价小计。
3. **合并维护按钮**　液态玻璃主题下，「一键更新」和「恢复默认」共用一个工具条，悬停时单独高亮。恢复默认仍需二次确认。

### What's Changed

1. **Full rows on opening Live.** In Liquid Glass, a detail row that only partially fits at the bottom appears when you scroll. The panel keeps its height.
2. **Stable session summary labels.** Cache and Cost keep their names even when records are incomplete. Hover over the values to see missing counts and the known subtotal.
3. **Grouped maintenance controls.** In Liquid Glass, Update and Reset Defaults share a toolbar with individual hover highlights. Resetting still requires confirmation.

[Full Changelog](https://github.com/infinitex233/T3-Monitor/compare/v0.1.3...v0.1.4)

## v0.1.3

### 更新内容

1. **修复一键更新**　解决部分 T3 Code Nightly 无法检查更新的问题。若安装时连接中断，面板会提示核对结果，避免重复安装。
2. **精简实时活动**　运行状态用圆点表示，等待确认时保留文字。子代理数量移到标题旁，模型与耗时分列对齐。
3. **上下文标签单行显示**　放不下的代理收进右侧的 `+N`，选中的代理始终可见。窄屏下为明细留出更多空间，减少底部文字截断。
4. **从旧版升级**　若 v0.1.2 无法检查更新，请先手动升级。升级后请在会话空闲时重新连接一次 `t3-monitor`，并重新加载前端。

### What's Changed

1. **Reliable update checks.** Fixed update checks on affected T3 Code Nightly builds. If the connection drops during installation, Monitor prompts you to verify the result instead of repeating the install.
2. **Compact live activity.** A dot indicates a running session. Approval requests keep their text. Subagent counts sit beside session titles, with models and elapsed times in aligned columns.
3. **Single-row context labels.** Extra agents fold into `+N` on the right. The selected agent stays visible. On narrow screens, more room for request details helps prevent clipped text.
4. **Upgrading from earlier versions.** If v0.1.2 cannot check for updates, upgrade manually. After upgrading, reconnect `t3-monitor` once while sessions are idle and reload the frontend.

[Full Changelog](https://github.com/infinitex233/T3-Monitor/compare/v0.1.2...v0.1.3)

## v0.1.2

### 更新内容

1. **一键更新**　在偏好设置里即可安装最新稳定版。监控面板会自动刷新，当前对话和未发送的草稿都会保留。
2. **免 Git 更新**　使用 `t3-monitor.zip` 安装后，无需 Git 也能在面板内更新。检测到本地文件有改动时，更新会停止。
3. **会话卡片更清晰**　模型和推理强度紧跟会话标题。子代理入口单独放在下一行，展开后仍能看到数量。
4. **保留可统计的用量**　个别请求或子代理缺少用量时，会话总览仍显示已知记录的缓存命中率和费用小计。悬停可查看缺失条数。
5. **从 v0.1.1 升级**　首次升级后，请重新加载前端，并在会话空闲时重新连接一次 `t3-monitor` 服务。

### What's Changed

1. **One-click updates.** Select **Update** in Settings to install the latest stable release. The panel refreshes while your chat and unsent draft stay in place.
2. **Updates without Git.** Install from `t3-monitor.zip` to update directly from the panel without Git. The updater stops if it detects local changes.
3. **Clearer session cards.** The model and reasoning effort sit beside the session title. The subagent count stays visible on its own line even when the list is expanded.
4. **Partial session summaries.** When a request or subagent lacks usage data, the summary still shows the known cache hit rate and cost subtotal. Hover to see how many records were excluded.
5. **Upgrading from v0.1.1.** After this first upgrade, reload the frontend and reconnect the `t3-monitor` service once when the session is idle.

[Full Changelog](https://github.com/infinitex233/T3-Monitor/compare/v0.1.1...v0.1.2)

## v0.1.1

### 更新内容

1. **补齐长会话总览**　加载较长会话时会继续读取后续页面，减少有请求明细却缺少总览数据的情况。
2. **修正重试与回滚统计**　主代理和重复使用的子代理能更准确地归属重试和回滚记录，避免重复计费。
3. **标明数据缺口**　历史不完整时，总览指标暂时显示为 `—`，仍可查看已有明细和已知费用小计。
4. **改进多模型费用估算**　如果无法区分各模型的用量，将不再按单一模型的价格估算整轮费用。

### What's Changed

1. **More complete session summaries.** Monitor now reads additional pages of long conversations so the summary can include requests previously visible only in the details.
2. **More accurate retry totals.** Monitor now attributes retries and rollbacks to the correct parent or reused subagent, avoiding duplicate charges.
3. **Clearer gaps in history.** Summary metrics show `—` while history is incomplete. Available request details and known cost subtotals remain visible.
4. **Better multi-model estimates.** When usage by model is missing, Monitor no longer prices the entire turn at a single model’s rate.

[View release](https://github.com/infinitex233/T3-Monitor/releases/tag/v0.1.1)
