# Developing AgentMon Live

```sh
git clone https://github.com/codenotary/agentmon-live.git
cd agentmon-live
claude --plugin-dir .
```

Loading the mod once writes the types `tsconfig.json` extends into `.claude-plugin/types/` (git ignores that folder). Then:

```sh
claude plugin validate .
claude plugin test .
npx -p typescript tsc --noEmit -p .
```

| Path | Holds |
| --- | --- |
| `hooks/register.tsx` | Hooks, per-session state and the commands |
| `hooks/done.ts` | The done gate's material, checks and per-turn state |
| `hooks/clock.ts` | The turn clock: where a turn's time went |
| `hooks/release.ts` | Build label, release check and base-branch watch |
| `hooks/web.ts`, `server/web.mjs`, `web/` (builds `server/app.html`, `app.js`, `vendor.js`, `app.css`) | The web view: publisher, local server, page |
| `hooks/render.tsx` | The pane |
| `hooks/insights.ts` | The Focus rules and their thresholds, time and context helpers |
| `hooks/learn.ts`, `hooks/learning.ts`, `hooks/bench.ts` | What is learned across sessions: the pure rules, the store and commands, and the self benchmark |
| `hooks/memcheck.ts` | The memory-file rules |
| `hooks/debuglog.ts` | The per-session debug log: line format, the buffer and the flush |
| `hooks/i18n.ts`, `hooks/lang/*.ts`, `hooks/learn-strings.ts` | All text, one file per language: English in `i18n.ts`, the others in `lang/<code>.ts`, the learning and benchmark text in `learn-strings.ts` |
| `types/index.d.ts` | State contract |
| `tests/*.test.ts(x)` | Tests, one file per part (`bench.test.ts` for the self benchmark) |

### Check the log cleanup

`scripts/prune-check.sh` runs the debug log's delete step on a temp folder and checks what is left. The test kit has no real file system, so this is not part of `claude plugin test`.

### Work on the web view

The server has no build step. The page does: its source is in `web/` (React, Tailwind, Radix), and `npm run build` turns it into the committed `server/app.html`, `app.js`, `app.css` and `vendor.js`, so users install nothing. The libraries sit in `vendor.js`, so a change to the page alone leaves that file as it is, unless it starts using another part of a library. Never edit these files by hand. A test fails if the page is older than its source.

```sh
cd web && npm ci && npm run build
```

