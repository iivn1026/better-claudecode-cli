# better-claudecode-cli

[简体中文](README_CN.md) · [MIT](LICENSE)

A third-party terminal interface for Claude Code. The native CLI handles input, permissions, model selection and conversation. The surrounding panels display project files, Git state, session history and usage.

## Installation

Requires Node.js 20+, npm and a working `claude` executable on PATH. Clone the repository or extract the GitHub ZIP. Run the commands below from the directory containing `package.json`. The commands install under your user account and register a `claude` function in Zsh, Bash or PowerShell.

Preview the layout with sample metrics and files from the current directory.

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

Open a new terminal. For the management commands, include `~/.local/bin` or `%APPDATA%\npm` in PATH.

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

Interactive calls use the enhanced interface. `--raw`, print mode, pipes and management commands such as `auth` and `mcp` use the native executable directly.

## Interface

macOS and Linux use five panels with tmux 3.2+ (`brew install tmux` or `sudo apt install tmux`). F3 or Ctrl+] cycles focus, Ctrl+G opens directory actions, F4 opens settings and Esc returns to chat. Windows Terminal uses a separate sidebar. WSL can run the Linux layout with all dependencies installed inside WSL. A plain terminal falls back to Claude Code with a status line.

| Panel | Contents |
| --- | --- |
| 1 Conversation | Claude Code output and mouse-wheel scrollback |
| 2 Input | Prompts, slash commands and permission requests |
| 3 Metrics | Model, mode, effort, context, cache hits, TPS and Claude Code quotas |
| 4 Project | Files, Git, bookmarks, scripts and artifacts |
| 5 Session | Status, history, agents, steps and changes in the current turn |

While a shell runs in the background, the Status tab shows a task list. Focus the session panel, select with ↑/↓ and press Enter. Details appear above the prompt. Use ↑/↓ or the wheel to scroll, Esc to return and M for native management with an empty prompt. When task metadata is unavailable, Enter opens the native manager directly.

In the five-panel layout, press Alt+↑ in chat to jump to the latest prompt, then repeat for earlier turns. Alt+↓ moves forward and returns to live output after the last turn. The conversation header shows the total and, while browsing, the selected turn. For resumed turns outside terminal scrollback, the panel previews the prompt and reply from the local transcript.

Shift+Tab cycles permission modes. The metrics and session headers show the current effort level. With a sidebar panel focused, use ←/→ to switch tabs and ↑/↓ to browse entries.

The Steps tab shows user prompts and tool calls below the task list, newest first. `·` indicates completion, `○` a pending result and `×` a failure. Use ↑/↓ to browse up to 200 events. On first open, the timeline reads the last 8 MiB of the session transcript and numbers events from the first one loaded.

