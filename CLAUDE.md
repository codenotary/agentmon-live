# AgentMon Live

Claude Code mod (plugin): a live pane beside the chat, a done gate on Stop, learning across sessions, and a self benchmark. User docs: `README.md` (pitch, install, keys) and `docs/guide.md` (full reference); keep both in step with every user-visible change. Developer docs: `docs/develop.md`.

## Check before you report done

```sh
claude plugin validate .
claude plugin test .
npx -p typescript tsc --noEmit -p .
node --test 'tests/web/*.test.mjs'
```

After a change in `web/`, also run `node scripts/web-shot.mjs <out dir>` (setup in `docs/develop.md`). It is the only check that runs the page in a browser.

`tsc` needs the types in `.claude-plugin/types/`, which git ignores and only loading the mod writes. In a new worktree or clone, run `claude --plugin-dir .` there once first, or link that folder from a checkout that has it; without it `tsc` fails with `TS5083` and hundreds of errors.

## Layout

- `hooks/register.tsx`: every hook, the per-session state, commands (`/agentmon <arg>`).
- `hooks/clock.ts`: the turn clock (where a turn's time went). `hooks/release.ts`: build, release check, base-branch watch. `hooks/done.ts`: the per-turn state (`Turn`), the done gate's material and checks (`classic.Stop` calls it).
- `hooks/options.ts`: reads the options from `settings.json` at session start, each prompt and after Claude edits a `settings.json`. No `userConfig` in the manifest on purpose: it opens a dialog on install.
- `hooks/render.tsx`: the pane.
- `hooks/web.ts`: the web view's publisher (`toSnapshot`, the post loop, `openBrowser`). `server/web.mjs`: its Node server, run detached so it outlives a session. `server/app.html`, `app.js`, `vendor.js`, `app.css`: the page, built from `web/` and committed; never edit them by hand. `server/web.mjs` serves them from a fixed list. `server/otlp.mjs`: the opt-in OTLP metrics export (`AGENTMON_OTLP`), numbers only; tested from `tests/web/otlp.test.mjs`. `server/history.mjs`: keeps the last snapshot of the newest few ended sessions on disk (`AGENTMON_HISTORY`), replayed to a tab as stopped; tested from `tests/web/server.test.mjs`. `server/spool.mjs`: reads the folder a session in a VM or a container writes its snapshots to (`AGENTMON_SPOOL`); tested from `tests/web/spool.test.mjs`. `server/kiro.mjs`: reads Kiro Crew's crew logs into snapshots, so its chats show as sessions on any harness, and its cron jobs (`readCron`); tested from `tests/web/kiro.test.mjs`.
- `server/review.mjs`: the Review page's server side: finds the git projects of the sessions' folders (`repoOf`, `makeRepos`), reads the first-parent history (`readIndex`, `parseLog`), the commit activity (`parseActivity`), the PRs through `gh` (`readGithub`), the session counts the mod writes to `work/` (`readWork`; `writeWork` in `hooks/learning.ts`) and shapes a review file Claude wrote (`shapeReview`). `server/spend.mjs` reads what each PR cost from Claude Code's transcripts (`readSpend`, `costsOf`); its prices come from `hooks/price.ts`, which the web build writes to `server/price.mjs`, never edit that by hand. `server/review-check.mjs` is the review's command line for the `agentmon-review` skill. `web/src/review.ts` holds the page's rules, `web/src/panels/Review.tsx` the page. Tested from `tests/web/review.test.mjs`.
- `server/views.mjs`: reads the custom web views (`~/.claude/agentmon-live/views/`) and the ones that come with the mod, `server/views/*.json`. `web/src/view.ts` holds the view rules (`shapeView`, `queryRows`); the web build writes them to `server/view-shape.mjs` as well, never edit it by hand. `server/view-check.mjs` runs them over a view file for Claude. Tested from `tests/web/views.test.mjs` and `tests/web/page.test.mjs`.
- `server/codex.mjs`: reads Codex's rollout files into snapshots through `foldCrewLog`, so Codex chats show as sessions. `.codex-plugin/plugin.json`, `codex/hooks.json`: the repo as a Codex plugin, whose `SessionStart` hook starts the server and `Stop` hook runs `codex/gate.mjs`, a reduced done gate over the rollout; `codex/mcp.mjs` is its MCP server (status line, feedback link) and `codex/skills/` its skills; Codex finds it through `.claude-plugin/marketplace.json`. Tested from `tests/web/codex.test.mjs`.
- `app.json`, `app-registry.json`, `kiro/hooks.py`, `ui/panel.mjs`: the repo as a Kiro Crew app, which starts the server with Kiro Crew and shows the page in a tab. The hook runs inside Kiro Crew's gateway with its rights: standard library only, never raises, never waits. Tested from `tests/web/kiro-app.test.mjs`.
- `vscode/`: the repo as a VS Code extension, one command that starts the server and shows the page in a webview tab; `package.nls*.json` hold its text in the six languages. Tested from `tests/web/vscode.test.mjs`.
- `web/`: the page's source (React, Tailwind, Radix). `web/src/waterfall.ts`, `web/src/events.ts` and `web/src/format.ts` are pure and tested from `tests/web/page.test.mjs`; `web/src/store.ts` holds the page's state, its pages (`mode`: one session, `all` sessions at `#sessions`, `review`); `web/src/panels/` the panels. `web/src/fleet.ts` holds the All sessions page's rules (pure, tested from `tests/web/page.test.mjs`), `web/src/panels/Fleet.tsx` the page, `web/src/panels/FleetFlow.tsx` its flow map; `scripts/fleet-demo.mjs` shows it moving. After a change in `web/`, run `cd web && npm ci && npm run build`; a test fails on a stale page. Users install nothing.
- `hooks/insights.ts`: Focus rules and thresholds.
- `hooks/handoff.ts`: `/agentmon handoff`, the text to paste into a new session, from the facts `hooks/done.ts` gathers.
- `hooks/clash.ts`: the same-file warning: when each session last edited a file, in small files under `~/.claude/agentmon-live/edits/` that all sessions share. `hooks/git.ts`: every git call of the hooks except the clash check's and the web view's branch name; `isPlainRepo` guards those that could start a program a repo's config names (`server/review.mjs` holds a copy of its list).
- `hooks/dest.ts`: reads the systems a call reaches from its full command (pure, `destinationsOf`), stored as `dest` on the trace row. `web/src/dest.ts` groups them for `web/src/panels/Destinations.tsx`.
- `hooks/learn.ts` (pure rules, `parseTranscript`), `hooks/learning.ts` (store, `/agentmon learn|memory|bench`), `hooks/bench.ts` (self benchmark: per-prompt numbers, transcript parse, report).
- `hooks/gate.ts`, `hooks/advisor.ts`: done-gate facts and the Fable call. `hooks/attention.ts`: the attention score (pure: weights and formula), tested from `tests/attention.test.ts`; `attentionFor` in `hooks/done.ts` gathers its facts.
- `hooks/testreview.ts`: spots test-file edits that take checks out, for a review item beside the green run; fixtures in `tests/fixtures/weakened-tests.ts`. Also names the tests a turn deleted (`removedTests`, `deletedTests`); fixtures in `tests/fixtures/deleted-tests.ts`; and the tests it switched off (`offTests`, `skippedTests`), fixtures in `tests/fixtures/skipped-tests.ts`; and the tests it left with no assertion (`emptiedTests`, over the diff and the current text of the files `lostIn` names, which `filesNow` in `hooks/done.ts` reads), fixtures in `tests/fixtures/unchecked-tests.ts`.
- `hooks/testsettings.ts`: names the test settings a turn loosened (`loosened`, over the diff and the current text of the settings files `settingsIn` names, read by `filesNow` too): a test command that may fail or leaves tests out, a CI step that may fail or is commented out, a lower coverage bar, a weaker `.agentmon-tests` rule. What a test command is comes from `findChecks` in `hooks/format.ts`; the message from `deletedGap`. Tested from `tests/testsettings.test.ts`, fixtures in `tests/fixtures/loosened-settings.ts`.
- `hooks/i18n.ts` (English), `hooks/lang/<code>.ts` (de, fr, es, zh, ja), `hooks/learn-strings.ts` (learning and bench text, all six).
- `skills/agentmon-config/SKILL.md`: tells Claude how to change the options from chat; keep its table in step with `applyOptions` in `hooks/options.ts`.
- `scripts/directory-export.mjs`: writes the tree Anthropic's plugin directory reads (only what the mod runs, the README and its pictures); CI pushes it to the `directory` branch after each green push to `main`. A new file the mod or the server reads outside `hooks/`, `server/`, `skills/`, `types/` goes in its `KEEP`. Tested from `tests/web/directory.test.mjs`.
- `types/index.d.ts`: state contract. `SessionRecord`, `Bench`, `BenchRow`, `Learned` live here.
- `tests/*.test.ts(x)`: one file per part; transcript fixtures in `tests/fixtures/`. `tests/web/*.test.mjs`: the server, run with `node --test`.

## Rules the loader and the code rely on

- `$` (the `EngineInterface`) may only be passed to functions declared at the top level of the file, or imported. A closure (`const f = async ($) => …` inside `register`) fails to load: "$ is passed to … which is not a function declared at the top of this file". Pass closure state as arguments instead.
- In `web/src`, tool text only goes in as React text, never as raw HTML: a test forbids the HTML-injection APIs there. The page loads nothing from another origin.
- Hooks fail open: wrap with `.catch(($, e, next) => failOpen(...))`. The mod watches; it never holds up the session.
- Every user-visible string goes in all six languages.
- Store values from older versions must still load: add new fields as optional, or default them in a `shape…` function (`shapeLearned`, `shapeInsights`).
- A known limit gets a comment `// shortcut: <the limit>, <when to upgrade>`.
- In transcripts, Stop-hook feedback is a `user` entry with `isMeta: true` and text starting `Stop hook feedback:`. The done gate's text starts with `gateReason('')`'s first line. Resumed sessions repeat entries; dedupe by `uuid` and `message.id`.

## Release

A PR gets its new version when it merges, not per commit. At merge, bump `version` in `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` (the marketplace reads the latter), `app.json`, `.codex-plugin/plugin.json` and `vscode/package.json` (tests hold all three to the plugin's). Commits on a branch leave the version alone and name no version in their subject.
