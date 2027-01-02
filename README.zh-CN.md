<div align="center">

<img src="src/icons/t3-monitor-icon.png" alt="T3 Monitor 星光紫图标" width="128" height="128" />

# T3 Monitor

**在 T3 Code 输入框里查看生成速度、上下文占用和 Token 费用**

<a href="https://github.com/infinitex233/T3-Monitor/releases/latest"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/v/release/infinitex233/T3-Monitor?style=flat-square&amp;labelColor=53516B&amp;color=7054CC" />
  <img src="https://img.shields.io/github/v/release/infinitex233/T3-Monitor?style=flat-square&amp;labelColor=403E55&amp;color=7054CC" alt="最新稳定版" />
</picture></a>
<a href="https://github.com/infinitex233/T3-Monitor/releases"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/downloads/infinitex233/T3-Monitor/total?style=flat-square&amp;labelColor=53516B&amp;color=166DB1" />
  <img src="https://img.shields.io/github/downloads/infinitex233/T3-Monitor/total?style=flat-square&amp;labelColor=403E55&amp;color=166DB1" alt="发行包总下载量" />
</picture></a>
<a href="https://github.com/infinitex233/T3-Monitor/stargazers"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/stars/infinitex233/T3-Monitor?style=flat-square&amp;labelColor=53516B&amp;color=AB5B12" />
  <img src="https://img.shields.io/github/stars/infinitex233/T3-Monitor?style=flat-square&amp;labelColor=403E55&amp;color=AB5B12" alt="GitHub 星标数" />
</picture></a>
<a href="LICENSE"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/license-GPL--3.0--only-6553B8?style=flat-square&amp;labelColor=53516B" />
  <img src="https://img.shields.io/badge/license-GPL--3.0--only-6553B8?style=flat-square&amp;labelColor=403E55" alt="许可证 GPL-3.0-only" />
</picture></a>
<a href="#安装与启用"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/OS-Windows-2366AC?style=flat-square&amp;labelColor=53516B" />
  <img src="https://img.shields.io/badge/OS-Windows-2366AC?style=flat-square&amp;labelColor=403E55" alt="Windows 安装说明" />
</picture></a>
<a href="#安装与启用"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/npm%20deps-0-087769?style=flat-square&amp;labelColor=53516B" />
  <img src="https://img.shields.io/badge/npm%20deps-0-087769?style=flat-square&amp;labelColor=403E55" alt="零 npm 运行时依赖" />
</picture></a>

简体中文 · [English](README.md)