Session [hooks](https://code.claude.com/docs/en/hooks) report subagents, workflows, tasks and todos observed since launch. The runtime directory records task titles, agent types, IDs and states. Disabled hooks or explicit `--settings` can limit the panels. Start with `claude --effort ultracode` for automatic orchestration where [supported](https://code.claude.com/docs/en/workflows). Use `/workflows` for native phase details.

The Artifacts tab in the upper sidebar lists documents, web pages, media and data files created or edited during the session. Select with ↑/↓ and press Enter to open the file in its default application. The Changes tab in the lower sidebar lists files added, edited or deleted since the last prompt submission. Both are tab 5. In the five-panel layout, use Alt+5 with the relevant panel focused.

File tracking uses Claude editing events and metadata comparisons around Bash and PowerShell commands. Command tracking covers up to 12,000 entries under the working directory, skipping hidden entries and common dependency directories. Home and filesystem roots are checked at the top level only. Concurrent external edits may appear.

### Commands and layout

F6 opens the command palette in the five-panel view or a focused sidebar. Type a command name, use ↑/↓ to select and press Enter. Esc cancels the search and restores focus. Files, Git, Artifacts, Agents and Changes open their respective tabs. Theme cycles through the installed themes. Layout, maximization and turn navigation require the five-panel view. The native fallback has no palette.

F4 changes the layout immediately. For a preview, use F6 → Layout. Choose a row with ↑/↓ and adjust with ←/→. Sidebar width ranges from 18–55% and upper panel height from 30–70%, subject to minimum panel sizes. Reset sets the preview to 40% and 52%. Choose Save to apply it. F6 → Maximize expands the focused panel. Repeat or press Esc to restore the layout. Below 60 columns or 20 rows the live view shows the native terminal.

### History and turn review

- F6 → Search history or F2 on History searches the current project by title, path, session ID and readable message text. Tab toggles a favorite, including a missing transcript. Favorites appear first, followed by recent sessions with ID as the tie-breaker. Enter checks for another active window before resuming.
- Alt+↑/↓ selects a turn and opens Changes. The selection stays on that turn as new messages arrive. Focus panel 5 with F3, select a file and press Enter to inspect the recorded edit. Esc returns to the selection. Missing fields are marked as unrecorded.
- Edit details come from matching tool calls and results in the local transcript. Binary files, concurrent edits, missing content and size limits can leave only a path and action. The Git tab shows the current working tree separately. Bash and PowerShell observations can include concurrent changes.
- Agents uses parent IDs reported by hooks and workflow journals. On a parent, ← collapses, → expands and Enter toggles. Unknown parents are marked separately. With hooks disabled, events and timings may be unavailable.

### Local data and export

F6 → Project usage and cost aggregates readable main-session transcripts in the current working directory. It counts repeated message and request IDs once. Native cumulative counters contribute only positive increases. Overlapping histories use per-message counts when shared totals cannot be separated. Input, cache reads, cache writes, output and reported USD cost each show the number of sessions with data over the number read. Missing prices appear as Unknown. A recorded zero appears as 0. No price lookup is performed.

F6 → Export Markdown previews a generated path under `exports/`. Enter switches between the session and the selected turn (latest in live view). Messages and diffs start unchecked. Select Write file to save. Existing paths are protected. The exporter selects message text, usage and edit fields, omits raw hook payloads and masks common credential patterns. Review free text before sharing.

The configuration directory contains `favorites/`, `usage/` and `changes/`. Shell change indexes are limited to 1 MiB per session. Review reconstructs diffs in memory up to 64 KiB per file per turn and 1 MiB per session, with a 16 MiB session message limit. Explicit diff exports use `.diff.md`. To remove one, use F6 → Remove session diff exports, select the file and press Enter twice.

## Usage and quotas

A session-specific [status line](https://code.claude.com/docs/en/statusline) receives usage data. Explicit `--settings` takes precedence and can disable metrics. Missing figures appear as `--`.

- Ctx shows the reported context percentage or an estimate from input and window size.
- With CC Switch proxy records, In counts fresh input and Out counts output for the current turn. Hit divides cache reads by all input including cache reads and writes. Ctx remains the current context occupancy.
- TPS follows [CC Switch 4.0.60](https://github.com/farion1231/cc-switch/blob/v4.0.60/src/components/usage/format.ts). Eligible output tokens are divided by total generation seconds excluding first-token latency. No eligible samples yields `--`.

Each prompt sets a new boundary for successful requests in the same session. Reading `~/.cc-switch/cc-switch.db` requires Node SQLite or the system `sqlite3` CLI. Without matching records the panel uses native Claude counters, the latest request cache rate and API-time throughput.

Panel 3 uses `rate_limits` from the Claude Code status line to show remaining percentages and reset countdowns for the five-hour and weekly windows. Toggle this row under F4 → Claude quotas. A custom `ANTHROPIC_BASE_URL`, cloud backend or DeepSeek model hides those windows. DeepSeek cache fields are used when forwarded by the client.

A green dot on the Agents tab indicates an active workflow or agent. In the five-panel layout, the native workflow progress bar appears under the metrics for as long as the CLI displays it. Steps shows the phase, label and state of each agent execution from the session workflow journal.

## Uninstall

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

Reopen the terminal. To remove local preferences and runtime files, delete `~/.config/better-claudecode-cli` or `%APPDATA%\better-claudecode-cli` after closing sessions. `BCC_CONFIG_DIR` overrides this location.
