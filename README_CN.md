# better-claudecode-cli

[English](README.md) · [MIT](LICENSE)

Claude Code 第三方终端界面。输入、权限确认、模型选择和对话由原生 CLI 处理。侧栏显示项目文件、Git 状态和会话历史，状态区显示模型用量。

## 安装

需要 Node.js 20+、npm 和可从 PATH 启动的原生 `claude`。下载并解压 GitHub 仓库的 ZIP，或克隆仓库。进入包含 `package.json` 的目录，执行对应平台的命令。程序安装到当前用户目录，并在 Zsh、Bash 或 PowerShell 启动文件中注册 `claude` 函数。

可先在源码目录预览布局。预览使用示例用量和当前目录的文件列表。

```sh
node bin/better-claudecode-cli.mjs --demo --snapshot
```

### macOS / Linux

```sh
npm pack
npm install -g --prefix "$HOME/.local" ./better-claudecode-cli-0.2.0.tgz
"$HOME/.local/bin/better-claudecode-cli" install
```

### Windows PowerShell

```powershell
npm.cmd pack
npm.cmd install -g --prefix "$env:APPDATA\npm" .\better-claudecode-cli-0.2.0.tgz
$env:BCC_SHELL_RC = $PROFILE
& "$env:APPDATA\npm\better-claudecode-cli.cmd" install
```

重新打开终端。使用管理命令时，确保 PATH 包含 `~/.local/bin` 或 `%APPDATA%\npm`。

```sh
claude
claude -c
claude -r
claude --model sonnet
claude --raw
better-claudecode-cli doctor
better-claudecode-cli language en
better-claudecode-cli language zh
```

交互调用默认启动增强界面。`--raw`、打印模式、管道和 `auth`、`mcp` 等管理命令直接调用原生程序。

## 界面

macOS 和 Linux 安装 tmux 3.2+ 后使用五区布局（`brew install tmux` 或 `sudo apt install tmux`）。F3 或 Ctrl+] 切换焦点，Ctrl+G 打开目录菜单，F4 打开设置，Esc 返回对话。Windows Terminal 使用独立侧栏。WSL 内安装全部 Linux 依赖后可使用五区布局。普通终端回退到原生 Claude Code 和状态行。

| 区域 | 内容 |
| --- | --- |
| 1 对话 | Claude Code 输出，鼠标滚轮查看历史 |
| 2 输入 | 提示词、斜杠命令和权限确认 |
| 3 状态栏 | 模型、模式、思考强度、上下文、缓存、TPS 和 Claude Code 额度 |
| 4 项目 | 目录、Git、书签、脚本、产出物 |
| 5 会话 | 状态、历史、代理、步骤、本轮改动 |

有后台 Shell 时，5 区「状态」页下方显示任务。用 ↑/↓ 选择，Enter 在 1 区查看详情，↑/↓ 或滚轮浏览，Esc 返回列表。输入框为空时可按 M 进入原生管理。缺少任务详情时，Enter 直接打开原生管理。

五区布局中，焦点在对话时按 Alt+↑ 定位最近一次提问，继续按可逐轮向前。Alt+↓ 前往下一轮，越过末轮回到实时输出。1 区左上角显示总轮数，浏览时显示当前轮次和总数。恢复旧会话时，超出终端历史的轮次使用本地会话日志中的提问和回复摘要。

Shift+Tab 切换权限模式。3 区和 5 区标题栏显示当前思考强度。侧栏获得焦点后，←/→ 切页，↑/↓ 浏览条目。

5 区「步骤」页在任务下方显示执行时间轴，按时间倒序列出当前会话的用户输入和工具调用。`·` 表示完成，`○` 表示尚未收到结果，`×` 表示失败。用 ↑/↓ 浏览最近 200 条记录。首次打开时读取会话日志末尾最多 8 MiB，编号从读取到的第一条事件开始。