[功能](#功能) · [安装](#安装与启用) · [指标](#指标说明) · [问题排查](#更新与排查) · [更新日志](CHANGELOG.md) · [开发](#本地开发)

</div>

---

## 功能

在 T3 Code 的附件按钮和模型选择器之间，**用量胶囊**会显示生成速度、首字延迟（TTFT）、缓存命中率和上下文占用。窗口变窄时，次要指标会自动收起。悬停查看最近一次请求，点击打开面板。

| 视图 | 能看到什么 |
| --- | --- |
| **实时监控** | 查看会话汇总，按时间逐条检查请求。点击代理标签可筛选主代理和直属子代理的请求，分别查看各自的上下文窗口。 |
| **用量统计** | 选择今天、最近 24 小时、7 天、14 天、30 天、全部或自定义区间。查看用量趋势、Token 构成和模型排名，悬停模型名可查看各条路由的费用小计。 |
| **偏好设置** | 切换简体中文或英语、液态玻璃或经典界面，调整主题色、字号和模型名称显示方式，一键更新插件。 |

请求明细和用量统计都可以导出为 Excel 工作簿（`.xlsx`），也可以复制为 Markdown 报告。

## 安装与启用

以下步骤适用于 Windows 桌面端。请先安装 T3 Code 和 Node.js。Node.js 需内置 SQLite 和 Zstandard。无需运行 `npm install`，也无需单独安装 AGY Monitor。

### 1. 构建自定义前端

**发行包安装**　从 v0.1.2 起，可下载 [t3-monitor.zip](https://github.com/infinitex233/T3-Monitor/releases/latest/download/t3-monitor.zip)，解压后在 `t3-monitor` 目录打开 PowerShell。这个附件包含一键更新所需的文件清单。GitHub 自动生成的 Source code 压缩包缺少这份清单。

**Git 安装**　在 PowerShell 中克隆仓库并进入项目目录。

```powershell
git clone https://github.com/infinitex233/T3-Monitor.git
Set-Location T3-Monitor
```

两种方式都需要在项目目录中运行以下命令。最后三行依次输出 Node、采集脚本和前端目录的路径，供后续配置使用。

```powershell
npm run build
(Get-Command node.exe).Source
(Resolve-Path .\scripts\watch.mjs).Path
(Resolve-Path .\dist).Path
```

构建输出应包含 `composer monitor`。如果 T3 Code 安装在自定义位置，请用 `npm run build -- "<resources 目录>"` 指向含 `server.asar` 的目录。构建只读取已安装的前端资源，不会改写 T3 Code 安装目录。

### 2. 启动本地采集器

打开 **T3 Code → Settings → MCP**，在当前环境中添加命令型服务器。

| 配置项 | 填写内容 |
| --- | --- |
| 名称 | `t3-monitor` |
| 命令 | 上一步输出的 `node.exe` 绝对路径 |
| 参数 | `scripts\watch.mjs` 的绝对路径，作为唯一参数 |
| Start with every session | 开启 |

T3 会在会话启动时通过标准输入输出管理采集器。它不向模型提供工具。多个会话共用一个采集器，当前实例退出后由等待中的实例接管，无需配置系统自启。

### 3. 加载并验证

在 **View → Use Custom Frontend…** 中选择第一步输出的 `dist` 目录。打开一个会话，确认输入框内出现胶囊。完成一次请求后，点击胶囊检查实时明细。可从同一菜单恢复内置前端。

<details>
<summary>可选 · 为 Codex 启用请求级计时</summary>

等对应的 Codex 实例空闲后再修改启动参数。请在仓库根目录运行以下命令。

```sh
node scripts/telemetry.mjs enable
node scripts/telemetry.mjs status
```

`enable` 为 T3 管理的 Codex 实例添加本机 OTLP 导出参数，并关闭提示词记录。新启动的 Codex App Server 会读取这些参数。`status` 只检查配置，实际计时还需要新的请求样本。

运行 `node scripts/telemetry.mjs disable` 可撤销这些参数。三个命令都可以在操作名后追加实例 ID，默认是 `codex`。脚本在存在未结束的运行时拒绝更改。它不会改动全局 Codex 配置、模型路由或代理设置。

</details>

<details>
<summary>自定义数据目录</summary>

如果使用独立配置，在 MCP 服务器中按需设置环境变量。手动运行计时脚本时也要使用对应的环境。

| 环境变量 | 用途 |
| --- | --- |
| `T3_USERDATA_DIR` | T3 用户数据，默认 `~/.t3/userdata` |
| `CODEX_HOME` | Codex 历史记录所在目录，默认 `~/.codex` |
| `CLAUDE_CONFIG_DIR` | Claude 配置目录，默认 `~/.claude`，从其中的 `projects` 读取历史 |
| `T3_MONITOR_DATA_DIR` | 采集器的私有数据，默认位于 T3 用户数据下的 `t3-monitor` 目录 |
| `LOCALAPPDATA` | Windows 子进程未继承该变量时需补充，供采集器检测默认安装位置的 T3 更新 |

</details>

## 指标说明

| 会话汇总 | 统计方式 |
| --- | --- |
| 速度 | 取有效请求生成速度的中位数。过短或无法可靠测量的片段不参与计算。 |
| 首字延迟 | 从请求开始到首个正文或工具参数增量的时间，取有效样本的平均值。更早出现的推理内容可以用于计算生成速度。 |
| 缓存命中率 | 用缓存读取量除以总输入量。若部分记录缺少输入量或缓存数据，只统计两项都已知的记录，标为“缓存（部分）”。 |
| 费用 | 优先采用已上报的费用。若只有部分记录可计价，显示“费用小计”。悬停可查看未计价的记录数。 |

长会话会按轮次 ID 从本机历史补齐较早的请求。历史正在加载或仍有缺口时，会话总览的四项指标都显示为 **—**，已加载的请求明细仍可查看。悬停在横线上可查看原因，费用一栏还会显示已计价部分的小计。

<details>
<summary>为什么历史会话有上下文总量，却没有完整构成？</summary>

T3 可以直接提供上下文占用和窗口上限。要拆分构成，还需找到与该轮请求匹配的本机记录。插件会根据指令、工具、消息、工具结果和压缩后的历史估算文本用量，再对齐已上报的输入量。图片的 Base64 数据不参与文本估算，最新回复只计一次。

本机记录尚未同步时，Codex 可以暂时保留上一次的输入分类，并把新增部分标为待同步。导入的 Codex 会话可以在原生会话 ID 匹配时恢复最近一次请求及其窗口上限。Antigravity 的分类估算若小于已核实的总量，差额保留为未分类。缺少可靠依据时，插件只显示可以核实的数字。

**上下文占用与累计用量分开统计。** 同一输入可能在后续请求中再次使用。上下文中的内容不会额外加到计费 Token 里。

</details>

<details>
<summary>如何核对历史请求和子代理用量？</summary>

采集器只读访问本地历史。只有原生明细与 T3 已完成轮次上报的各项计费数据都一致时，才用明细替换该轮汇总。两者不会叠加。

- **Codex** 读取普通或 Zstandard 压缩的历史文件，按响应 ID 去重。导入记录需与供应商用量账本核对，或逐条匹配时间和 Token 数。
- **Claude** 从本机项目记录中按助手消息 ID 去重。日志轮换后，只有会话记录与请求标识都匹配，才能复用 T3 的本机数值缓存。
- **Antigravity** 通过随项目提供的 AGY Monitor SQLite 和 Protobuf 读取器提取请求。其他供应商使用可用的 T3 汇总。

直属子代理各自保留上下文，复用同一子会话时只统计一次。子代理结束后，已确认的轮次会保留到本地快照同步完成。回滚仅移除关联轮次。记录不足时显示可核实的轮次数或短横线，不从聊天消息条数推算请求数。

采集器通过会话、输入量、缓存量、输出量和完成时间匹配流式计时样本，无法唯一匹配时会跳过。后到的样本会使旧缓存失效，重启后也会重新核对。只有轮次、请求位置、模型、Token 数和完成时间都一致，才会沿用已有的计时数据。

</details>

<details>
<summary>为什么实时监控和用量统计里的模型名称、费用会有差异？</summary>

实时监控保留已记录的推理强度，例如 `6.3-astra high`。用量统计先按路由计价，再跨供应商和推理强度合并相同模型，例如 `gpt-6.3-astra`。

整组缺价时，插件使用本地价格表估算。单次请求可按长上下文费率计算，汇总记录缺少单次输入长度时使用标准费率。只有部分请求有价格时，保留已知小计并标明其余费用未知。

自定义区间的中间部分按完整自然日汇总，首尾不足一天的部分按选定的起止时刻查询。每次按小时查询最多覆盖 24 小时。如果所选区间有数据需要授权，插件会清空缓存结果并禁用导出。

</details>

## 更新与排查

- **更新插件**。在 **偏好设置 → 数据与维护** 点击 **一键更新**。有稳定版时会自动安装，在本机重建前端，切换监控面板和采集 Worker，保留聊天页和输入草稿。Git 安装要求官方 main 分支干净且能快进到发布标签。ZIP 安装会校验 GitHub 附件的 SHA-256 和受管文件清单，遇到本地修改即停止。
- **从 v0.1.2 或更早版本升级**。部分 Nightly 会移除请求来源。若旧版无法检查更新，请按安装步骤手动升级。无论采用哪种方式，升级后请在会话空闲时重新连接一次 `t3-monitor` 并重新加载前端。后续常规更新无需重载聊天页。
- **未能确认安装结果**。连接中断时，面板不会自动重复安装。稍后再次点击 **一键更新**，插件会先检查已安装的版本。
- **T3 升级后胶囊消失**。采集器会检测默认安装位置的前端变化并重新构建。若输出 `native fallback`（退出码 2），表示无法唯一识别挂载位置，当前使用原生界面。请确认安装路径及构建输出。
- **插件更新后构建失败**。更新器会保留上次可用的前端，并尝试回退本次安装。若安装期间文件有改动，请先检查并保存本地修改，再重试。
- **胶囊可见但没有数据**。确认已启动会话，且当前环境的 `t3-monitor` 正在运行。仅打开桌面应用时，采集器可能尚未启动。仅在采集器停止时，可运行 `node scripts/watch.mjs --once` 手动刷新一次。

## 数据与隐私

接收器默认只监听本机 `127.0.0.1:43187`。OTLP 使用每次安装独有的路径，拒绝带浏览器来源的遥测请求，并丢弃事件正文和无关属性。计时记录只保留会话标识的哈希值、时间戳和计数等信息。

> **请勿公开部署 `dist/`。** `dist/monitor/local` 的快照包含会话、轮次、运行和任务标识，以及模型名称、推理强度和数值指标。不要分享私有接收路径、数据库、`dist/` 或 `.work/`。

## 本地开发

```sh
npm test
npm run build
python test/browser.py
```

浏览器测试需要 Python Playwright 和 Chromium，使用隔离环境和合成数据。构建会替换本仓库的 `dist/`。详细步骤见[贡献指南](CONTRIBUTING.md#简体中文)。

只有维护共享代码时才需要同级 AGY-Monitor 仓库。运行 `npm run sync:agy` 会覆盖指定的读取器、共享模块和价格表，请检查生成的差异。

## 致谢与许可

T3 Monitor 复用了 [AGY Monitor](https://github.com/infinitex233/AGY-Monitor) 的遥测计算、定价逻辑和界面组件。星光紫图标沿用 AGY Monitor 的波形，配色取自 T3 Code Nightly。AGY Monitor 源自 [yuhuan-dev/antigravity-usage-monitor](https://github.com/yuhuan-dev/antigravity-usage-monitor)，感谢原作者和贡献者提供的采集器、SQLite 与 Protobuf 读取器和浮层架构。

本项目采用 [GPL-3.0-only](LICENSE) 许可。本地构建会从已安装的 T3 Code 复制前端资源，并将 [T3 Code 的 MIT 许可声明](third-party/T3-Code-MIT.txt) 随附在 `dist/LICENSE-T3`。
