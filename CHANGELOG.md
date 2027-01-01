# Changelog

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