代理页通过会话级 [Hooks](https://code.claude.com/docs/en/hooks) 显示本次启动后收到的子代理和工作流事件。步骤页汇总任务和待办状态。运行目录记录任务标题、代理类型、标识和状态。显式传入 `--settings` 或禁用 Hooks 时，面板可能缺少数据。使用 `claude --effort ultracode` 启动自动编排，`/workflows` 查看原生分阶段进度，具体可用性取决于 [Claude Code 和模型支持](https://code.claude.com/docs/en/workflows)。

4 区的「产出物」列出当前会话创建或更新的文档、网页、图像、音视频和数据文件。↑/↓ 选择，Enter 用系统默认应用打开。5 区的「改动」列出本轮新增、修改和删除的文件，提交下一条提示词后清空。两个标签均位于各自区域的第 5 页，五区模式下可用 Alt+5 直达。

文件记录来自 Claude 的写入和编辑事件，以及 Bash、PowerShell 命令前后的文件元数据差异。命令检测限于工作目录内最多 12,000 个条目，跳过隐藏项和部分依赖目录。主目录和磁盘根目录仅检查顶层。并发外部编辑可能被计入。

### 命令面板与布局

五区模式或独立侧栏获得焦点时，按 F6 打开命令面板。输入关键词筛选，↑/↓ 选择，Enter 执行，Esc 取消并恢复焦点。文件、Git、产出物、代理和改动命令可直达对应页。切换主题会应用下一套配色。布局、最大化和轮次跳转仅在五区模式提供。回退到原生终端时无命令面板。

F4 可直接调整布局。需要预览时，进入 F6 → 布局，↑/↓ 选择项目，←/→ 调整数值。右栏宽度范围为 18%–55%，上栏高度范围为 30%–70%，实际尺寸受面板最小宽高限制。重置将预览恢复到 40% 和 52%，选择「保存」后生效。F6 → 最大化或还原当前面板可放大焦点区域，再次执行或按 Esc 还原。窗口小于 60 列或 20 行时，交互界面显示原生终端。

### 会话搜索和轮次回顾

- F6 → 搜索历史会话，或在「历史」页按 F2。可按标题、项目路径、会话 ID 和本地可读的对话正文搜索当前项目。Tab 切换收藏，原日志删除后仍可取消收藏。收藏置顶，组内按时间倒序，同时间按 ID 排序。Enter 恢复前检查其他窗口占用情况。
- Alt+↑/↓ 选中轮次后，5 区自动显示该轮改动。收到新消息时保留当前选择。用 F3 切到 5 区，↑/↓ 选择文件，Enter 查看当时的编辑内容，Esc 返回原位置。缺失字段显示「未记录」。
- 历史差异来自会话日志中配对的工具调用和执行结果。二进制、并发修改、正文缺失或超限时可能只有路径和动作。Git 页单独显示当前工作树。Bash 和 PowerShell 的文件变化可能包含同期外部编辑。
- 「代理」按 Hooks 和工作流日志中的父级 ID 建树。选中父节点后，← 折叠，→ 展开，Enter 切换。父级缺失时单独标记。未启用 Hooks 时，部分事件及耗时可能缺失。

### 本地数据和导出

F6 → 项目用量与费用汇总当前工作目录下可读取的主会话。按请求和消息 ID 去重，累计计数只计正向增量。会话存在重复历史且累计值无法拆分时，按消息记录统计。输入、缓存读写、输出、美元费用分别显示有记录会话数和已读会话数。缺价显示「未知」，真实零值显示 0。费用取自本地记录。

F6 → 导出 Markdown 预览 `exports/` 下的目标路径。Enter 切换整个会话或所选轮次，实时模式取最后一轮。对话正文和差异正文默认关闭，选择「写入文件」保存。已有同名文件会保留。导出按字段提取消息、用量和编辑信息，排除原始 Hook 载荷并遮盖常见凭据格式。分享前请核对自由文本。

配置目录中的 `favorites/`、`usage/`、`changes/` 分别保存收藏、累计用量和命令改动索引。命令改动索引每会话上限 1 MiB。回顾时在内存中重建差异，每轮每文件上限 64 KiB，每会话差异合计上限 1 MiB，会话消息正文上限 16 MiB。显式导出差异时使用 `.diff.md` 后缀。进入 F6 → 清理本会话差异导出，选中文件后按两次 Enter 删除。

## 用量和额度

通过会话级 [Claude Code 状态行](https://code.claude.com/docs/en/statusline) 接收用量。显式传入的 `--settings` 优先，可能导致指标缺失。没有数据的字段显示 `--`。

- Ctx 为上下文占用率，优先采用客户端上报值，缺失时按输入量和窗口大小估算。
- 有 CC Switch 代理记录时，In 为本轮非缓存输入，Out 为本轮输出。Hit 为缓存读取量占输入总量（含缓存读写）的比例。Ctx 保持当前上下文占用率。
- TPS 按 [CC Switch 4.0.60](https://github.com/farion1231/cc-switch/blob/v4.0.60/src/components/usage/format.ts) 的测速条件，使用合格请求的总输出量除以总生成秒数，扣除首字等待。没有合格样本时显示 `--`。

每次提交提示词时记录本轮起点，只读本机 `~/.cc-switch/cc-switch.db` 中同一会话的成功代理请求。需要 Node 内置 SQLite 或系统 `sqlite3`。无匹配记录时采用 Claude 状态行的原生计数、最近一次请求命中率和按 API 耗时计算的速率。

3 区读取 Claude Code 状态行的 `rate_limits`，显示 5 小时和每周窗口的剩余百分比及重置倒计时。F4 设置中的「Claude 额度」控制该行。检测到自定义 `ANTHROPIC_BASE_URL`、云端后端或 DeepSeek 模型时隐藏官方额度与倒计时。客户端转发 DeepSeek 缓存字段时可据此计算命中率。

工作流运行时，代理标签上的绿色圆点亮起。五区布局将原生进度条移至 3 区，原生提示消失时收起。步骤页按当前工作流日志中的代理执行记录显示阶段、名称和状态。

## 卸载

### macOS / Linux

```sh
"$HOME/.local/bin/better-claudecode-cli" uninstall
npm uninstall -g --prefix "$HOME/.local" better-claudecode-cli
```

### Windows PowerShell

```powershell
$env:BCC_SHELL_RC = $PROFILE
& "$env:APPDATA\npm\better-claudecode-cli.cmd" uninstall
npm.cmd uninstall -g --prefix "$env:APPDATA\npm" better-claudecode-cli
```

重新打开终端。需要清除本地偏好和运行记录时，关闭会话后删除 `~/.config/better-claudecode-cli` 或 `%APPDATA%\better-claudecode-cli`。设置过 `BCC_CONFIG_DIR` 时以该目录为准。