To rebuild the [Review demo](https://codenotary.github.io/agentmon-live/review/), build the page above, then run `node scripts/review-demo.mjs` from the repo root with the full history of main.
It writes `docs/review/` from Git and the public story in `scripts/review-demo/`, adding PR counts when `gh` answers. Set `AGENTMON_REVIEW_GITHUB=off` to skip that lookup.

To draw the page from the fixture, with no session:

```sh
node server/web.mjs serve 27390 --fixture tests/fixtures/snapshot.json
```

Then open `http://127.0.0.1:27390/`. With that server running, `npm run dev` in `web/` serves the page with hot reload. To watch live motion, `node scripts/web-demo.mjs` posts two changing sessions.

Server tests run with `node --test 'tests/web/*.test.mjs'`, because `claude plugin test` has no Node. For screenshots in light, dark, at phone width, with the palette and with a call's details open, which also report script errors, sideways scrolling, broken navigation (rail links, back button, deep links, the `/` key) and widgets without help:

```sh
npm i --no-save playwright && npx playwright install chromium
node scripts/web-shot.mjs <out dir>
```

That check runs with reduced motion, so the All sessions map holds still there. `node scripts/fleet-demo.mjs <out dir> [seconds]` shows it moving: it adds six sessions with their own branches, models and tool habits (one in a failing test loop, two waiting for approval, one idle), feeds them tool calls at their pace (some from subagents) and screenshots the page every few seconds, then once at phone width.

`server/kiro.mjs` turns Kiro Crew's crew logs into snapshots, and `server/web.mjs` polls it every 2 seconds (`AGENTMON_KIRO_POLL_MS`) unless it serves a fixture. `foldCrewLog` is the only code that knows the crew log's entry types; it skips the ones it does not know, as that format asks. Tool text is not in the crew log, so `toolText` reads it from the chat's transcript in `~/.kiro/crew/sessions/`, an internal format. `KIROCREW_HOME` points both at another folder: the tests set it, so no test server lists your own chats. `AGENTMON_KIRO_IDLE_MS` is how long a chat outside a turn stays listed. A session the mod posts under the same id wins over the crew log's.

`server/codex.mjs` does the same for Codex: `readCodex` lists `rollout-*.jsonl` in the day folders (`sessions/YYYY/MM/DD`) a listed chat can sit in under `~/.codex` (`CODEX_HOME`, which the tests set), `pollLogs` in `server/kiro.mjs` is the poll loop both readers share (what counts as idle, what is read again), and `foldRollout` turns a rollout's entries into crew-log entries and hands them to `foldCrewLog`, so the checks, the time split and the masking are the same code. The rollout is Codex's internal format: unknown entries are skipped, and a format change shows first as missing calls or turns. A call is a `custom_tool_call` or `function_call` and its `_output`; the `item_completed` events between the two say what it ran (`CommandExecution`, `FileChange`, `Extension`). A subagent writes a rollout of its own: its `session_meta` names `parent_thread_id`, `agent_nickname` and `agent_path` (the `task_name` of the parent's `spawn_agent` call), and the file opens with a copy of the parent's chat up to `subagent_history_start_ordinal`, which `foldRollout` skips. Messages between agents are encrypted, so a `spawn_agent`, `followup_task` or `send_message` call shows only the agent it names. `readCodex` keeps each subagent's last snapshot in its cache (`kept`), and `withAgents`, which only the web server calls, draws it inside its parent as a card, a lane of calls with `agentId`, its edits and its tokens; the Codex pane in `codex/mcp.mjs` reads the subagent chats from `readCodex` as they are. The repo is also a Codex plugin: `.codex-plugin/plugin.json` names `codex/hooks.json`, whose `SessionStart` hook runs `server/web.mjs ensure 47311`; Codex gives a plugin's hook its folder as `PLUGIN_ROOT` ([Codex hooks](https://developers.openai.com/codex/hooks)). Codex reads `.claude-plugin/marketplace.json`, so there is no second marketplace file. To try it without touching your own Codex: `CODEX_HOME=<empty dir> codex plugin marketplace add .`, then `codex plugin add agentmon-live@agentmon-live`.

`server/spool.mjs` reads the snapshot folder in that same loop: one `<id>.json` per session, written by `hooks/web.ts` when `/var/lib/agentmon-live/spool` exists or `AGENTMON_SPOOL` is set. The server marks each such session `place: 'sandbox'`. A session there is alive while the server sees its file change, since a VM's clock may differ, and `{"ended":true}` is the session's way to leave: the engine has no call to remove a file. Tested from `tests/web/spool.test.mjs`.

The repo is also a Kiro Crew app: `app.json` (manifest), `kiro/hooks.py` (runs in Kiro Crew's gateway at its start and on enable), `ui/panel.mjs` (the tab and page, an iframe on `/apps/agentmon-live/api/`, which Kiro Crew's gateway proxies through the relay to the server on 47311; React comes from Kiro Crew's page, so there is no build), `app-registry.json` (lets the repo be added as a registry). The hook writes `~/.claude/agentmon-live/kiro.json` (`AGENTMON_KIRO_FILE` in tests) with the gateway's pid and origins. `kiroHost` in `server/kiro.mjs` reads it: while that pid lives, the server does not stop for lack of sessions and names those origins in `frame-ancestors`. A file, not a flag on `serve`, because a newer session replaces the server and the replacement must know too. Kiro Crew's install copies the whole folder but `node_modules` and `.git`. `backend` has port `auto`: the gateway refuses a fixed one outside 9100-9200. It starts `node server/web.mjs` with `PORT`, always in its sandbox, which hides the crew log, so that process is `relay()`, not a server. The gateway forwards `/apps/agentmon-live/api/<path>` to it as `/api/<path>`, signed with the app's secret (`X-KiroCrew-Proxy-V2` and its nonce); the secret comes in `KIROCREW_PROXY_SECRET`, and `isKiroProxy` checks it. The relay hands the request on to the first server from 47311 up that passes `handshake` (any program can claim the name, and what it answers runs in the dashboard's origin), which the hook started outside the sandbox, with `x-agentmon-relay`, an HMAC of the account token over the port and that server's boot. The server takes `/api/` only with that header. The token itself sits in `apps/agentmon-live/data/web.token` under the app (`place_token` in the hook moves it there with its value, before agents start), listed in `credentialMasks`: the sandbox hides it from agents and hands it back to the relay. `readToken` uses that file whenever it exists and never writes it, since in the sandbox it is a mask. The page uses relative URLs, so it loads both at `/` and there. Check the manifest with Kiro Crew's own code: `AppManifest.from_dict(json).validate()` from `kiro_crew.apps.manifest`, run with the app's bundled Python. `python3 kiro/hooks.py` checks that `node` is found with an empty `PATH`. To try it: `kirocrew app install .`, trust and enable the app, restart Kiro Crew.

The repo also holds a VS Code extension in `vscode/`: `package.json` (manifest, one command), `extension.js` (plain CommonJS, no build, no dependencies) and `package.nls*.json` (its text in the six languages). The command runs `server/web.mjs ensure 47311`, asks `/ticket` for a code where the system cannot name the account, and shows the page in a webview through an iframe on `http://localhost:<port>/`, with `portMapping` so a remote server reaches the tab. The server names `vscode-webview:` and `vscode-file:` (VS Code's own window, which holds the webview) in `frame-ancestors` on `/` for it: the browser checks every outer frame, so both are needed. Each run of the command asks `ensure` again and sets the frame anew, since the server stops a minute after the last session whatever tabs are open. To try it: `code --extensionDevelopmentPath=$PWD/vscode`, where it uses the repo's `server/`. To package: `cd vscode && npx @vscode/vsce package`, which copies `server/` into `vscode/server/` first (ignored by git). Tested from `tests/web/vscode.test.mjs`, which holds the version and the language files and runs the command against a server with a stand-in for the `vscode` module; nothing runs it inside VS Code.

`server/views.mjs` reads `~/.claude/agentmon-live/views/` in the server's sweep loop and sends the list as the `views` event, on connect and when it changes; it checks only the file's name, size and that it is a JSON object. The page checks the rest in `web/src/view.ts` (`shapeView`): the catalog is the panel names and widget types listed there, `TOKENS` is the colour tokens of `theme.css` (a test holds the two together), and `themeCss` repeats `theme.css`'s selectors so a view's colours follow the theme switch. `queryRows` there is the one row pipeline (`where`, `group`, `sort`, `max`) behind `Table`, `Bars` and a `Stat` with `agg`; `shapeView` also returns `notes` for what it dropped, and `unresolved` the pointers that find nothing in a session. `web/src/ViewBlocks.tsx` draws the widgets, with file text as React text only, and the notes box. `server/views/*.json` are the views that come with the mod; `readViews` lists them after the person's own. The web build also writes `server/view-shape.mjs` from `web/src/view.ts` (never edit it by hand), which `server/view-check.mjs` runs over a view file for Claude. Tested from `tests/web/views.test.mjs` and `tests/web/page.test.mjs`. The `agentmon-view` skill tells Claude the format; keep it in step with `view.ts`.

`node scripts/readme-shots.mjs` redraws the README's pictures in `docs/web/` from a made-up session, with the same setup plus `ffmpeg`. `node scripts/fleet-demo.mjs docs/web/fleet.gif` records the README's All sessions picture from six made-up sessions, with `npm i --no-save playwright gifenc pngjs`. `node scripts/review-shots.mjs` draws `docs/web/review.gif` and the repository's social preview, `docs/social-preview.png`, from the Review demo in `docs/review/`, with `npm i --no-save playwright gifenc pngjs`. GitHub takes the social preview only through the repository's settings page (Settings, General, Social preview).

The page follows the AgentMon design system (https://claude.ai/artifact/3vpEcGbEDi73UHnbk9dCH3, synced from `frontend/design-system` in `agentmon-teams`), and where the two differ, what `frontend/central` in `agentmon-teams` actually draws: the white ground, the larger rail, the unboxed numbers. `npm run build` also replaces a running server on the default port, because a server otherwise keeps the page it started with until a new session starts. The tokens in `web/src/theme.css` are copied from its `tokens.json`; update them by hand when it changes. Three values differ on purpose, because the system's own README flags them as missing contrast: light success and warning, and dark tertiary text. Strings stay in six languages though the system says English only, because the mod follows the session's language. `toSnapshot` in `hooks/web.ts` is the only code that knows both the state's and the page's shapes.

### See the pane from a script

`claude plugin test` checks what the pane draws but never paints it. `scripts/pane-run.sh` runs a second Claude Code with this repo's mod (cheap model, a throwaway project with one failing and one passing check) in a hidden 220×60 tmux window, drives it from a scenario and saves the real screen:

```sh
scripts/pane-run.sh tests/scenarios/basics.txt      # add --keep to tmux attach afterwards
```

Captures land in `tests/pane-snaps/<scenario>/`: `<name>.txt` (whole screen), `<name>.pane.txt` (the pane alone), `<name>.ansi` (with colours). A scenario is one step per line:

| Step | Does |
| --- | --- |
| `allow <tool rules>` | Tools the session may use without asking, e.g. `Bash(npm test:*) Read` |
| `option <name> <value>` | A mod option for the run, passed in a file named by `AGENTMON_SETTINGS`; the done gate is off unless a scenario sets `option advisorMode all` |
| `prompt <text>`, `cmd /<command>` | Types the line and presses Enter |
| `keys <tmux keys>` | Sends keys, e.g. `Escape` |
| `wait idle [secs]` | Until the turn is over |
| `wait text <regex> [secs]`, `wait gone <regex> [secs]` | Until the screen shows, or no longer shows, a match |
| `sleep <secs>`, `snap <name>` | Pauses; saves the screen |
| `write <file> <text>` | Writes a project file before the session starts (`\n` for a newline) |

`{repo}` in a `prompt` or `cmd` stands for this checkout. The `learned` and `memory` scenarios check what learning shows; they leave a small record per throwaway project in the mod's store.

Each run costs a few calls on the cheap model. Needs `tmux` and `python3`.

To add a language, add `hooks/lang/<code>.ts` exporting a `Strings` block, and register it in `LANGUAGES` in `hooks/i18n.ts` (the `Strings` type lists every key) and its code to the `language` options in `.claude-plugin/plugin.json`.

## The plugin directory

Anthropic's plugin directory scans every file beside `.claude-plugin/plugin.json`, so it reads the `directory` branch, not `main`. After each green push to `main`, the `directory` job in `.github/workflows/test.yml` runs `node scripts/directory-export.mjs <out dir>` and commits the result there: `.claude-plugin/`, `hooks/`, `server/`, `skills/`, `types/`, the license, the README with its pictures, and the one fixture `server/view-check.mjs` reads. README links to anything else are rewritten to the repository. Never commit to that branch by hand. When the mod or the server starts to read a file outside those folders, add it to `KEEP` in the script; `tests/web/directory.test.mjs` fails on an import or a README picture the export lacks.
