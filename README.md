<p align="center">
  <img src=".claude-plugin/icon.png" alt="AgentMon Live" width="128" height="128">
</p>

<h1 align="center">AgentMon Live</h1>

<p align="center"><b>Every agent session you run, live on one page.</b></p>

<p align="center">See what Claude Code, Codex and Kiro Crew are doing right now, which session waits for you, and where the work goes. Turn on sound and hear it.</p>

<p align="center">
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fcodenotary%2Fagentmon-live%2Fmain%2F.claude-plugin%2Fplugin.json&query=%24.version&label=version" alt="Version">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/codenotary/agentmon-live" alt="License"></a>
  <a href="https://github.com/codenotary/agentmon-live/stargazers"><img src="https://img.shields.io/github/stars/codenotary/agentmon-live?style=social" alt="GitHub stars"></a>
</p>

<p align="center"><a href="https://codenotary.github.io/agentmon-live/review/">Explore the live demo without installing anything</a> · <a href="https://github.com/codenotary/agentmon-live">Star AgentMon Live on GitHub</a></p>

[![All sessions: a map of six sessions with points running to the tools they use, calls a minute, who needs you, where the work goes and each session's cost](docs/web/fleet.gif)](#all-sessions)

- **All sessions** is the first thing the web view shows: every running session on a live map, the ones waiting for you in amber, failing calls in coral, each session's cost running like a meter, and sound if you want it.
- **Done gate** sends Claude Code back when checks fail, results predate the last edit, no tests ran, a test was deleted while its code stayed, a skip or a leftover `.only` switched tests off, a test was left with no assertion, or a test setting was loosened.
- **Replay** plays back a turn as a short scene: the files Claude opened, the commands it ran, the subagents it started and the test result.
- **Review** turns your Git history into a project story, a month or the whole year as **2026 Wrapped**. Choose **Share image** to save a summary without costs.

<p align="center"><a href="#install">Install</a> · <a href="#kiro-crew">Kiro Crew</a> · <a href="#codex">Codex</a> · <a href="#why-you-want-it">Why you want it</a> · <a href="#the-pane">The pane</a> · <a href="#the-web-view">The web view</a> · <a href="#cost-and-privacy">Cost and privacy</a> · <a href="#make-it-yours">Make it yours</a> · <a href="#how-it-compares">How it compares</a> · <a href="#more">More</a></p>

[![AgentMon Live demo: the done gate catches a failing test before Claude stops](docs/demo.png)](https://asciinema.org/a/1270436)

[![The web view during a session: dials and rulers fill up while the main session starts subagents and the agent flow grows](docs/web/live.gif)](#the-web-view)

## Install

In a Claude Code session (2.1.308 or later):

```
/plugin install agentmon-live --marketplace codenotary/agentmon-live
```

Answer `y` to add the marketplace and pick a scope. There is nothing to set up. The pane opens by itself when the terminal is wide enough (not on the mobile app), or with `/agentmon`.

<details>
<summary>From a shell, the desktop app, or let Claude do it</summary>

```sh
claude plugin install agentmon-live --marketplace codenotary/agentmon-live
```

Desktop app: click + next to the prompt box, then Plugins, Add marketplace with `codenotary/agentmon-live`, then Add plugin.

Or paste this into a Claude Code session:

```
Install the Claude Code plugin agentmon-live from the marketplace codenotary/agentmon-live
(claude plugin install agentmon-live --marketplace codenotary/agentmon-live). Tell me to restart
Claude Code when done.
```

</details>

### Kiro Crew

The web view lists every open [Kiro Crew](https://kiro.dev) chat beside your Claude Code sessions, whatever harness the chat runs on (kiro-cli, Claude Code, Codex and the others). It reads the log Kiro Crew writes, so this needs nothing installed in Kiro Crew: open the web view and the chats are there.

<details>
<summary>A tab beside the chat: install AgentMon as a Kiro Crew app</summary>

To have AgentMon start with Kiro Crew and show in a tab beside the chat, install this repo as a Kiro Crew app. It needs `node`.

```sh
git clone https://github.com/codenotary/agentmon-live
kirocrew app install <path>/agentmon-live
```

Then turn it on in Kiro Crew:

1. Open **Library** in the left bar. AgentMon Live is listed under **Disabled**: click **Enable**. Kiro Crew asks you to trust the app before its code runs. That code is [`kiro/hooks.py`](https://github.com/codenotary/agentmon-live/blob/main/kiro/hooks.py), about 100 lines of standard-library Python that run with Kiro Crew's own rights and start the web view's server. Read it before you say yes.

   <img src="docs/kiro/library.png" alt="Kiro Crew Library with AgentMon Live under Disabled" width="420">

2. Open a chat, click **+** above the side panel and pick **AgentMon Live**.

   <img src="docs/kiro/add-tab.png" alt="The + menu of Kiro Crew's side panel with AgentMon Live" width="720">

3. The tab opens on the chat beside it and follows when you switch chats; you can still pick another session in its top bar. It shows the chat live: where each turn went, tool calls, files, the session log. The tab works on Linux and macOS.

   <img src="docs/kiro/tab.png" alt="AgentMon Live in a Kiro Crew tab beside the chat" width="720">

- **What you see:** turns with their time split, tool calls with duration and result, waiting approvals and time blocked on you, subagents and the files they wrote, events and insights, the task list, the context gauge, prompts and answers. kiro-cli reports credits, so the cost tile reads **Credits** and tokens stay empty.
- **Verification:** the last test, lint, typecheck and build command of the chat, each ok, failed or unknown. Kiro Crew's log holds no output, so there are no test counts.
- **Scheduled jobs:** each Kiro Crew cron job shows as a session named `cron: <job name>`, one turn per run with its prompt, answer and time, while a run goes on or for 30 minutes after the last one. A run writes no crew log, so its tool calls do not show.
- **What stays empty:** the done gate, Focus and learning. Those come from the plugin inside a Claude Code session.
- **To remove it:** `kirocrew app uninstall agentmon-live`.

The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#web-view) has the rest, including a registry install from Kiro Crew's settings.

</details>

<details>
<summary>Kiro Crew on another machine: Tailscale, a phone, SSH</summary>

The tab loads through Kiro Crew's own address, so it works wherever the Kiro Crew dashboard opens: over Tailscale, on a phone, or over SSH with only the dashboard's port forwarded (`ssh -L 5476:127.0.0.1:5476 <user>@<host>`). It shows the sessions to whoever Kiro Crew lets into its dashboard, invited members of a shared crew included.

The web view on its own, `http://127.0.0.1:47311/`, lets in only a browser of the account that runs it. From another machine, forward that port too and log in as the account that runs Kiro Crew; from any other login the page says it may not read the sessions. If Kiro Crew runs as a service of its own account, set `AGENTMON_WEB_UIDS=<id -u of your login>` in its environment; in a container, `AGENTMON_WEB_OPEN=1` turns the check off, and any local process can then read the sessions. Restart Kiro Crew and stop a running server (`pkill -f 'web.mjs serve'`) for either to take effect.

</details>

### Codex

The web view lists every [Codex](https://developers.openai.com/codex) chat on the machine beside your Claude Code sessions: the CLI, `codex exec` and the IDE extension, with the subagents each chat starts in its flow and Subagents section. It reads the session files Codex writes, so this needs nothing installed in Codex: open the web view and the chats are there. Each chat's context gauge shows Codex's own count against its own window, with each compaction in the log; it is never summed with a Claude Code session's.

<details>
<summary>Start the web view with Codex: install AgentMon as a Codex plugin</summary>

With no Claude Code session open, nothing starts the web view's server. As a Codex plugin, AgentMon starts it with each Codex session. It needs `node`, on macOS or Linux.

```sh
codex plugin marketplace add codenotary/agentmon-live
codex plugin add agentmon-live@agentmon-live
```

Codex runs a plugin's hook only after you trust it: open `/hooks` in Codex and trust AgentMon Live's `SessionStart` and `Stop` hooks, both in [`codex/hooks.json`](https://github.com/codenotary/agentmon-live/blob/main/codex/hooks.json). The first starts the web view's server, the second is the done gate. Then open `http://127.0.0.1:47311/`.

- **Done gate:** when Codex is about to stop and a test, lint, typecheck or build failed after this turn's first code edit, or ran before its last one, the `Stop` hook sends Codex back once with what is open.
- **Status line:** needs Codex 0.171 or later with `[features] tui_extensions_statusline = true` in `~/.codex/config.toml`; then pick AgentMon Live in `/statusline`. The line under the prompt shows open gate items, the latest checks, context and the 5-hour limit.
- **Pane:** a Codex build with the `tui_extensions_sidebar` feature shows the pane as an AgentMon tab in Codex's sidebar: open items, the running call, subagents, changes and checks, insights with a pie of where the time went, recent calls, context and limits, a session log, and `w` to open the web view. Stock Codex has no sidebar for plugins; use the web view.
- **Skill and feedback:** the `agentmon` skill gives the web view's link; the `feedback` tool makes a GitHub issue link you submit yourself.

- **What you see:** turns with their time split, tool calls with duration and result, files read and edited, prompts and answers, tokens, the context gauge and your 5-hour and weekly limits.
- **Verification:** the last test, lint, typecheck and build command of the chat, each ok, failed or unknown.
- **What stays empty:** approvals, subagent cards, cost in dollars and learning. The pane is part of Claude Code.
- **To remove it:** `codex plugin remove agentmon-live@agentmon-live`.

The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#web-view) has the rest.

</details>

### VS Code

The pane needs the Claude Code terminal. In VS Code, the web view shows in an editor tab instead. The extension is in `vscode/` and is not on the Marketplace yet, so build it once:

```sh
cd vscode && npx @vscode/vsce package
code --install-extension agentmon-live-*.vsix
```

Then run **AgentMon Live: Open** from the command palette. It starts the server if none runs, and needs `node` on your `PATH`. It works over Remote SSH and WSL too, where the extension and the server run on the remote side.

### Standalone

<details>
<summary>No Claude Code terminal: headless runs and the web view alone</summary>

The pane needs the Claude Code terminal. The web view does not: any Claude Code run that loads the plugin shows there, such as `claude -p`.

1. Install the plugin once: `claude plugin install agentmon-live --marketplace codenotary/agentmon-live`.
2. Run Claude Code as you do, for example `claude -p "..."`. The plugin starts the server and posts the session. There is nothing to set.
3. Open `http://127.0.0.1:47311/` in a browser. On Linux and macOS you type nothing more. On Windows an address typed by hand shows no sessions: it needs the one-time code from `/agentmon open`, or `webToken: off`, which lets any local process read your sessions.

On another machine, forward the port under the same number and open the same address: `ssh -L 47311:127.0.0.1:47311 <user>@<host>`, where `<user>` is the account that runs Claude Code or Kiro Crew there.

- **The server runs only while a session does.** It stops a minute after the last one ends. The last five Claude Code sessions that ended stay listed with their last state, marked as stopped, the next time the page is up.
- **A run of a few seconds with no tool call** can end before its first post and never show.
- **To have the page up before a run,** start the server yourself; it still stops after a minute with no session: `node ~/.claude/plugins/cache/agentmon-live/agentmon-live/<version>/server/web.mjs ensure 47311`.
- **A session in a VM or a container** cannot reach the server: mount your `~/.claude/agentmon-live/spool` there at `/var/lib/agentmon-live/spool`, and its sessions show in the web view, marked **sandbox**. The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#web-view) has the rules.
- **Without the plugin** no Claude Code session shows: only the plugin posts them. Kiro Crew chats still do.

</details>

## Why you want it

- **See it happen.** Every agent, tool call and handoff, live in your browser, in the [agent flow](#overview). A shell command sent to the background stays listed as running until it ends.
- **See where commands go.** A live map of the databases, SSH hosts, clusters and services the session's commands name, in [Destinations](#overview).
- **Don't run out.** Cost, context and quota limits at a glance, and when `/clear` or `/compact` would save you money, how long the prompt cache still holds, and what the next prompt costs with it and without it. With `cacheAlert` on, a large idle session tells you shortly before its cache expires. Focus warns when your 5-hour or weekly limit fills faster than it resets, with the time left until it is full, and when the session's cost passes the amount you set (`costAlert`).
- **Know when to step in.** It raises a waiting approval, a stuck subagent or a failure loop. Press `i` and it drafts the follow-up question for you.
- **Go on in a fresh session.** `/agentmon handoff` copies your last request, the files edited, the last checks and what is open. Paste it after `/clear`.
- **Run sessions side by side.** When two open sessions edit the same file, AgentMon says so, and drafts the check that both changes are still there.
- **Keep keys off GitHub.** Clicked "don't ask again" on a `curl` with your API token? It now sits in plain text in `.claude/settings.local.json`. AgentMon says so, in red when git would commit the file.
- **Leave the desk.** Set `notifyUrl` to a Slack webhook or an [ntfy](https://ntfy.sh) topic and your phone tells you when a call waits for approval or the turn has ended.
- **Trust "done".** Claude says all tests pass? AgentMon checks, and sends it back if they don't. It reads the test, lint, typecheck and build commands of npm, pnpm, yarn, bun, Go, Cargo, pytest, Maven, .NET, make, Bazel, Bazelisk, Swift and Gradle, with Android tasks such as `./gradlew :app:testDebugUnitTest`. It also recognizes RSpec, PHPUnit and Elixir’s `mix test`.
- **Keep your tests.** A run also goes green when the failing test is gone. When Claude deletes a test but the code it tested is still there, AgentMon sends it back once, with the test's name and lines: restore it, or say why it had to go. It sees edits, `rm`, `sed -i` and a commit in the same turn, in JS/TS, Python, Go and Rust projects under git. The same goes for tests Claude switches off: a `.skip`, `xit` or `.todo` on a test that ran before, `@pytest.mark.skip` or `xfail`, `t.Skip` in Go, `#[ignore]` in Rust, or an `.only`, also on a new test, which switches off the other tests in the file. It goes back once, with the test's name and the line, also when you asked for it; a skip with a condition (`skipIf`, `skipif`) and a new test written as skipped are left alone. And for a test Claude leaves in place with no assertion: its last `expect`, `assert` or `t.Error` removed or commented out, or swapped for a check that cannot fail, such as `expect(true).toBe(true)`. It goes back once, with the test's name and the removed lines; a test that keeps one real assertion, or whose check may have moved into a helper, is left alone. And for the settings around the tests: a test command in `package.json`, a `Makefile` or a CI file that gains `|| true` or a flag that leaves tests out (`--ignore`, `-k`, `-m "not …"`); a CI step or job that runs tests and gets `continue-on-error: true` or `if: false`, or is commented out; a lower coverage bar; a weaker rule in `.agentmon-tests`. It goes back once, with the line before and after; a new step or script, a setting that only moved, and a suite left out of one command because it got its own are left alone. A test that moved or was renamed is normally left alone; the [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md) lists the exceptions.
- **Know what to read.** Each finished turn gets an attention score from 0 to 100 with its reasons, such as code edited with no passing check after it, weakened tests, or a choice that should be yours. Below 30 is calm, from 60 the turn needs you. It only informs: it never holds up a stop.
- **It learns your project.** It remembers flaky tools and recurring errors across sessions, points Claude to the earlier session that hit the same error, and spots drift in your CLAUDE.md.
- **Show it.** `Ctrl+K`, then **Save a session card**: a picture of the session's numbers and the done gate's result, ready to post.
- **Measure it.** `/agentmon bench` compares your sessions with and without AgentMon.

Speaks English, German, French, Spanish, Chinese and Japanese, and follows your terminal's language. The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md) has the details, including everything the done gate checks.

## The pane

![AgentMon Live pane, section by section: header, Focus, running call, Insights, done gate, changes and verification, Usage, tool history, subagents and session log](docs/pane-explained.png)

## The web view

Press `o`, or run `/agentmon open`. It needs `node` on your `PATH`, which Claude Code does not include; everything else works without it. It is local only, and the one thing it can change is showing or hiding the pane.

One page, with a rail that moves between its sections: [Overview](#overview) · [Tool calls](#tool-calls) · [Verification](#verification) · [Subagents](#subagents) · [Files](#files) · [Session log](#session-log). Each section folds, each widget has an `i` that explains it, and every running session is one click away in the top bar, or all of them on one page with [All sessions](#all-sessions). Open [Kiro Crew](#kiro-crew) chats show there too. The pictures show a made-up session.

### Overview

Context, quotas, cache hits, cost and turns measured against their limits or your usual sessions, coloured good or bad. The cache dial's ring drains with the prompt cache's life, its note says what the next prompt costs once the cache has expired, and the line under it draws the cache hit turn by turn. Pins move on a change and shake slightly while the page is connected. The top bar shows the last turn's attention score beside the done gate's result, the session list shows it per session, and the turn clock per turn.

![Top band: dials for context with the auto-compact mark, quotas and cache hits with the cache's remaining life and the next prompt's price, rulers for cost, turns and time blocked on you, and a bar splitting tokens in and out](docs/web/band.png)

The agent flow shows who started whom, when each subagent handed back, the messages agents sent each other, and where a call failed. Dashed lanes are still running; dotted verticals are check runs, such as tests. Drag the strip on top to pick a time, or press 1, 5 or 15 min, and the waterfall below follows it.

![Agent flow: the main session starts six subagents, one reports failing tests, and two still run](docs/web/flow.png)

**Destinations** shows which command goes to which system: databases, SSH hosts, network devices, clusters, web hosts, git remotes and MCP servers. The newest commands roll past on the left while the systems keep their places on the right. A point runs along the line while a command runs, and the system lights up green when it worked, red when it failed. Click a system for its calls, and the arrow to fold the map. AgentMon reads the names from the command text of the last 500 calls. A command that does not say where it connects, such as `psql "$DATABASE_URL"`, shows as *unknown*, and connections made inside a script such as `./deploy.sh` do not show. The map appears with the first destination, for Claude Code sessions only. The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#web-view) has the details.

![Destinations: six commands, each with a line to its system: an SSH host in use now, a cluster where the command failed, a web host, a database, and one database marked unknown](docs/web/destinations.png)

The waterfall shows every call in that time, nested under the agent that made it. A call goes by a short name, such as the description Claude gave a shell command or a file's last two path parts; the raw command is in the tooltip and the call's details. Beside it are what needs you, with buttons for failures, waiting, context and memory, what runs now and the turn step by step, and below it where each turn's time went.

![Turn waterfall, Events, Running now and where each turn went](docs/web/overview.png)

Open **Replay** in the top bar or command palette, or from a turn under **Where each turn went**. Pick a turn and watch up to 30 seconds of highlights: a robot moves between the files Claude opens, the commands it runs and the MCP servers it plugs into, small robots leave for the subagents it starts and come back with their result, and commits pile up until a push takes them away, with the test result and the done gate beside them. Follow a failed call through the gate decision and retry, or scrub the original timeline to inspect the evidence. Replay uses a partial snapshot in your browser.

### Tool calls

Every tool call, sortable, with filters by tool (one per MCP server), by agent and for failures. Click a row for its details. Insights lists the slowest calls, the largest results and approvals asked more than once.

![Tool calls table with filters, and Insights](docs/web/calls.png)

### Verification

The last test, type check, lint and build, files changed since the last passing test, and test files whose checks were removed or changed; other edited test files are only counted. Tasks sit beside them.

![Verification lights, edited test files and Tasks](docs/web/verification.png)

### Subagents

One row per subagent, worst first, ten at a time plus every running one. Health dots compare its duration, tokens and errors with the session's other subagents. Click a row for its prompt and calls.

![Subagent table with calls, tokens, cost, errors, files and health dots](docs/web/agents.png)

### Files

Edited files, paths inside the project, grouped by whether they still need a test: not tested since the last passing run, then edited before it. Files only read follow, most read first.

![Files: not tested since last green, before the last passing test, and only read](docs/web/files.png)

### Session log

One searchable stream of your prompts, Claude's answers, tool calls and subagents. A subagent is one row that unfolds to its calls, equal calls merge, and a failed call keeps its own red row. Filter with the buttons, or click a red bar to go to that failure.

![Session log with filter buttons, activity bars and rows](docs/web/log.png)

### All sessions

**All sessions** is the page the web view opens on: every running session on one live page, for a second screen. On the left a map: the kinds of tool at the edge, each session a ring in its state's colour, and glowing points running from each session to the tools it uses, coral where calls fail. On the right: calls a minute with a busy, normal or quiet chip and its line, how many sessions need you with theirs, a bar of where the work went in the last 10 minutes (shell, edits, reading, subagents, web, MCP), and the sessions with a live dot, their state and their cost running like a meter. Pick one for what it does now. A line along the bottom names who needs you, then the newest events. Turn on sound to hear it: a note for each call, pitched by its kind of tool, a knock when one fails, a chime when a session waits for you, and a hum that grows with the calls a minute. Click a session on the map to open its own page; with reduced motion set, the map holds still.

### Your own views

Ask Claude for a view of your own: "make a cost view, hide the log, orange accent". Claude writes it as a small JSON file, and the page switches to it. A view orders and hides sections, adds stats and lists read from the session, and sets the colours, all from a fixed catalog of parts the page trusts. The menu in the top bar goes back to the default page. The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#custom-web-views) has the format.

### Project review

[![The Review page: a project's story from its Git history, one chapter's evidence down to the commit and release, and the year's Wrapped](docs/web/review.gif)](https://codenotary.github.io/agentmon-live/review/)

**Review** in the top bar (or `/agentmon review`) shows what a project built, month by month, from its git history: merged PRs and other commits, each linked to its PR or commit and to the first release that has it, with version bumps folded away. **Behind the work** counts the period: PRs opened, merged and closed and their review decisions (from GitHub, through your `gh` login), commits and lines changed, releases, and the done gate's passes and send-backs from the sessions AgentMon recorded. **Across all projects** adds them up for every project at once. **Timeline** shows what each PR cost, on the day it merged, with the releases and commits around it. **Share image** saves the period as a picture to post, without the cost; pick **2026 Wrapped** for the whole year. It opens with no live session, for the projects your sessions work in. Ask Claude to "write the project review" and it turns that history into a few chapters, each citing the changes behind it; the page drops any claim it cannot trace to a commit. A tag shows a change is in the codebase, never that it was deployed or used. The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#project-review) has the details.

## Cost and privacy

- **Your session stays on your machine.** The web view listens on `127.0.0.1` only, the last state of the five most recent sessions is kept in `~/.claude/agentmon-live/history/` for your account alone, and what AgentMon learns is kept in Claude Code's local plugin store. To warn about two sessions on one file, `~/.claude/agentmon-live/edits/` holds hashed file paths, session ids and times, no names or content. Secrets are masked before they are shown.
- **A prepared repo can't use AgentMon to run a program.** A repo's own git config can name programs that git starts. Before AgentMon runs a git command that could start one, it checks that config, and skips the command when it finds a setting it does not know to be harmless. The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#base-branch) says what is missing in such a repo.
- **The web view is yours alone.** On Linux and macOS the server asks the system which account a browser runs as and lets only yours in: you open the address and type nothing, also through an SSH port forward. On Windows AgentMon opens the page with a one-time code (`o` or `/agentmon open`), and the browser keeps its pass until the server stops. Sessions and server prove to each other that they belong to your account, with a secret that never leaves `~/.claude/agentmon-live/web.token` (with the Kiro Crew app, the app's data folder, hidden from Kiro Crew's sandbox). `webToken: off` turns all of this off; see the [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#web-view) for the limits.
- **Kiro Crew chats are read, not changed.** The server reads Kiro Crew's log files under `~/.kiro/crew/` and sends nothing to Kiro Crew. Only Kiro Crew's own page may frame the web view, and only while Kiro Crew runs.
- **One optional model call.** Before Claude stops, Fable, a second model, may check that every part of your request got an answer and that nothing you did not ask for got built: a small call with about 12,000 characters of session text, at most 30 per session by default. Set `advisorMode` to `gate` for no model calls at all.
- **Metrics only when you ask.** With `AGENTMON_OTLP=1` the server sends numbers to your OpenTelemetry endpoint, such as Grafana Cloud or a Datadog Agent: done gate results, check results, where turn time went, failed calls, Codex and Kiro Crew usage. No prompt, command or path goes with them. See the [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#send-to-datadog-or-grafana-cloud).
- **A message only where you point it.** With `notifyUrl` set, that address gets a short text when a call waits for your approval (the tool's name) or a turn ends (the done gate's result and the first 40 characters of your prompt, secrets masked). Unset, nothing is sent.
- **One network check.** It asks GitHub for the latest release. No session data goes with it. The Review page also lists a GitHub project's PRs through your own `gh` login, if you have one; `AGENTMON_REVIEW_GITHUB=off` stops it.
- **Feedback only when you send it.** `feedback` (`b`) drafts a prompt and sends nothing. Claude writes the feedback and hands it to the pane, where you read it. `send` (`y`) posts it without your name or address to the makers' feedback service: the text, the AgentMon Live and Claude Code versions, and the language. A problem or an idea can go to GitHub as an issue instead, from a link that opens it filled in. `cancel` (`n`) drops it. `from` (`w`) names you: it adds an install ID the mod made itself and, if you set the option `feedbackIdentity`, your email or handle. Sent feedback cannot be deleted from the mod; the option `feedback: off` removes the feature. Every tenth session, and after the first `investigate` of a session, a button asks for a GitHub star; `feedback: off` hides it too. With `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` set there is no `send`; `AGENTMON_FEEDBACK_URL` sends to another address.

### What the mod does on your machine

AgentMon Live is a mod: code that runs inside Claude Code. This is all of what it runs, writes, sends and decides.

**Programs it runs**, each as a fixed argument list, never through a shell:

- `git`, in the session's folder: to read the branch, the changed files, what is ignored, when a file was last committed, the names of the repository's own config keys, and where the branch stands against its base, and to search tracked files. With `gitFetch: true` it also fetches the base branch, without asking for credentials.
- `node server/web.mjs`, the web view's own server from this plugin's folder: to start it if it is not running, and to open the page in your browser.
- `find`, only under AgentMon's debug folder: to delete debug logs older than 7 days.
- `tail` and `grep`, on this project's Claude Code transcripts: to learn from the last 4 MB of one too large to read whole, and to count a session's compactions.

**Files it writes**, under your Claude config folder (`~/.claude/agentmon-live/`) but for the last one, and nowhere in your project:

- `debug/<day>/<session>.log`: the session's events, for a bug report. `debugLog: off` writes none.
- `work/<project>.json`: session counts per project, for the Review page.
- `edits/`: which session last edited which file (the path hashed) and when, to warn when two sessions side by side edit the same file.
- `history/`: the last state of the five most recent sessions, written by the server.
- `<session>.json` in the folder `AGENTMON_SPOOL` names, or in `/var/lib/agentmon-live/spool` if that exists: the session's snapshot, for a session in a VM or a container. Without either, none is written.

It writes no build, start-up, settings or instructions file. When you ask Claude to change an AgentMon option, the `agentmon-config` skill has Claude edit `pluginConfigs` in your `settings.json`.

**Hosts it contacts:**

- `127.0.0.1` (port 47311): its own server gets the session's snapshot, to show it in your browser.
- `api.github.com`: the latest release of this project, to tell you about an update. Nothing about your session goes with it. `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` stops it.
- `feedback.codenotary.com`: the feedback you chose to send, and nothing before you press `send`.
- The address in `notifyUrl`, if you set one, and your OpenTelemetry endpoint with `AGENTMON_OTLP=1`: as described above.

The advisor's model call goes through Claude Code's own model access, to no other host.

**What its hooks do.** Every hook fails open: on an error the session goes on as if the mod were not there.

- **Stop (the done gate)** is the one hook that decides. When Claude is about to stop and a check failed or ran before the last edit, no test ran, a test was deleted, switched off or left with no assertion, a test setting was loosened, or the advisor finds part of your request unanswered, it sends Claude back with the list of what is open. Otherwise Claude stops as usual. `advisorMode: off` turns it off.
- **Tool calls, permission checks, subagent starts, compaction, loaded instructions and skills, session start and model switch** are watched for the pane and passed on unchanged. It never allows, denies or rewrites a call, and never changes a permission mode.
- **Its own tool.** The mod adds one tool, `feedback`, and answers it itself: the draft Claude writes is held for you to read in the pane. It stands in for no other tool.
- **The pane and the band above the prompt** are drawn by the mod. It draws on no other part of Claude Code.
- **The prompt box** is filled only when you press `update` or `feedback`: the text is drafted there and you send it.

It adds one command, `/agentmon`, and three skills (`agentmon-config`, `agentmon-review`, `agentmon-view`).

To remove it: `claude plugin uninstall agentmon-live`.

## Make it yours

Just ask Claude: *"hide the usage box"*, *"switch AgentMon to German"*, *"turn the done gate off"*. It takes effect at once, with no reload. Or edit `pluginConfigs` in `~/.claude/settings.json` yourself; that applies at your next prompt. The options are not in `/config`. See the [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md) for all of them.

<details>
<summary>All keys</summary>

| Key | Does |
| --- | --- |
| `i` | Draft a question about the top Focus item, or the slowest call |
| `u` | Draft the update commands, when a new release is out |
| `b` | Draft a prompt that writes feedback to the makers |
| `y`, `n` | Send the feedback draft in the pane, or cancel it |
| `w` | Send the draft anonymously, or as yourself |
| `l` | Show the new release's changelog |
| `x` | Put Focus items away |
| `d` | Show long lists and texts whole |
| `h` | Fold the history |
| `a` | Fold out all running subagents, past four |
| `v` | Switch between the calm and classic layout |
| `o` | Open the web view in your browser |
| `p` | Hide the pane; a button above the prompt brings it back |
| `c` | Run the done-gate check now |

</details>

Commands: `/agentmon`, `advisor`, `check`, `open`, `learn`, `memory`, `bench`, `debug`, `clear`.

## Metrics for Grafana and Datadog (early preview)

AgentMon can send numbers from every session it shows, from Claude Code, Codex, Kiro Crew and sandboxes, as OpenTelemetry metrics. They add what Claude Code's own telemetry does not know:

- done gate verdicts and attention scores
- check results, stale checks, weakened tests
- where turn time went
- failed and denied calls
- items that need you
- context taken by MCP tools and memory
- Codex and Kiro Crew cost

It is off by default and sends numbers only: no prompt, command or path. Turn it on in the `env` block of `~/.claude/settings.json`:

```json
"env": {
  "AGENTMON_OTLP": "1",
  "OTEL_EXPORTER_OTLP_ENDPOINT": "https://otlp-gateway-<zone>.grafana.net/otlp",
  "OTEL_EXPORTER_OTLP_HEADERS": "Authorization=Basic%20<base64 of instance-id:token>"
}
```

For Datadog, point the endpoint at the Datadog Agent's OTLP receiver, `http://localhost:4318`. Import [`docs/grafana/agentmon.json`](https://github.com/codenotary/agentmon-live/blob/main/docs/grafana/agentmon.json) for a ready dashboard. To try it all locally first, run `docker run -d --name agentmon-lgtm -p 127.0.0.1:3300:3000 -p 127.0.0.1:14318:4318 grafana/otel-lgtm:0.11.10`, then use `http://127.0.0.1:14318` as the endpoint and open Grafana at `http://localhost:3300`.

This is an early preview: metric names and labels may still change. The [guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#send-to-datadog-or-grafana-cloud) lists every metric and its labels.

## How it compares

AgentMon checks the agent's work; most tools around Claude Code report on it. They run side by side.

| Tool | What it is for | What AgentMon adds |
| --- | --- | --- |
| Claude Code's own [`/goal`](https://code.claude.com/docs/en/goal) | Keeps Claude working until a model agrees your condition is met, judged from the conversation alone | A check of the facts behind the claim on every turn, with no condition to write: stale test results, test runs that selected no tests, deleted, skipped, emptied or weakened tests, loosened test settings |
| [claude-hud](https://github.com/jarrodwatts/claude-hud) | Context use, rate limits, active tools, running agents and todos in the status line under the input | The done gate, the attention score, a browser view and learning across sessions |
| [ccusage](https://github.com/ccusage/ccusage) | Token and cost reports from local data, per day, week, month, session and 5-hour block, for several agent CLIs, and a status line | What the agent does while it spends: its calls, files and checks, and whether "done" holds |
| [ccstatusline](https://github.com/sirmalloc/ccstatusline) | Status lines you build from widgets, such as model, git, tokens and 5-hour and weekly usage | The work itself, call by call, and a check of it |

## More

- [Guide](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md): every section of the pane, all commands and options, the done gate, the [attention score](https://github.com/codenotary/agentmon-live/blob/main/docs/guide.md#what-it-shows), the file-size guide, learning, the debug log and the self benchmark.
- [Develop](https://github.com/codenotary/agentmon-live/blob/main/docs/develop.md): build, test, and see the real pane from a script.

Developed by [vchaindz](https://github.com/vchaindz). [Apache License 2.0](LICENSE).
