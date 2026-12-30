// `turnAt` is when the main session's current turn started.
// `turnLive` while a main turn runs, so a module reload mid-turn restarts the clock and the gate for it.
export type Main = { model: string; effort: string; turnAt?: number; turnLive?: boolean }

export type Card = {
  id: string
  type: string
  model: string
  effort: string
  task: string
  status: 'running' | 'waiting' | 'done' | 'error' | 'cancelled'
  files: number
  tools: number
  input: number
  output: number
  tests?: string
  // The line of the agent's answer that made it a FAIL, and when the agent last finished.
  testsWhy?: string
  endedAt?: number
  startedAt: number
  // The agent's last sign of life: a tool call or a model request.
  lastAt?: number
  // Calls that did more than read or search.
  others?: number
  // The Agent call that started it, and its prompt, masked and cut short.
  callId?: string
  prompt?: string
  // The name the Agent call gave it, the address SendMessage uses.
  name?: string
  // Input read from the prompt cache, its cost so far, and its failed calls.
  cached?: number
  usd?: number
  errors?: number
}

// Where a main-loop turn's wall time went, in ms per bucket: `model` (requests streaming),
// a tool category (`shell`, `agents`, ...; parallel calls share the time), `you` (a call waiting
// on an approval, its run included) and `idle` (between steps). `mode` is the bucket the clock
// is in now and `since` when it last moved, so a drawing can add the time not yet booked.
export type TurnTime = {
  startedAt: number
  // The prompt that started it, masked and cut short.
  prompt?: string
  // Claude's final answer, masked and cut short; absent while the turn runs.
  answer?: string
  wallMs: number
  // A stop hook sent the turn back: this is the part after that, of the same turn.
  isContinued?: boolean
  buckets: Record<string, number>
  steps: number
  ctxStart?: number
  ctxEnd?: number
  mode?: string
  since?: number
  // Doc files the main loop read in a turn that changed code and was not a refactor.
  docs?: string[]
  // The share of the turn's input the prompt cache served, in percent, and whether the turn began after the cache had expired.
  cachePct?: number
  isCold?: boolean
  // The turn worked only in areas the session had not touched before, in an already large context.
  isNewTask?: boolean
}

// `label`: the call's short name (`labelOf`), shown before `what`; absent when it says the same, and on records from older versions.
export type SlowCall = { tool: string; what: string; label?: string; who: string; ms: number; at: number }

// A tool result the main loop read, by its estimated tokens (characters / 4).
export type BigResult = { tool: string; what: string; label?: string; tokens: number; at: number }

// One tool's calls in one session; `big` counts results of 10k+ tokens, `lastErr` the last error text.
export type ToolTally = { calls: number; errors: number; big: number; lastErr?: string }

// What one session of this project left behind: context tokens at its peak and at each compaction,
// tool calls per tool, and the MCP servers loaded (tool-name prefix to schema tokens).
export type SessionRecord = {
  id: string
  at: number
  model: string
  effort: string
  peak: number
  window: number
  compactAt: number[]
  turns: number
  tools: Record<string, ToolTally>
  mcp: Record<string, number>
  bench?: Bench
  // What the done gate sent back, per kind of gap; missing in records from older versions, which `/agentmon learn` fills in from the transcript.
  gaps?: Partial<Record<GapKind, number>>
  // Errors by signature (`errSig`), so one cause met in session after session shows; missing in older records.
  errs?: Record<string, number>
  // The last call that hit each cause (`causeOf`), by its `tool_use_id`, so the transcript shows what came after; missing in older records.
  errAt?: Record<string, string>
}

export type GapKind = 'failed' | 'stale' | 'claim' | 'todos' | 'agent' | 'fable' | 'uncovered' | 'empty' | 'dropped' | 'deleted' | 'skipped' | 'unchecked' | 'loosened'

// What one session's work came to, for `/agentmon bench`: `mod` when AgentMon Live ran in it, `live` when recorded as it ran (not read back from a transcript).
// Turn counts are per prompt: a turn the done gate sent back is the same prompt. `turnMs` holds the durations of prompts that used tools.
export type Bench = {
  mod: boolean
  live: boolean
  editTurns: number
  verified: number
  churn: number
  outTokens: number
  turnMs: number[]
  blocks: number
  acted: number
  passed: number
  fable: number
  // Tool calls per prompt that used tools (missing in older rows), and the main loop's cost, each request priced from its usage (missing when no model had a price).
  turnCalls?: number[]
  usd?: number
  // The whole session's cost as the engine counts it, subagents included. `usd` stays the main loop's: the bench compares it with transcripts of sessions without the mod.
  totalUsd?: number
}

// One prompt's part of a Bench.
export type PromptBench = { edit: boolean; verified: boolean; churn: boolean; ms: number; block: boolean; acted: boolean; passed: boolean; calls: number }

// A session's Bench with its totals, kept longer than the session records so the trend reaches back.
export type BenchRow = Bench & { id: string; at: number; turns: number; calls: number; errors: number; compactions: number }

// A memory-file problem found by the local rules.
export type MemFinding = { kind: 'dupName' | 'missingIndex' | 'notIndexed' | 'staleRef' | 'tooBig' | 'dupLine' | 'longFile' | 'emphasis' | 'noMeta' | 'cutMeta'; file: string; detail: string }

// The project's sessions as the store keeps them, last 30; `current` is this session's id.
export type Learned = { current: string; sessions: SessionRecord[]; mem: MemFinding[]; bench: BenchRow[]; met?: Met }

// An error of this prompt that an earlier session hit too: the call there, and that session's transcript. Never stored.
export type Met = { cause: string; call: string; path: string; at: number }

export type Insights = {
  // The main loop's turn under way, or undefined between turns; `last` the last finished one.
  turn?: TurnTime
  last?: TurnTime
  // Summed over finished turns.
  session: Record<string, number>
  sessionWall: number
  turns: number
  // The last 20 durations per tool, approvals left out, to tell an unusually long call.
  durations: Record<string, number[]>
  slow: SlowCall[]
  big: BigResult[]
  // Successful reads by the main loop and edits by anyone, per path.
  reads: Record<string, number>
  edits: Record<string, number>
  // Files another open session edited too, not committed when this one did, by path.
  clashes?: Record<string, { id: string; at: number }>
  // Failures in a row per call (tool and its argument); a success clears it.
  fails: Record<string, number>
  // Failures this turn by error signature, across calls: one cause behind different calls.
  errs: Record<string, number>
  // The main loop's tool calls this turn.
  turnCalls: number
  // Approval prompts per call.
  asked: Record<string, number>
  // Approvals over the session: `asked` starts over at each prompt.
  askedAll?: Record<string, number>
  // The main loop's context per model request, oldest first; a drop is a compaction.
  ctx: number[]
  cacheRead: number
  cacheTotal: number
  // Tokens read from the prompt cache per finished turn of the main loop, oldest first.
  turnReads?: number[]
  tokens: { mainIn: number; mainOut: number; mainCached: number; agentsIn: number; agentsOut: number }
  // The main loop's cost so far, each request priced from its usage (`priceUsd`).
  usd: number
  // Where the main loop works (a directory under the project) and how often it moved.
  area?: string
  turnSwitches: number
  turnAreas: Record<string, number>
  // Areas the main loop worked in before this turn.
  pastAreas?: string[]
  // Prompts in a row that corrected the turn before, which had edited files.
  corrections?: number
  modelSwitches: number
  // The window by category at the last turn's end, used rows only, largest first.
  breakdown?: { name: string; tokens: number }[]
  mcpTokens?: number
  memoryTokens?: number
  // Watched source files this session: the size before the first edit (absent for a new file) and now.
  sizes: Record<string, { first?: number; now: number }>
  // Plan-window readings per kind (`five_hour`, ...), oldest first, for the pace; a new window starts a fresh list.
  limits: Record<string, { at: number; pct: number; resetsAt?: number }[]>
  // When the main loop last finished a turn, kept across resumes for the prompt cache's expiry.
  lastActive?: number
  // The context size kept with it: a resumed process knows none until its first response.
  lastTokens?: number
  // The main loop's last request that read or wrote the prompt cache: when it was sent, and how long the API keeps what it wrote.
  cacheAt?: number
  cacheTtl?: '5m' | '1h'
  // Dollars per token to write the context again at that lifetime on that request's model; absent for a model the price table lacks.
  rewriteRate?: number
  // Dollars per token to read the context from the cache on that model.
  readRate?: number
  // The token count auto-compaction runs at, as the last turn's end read it; absent when it is off or not known yet.
  compactAt?: number
  // What the last compaction took out of the context, known from the first request after it.
  reclaimed?: number
}

export type LogLine = { at: number; who: string; what: string; result: string; agentId?: string }

// `ok` is missing on notes kept by older versions, which kept only objections.
// `ref` names the request a note is about. `text` holds the gaps, one per line; `fix` what would settle them.
// A done gate result is `done`; `isSent` when it went back to Claude. `check` is the person's own "check now".
// `isNoStop`: the done gate judged the turn without a Stop hook, so nothing could be sent back.
// `score`: how much of the turn the person should still look at, 0 to 100, and `why`, its three strongest reasons; missing on notes from older versions.
export type Note = { kind: 'done' | 'check'; ok?: boolean; text: string; fix?: string; ref?: string; at?: number; isSent?: boolean; isNoStop?: true; score?: number; why?: string[] }

export type View = 'git' | 'shell' | 'mcp'

// `result` is `running` from the moment the call starts until it reports back; `error` holds its error text.
export type Call = { id?: string; at: number; who: string; view: View; what: string; label?: string; result: string; error?: string; agentId?: string }

// A system a call reaches; without a `name` the call does not say which. `source`: read from the call's text, or seen as a connection.
export type DestKind = 'db' | 'ssh' | 'net' | 'k8s' | 'web' | 'git' | 'mcp'
export type Destination = { kind: DestKind; name?: string; source: 'command' | 'observed' }

// Every tool call of the session, for the web view's waterfall; `ms` once it reported back.
// `to` is a SendMessage's recipient, as the call names it.
// `test`: the call ran tests, and how they ended. `git`: what it did in git, each once it is done. `kind`: what a call of another agent did, whose tool names the page does not know.
// `files`: the file a call reads or edits, or the ones a shell command of the main session changed, from the session's folder; absent where nothing says.
export type GitStep = 'commit' | 'push' | 'pr'
export type TraceCall = { id: string; at: number; who: string; tool: string; what: string; label?: string; ms?: number; isFailed?: boolean; isDenied?: boolean; isMemory?: boolean; error?: string; agentId?: string; to?: string; files?: string[]; test?: Pick<Check, 'result' | 'ran'>; git?: GitStep[]; dest?: Destination[]; kind?: 'read' | 'edit' | 'execute' }

export type CheckKind = 'test' | 'lint' | 'typecheck' | 'build'

// The last run of one kind of check: `unknown` when its exit status could not be read (a pipe, a denial).
// A test run also says where it ran (`dir`, relative to the project, absent at its root) and, when the summary said, how many tests ran and were skipped.
export type Check = { kind: CheckKind; command: string; who: string; at: number; result: 'running' | 'ok' | 'failed' | 'unknown'; dir?: string; ran?: number; skipped?: number; greenAt?: number }

// Files the session read and edited successfully; `editedAt` is the last successful edit, to tell stale checks.
// `editedTimes` says when each edited path last changed; missing in state from older versions.
export type Files = { read: string[]; edited: string[]; editedAt: number; editedTimes?: Record<string, number> }

// `model` is the one the caller ran on, when known.
export type LastCall = { tool: string; what: string; label?: string; who: string; model?: string; at: number }

// What the pane shows folded or in full.
// `dismissed` holds the keys of Needs attention items the person put away.
// `mode` is unused since the flow view was dropped; kept so older stores load.
// `isChangelogOpen` folds out a newer release's notes under the header.
// `isAgentsOpen` lists every running subagent once more than four run; `isClassic`, set by `v`, beats the `layout` option.
export type Layout = { isHistoryOpen: boolean; isPaneHidden?: boolean; isDetailed: boolean; stepActor?: Actor; dismissed?: string[]; mode?: 'radar' | 'flow'; isChangelogOpen?: boolean; isAgentsOpen?: boolean; isClassic?: boolean }

// What Claude handed to the pane for the person to send or cancel; kept in memory only.
export type FeedbackDraft = { type: string; text: string; details: string }

// One tool call by category and time, for the calls-per-minute rate.
export type Flow = { cat: string; at: number }

// `streak` counts the main loop's failed calls in a row this turn.
export type Stats = { errors: Record<string, number>; compactions: number; streak?: number; calls?: number }

// `epoch` moves on each clear and load; an answer to an older epoch is dropped.
export type Advisor = {
  isOn: boolean
  calls: number
  notes: Note[]
  epoch?: number
  // `budget` once the session's calls are used up; `unavailable` after the model failed to answer.
  state?: 'idle' | 'checking' | 'unavailable' | 'budget'
  // Why the last call got no answer: the API error and status, `aborted` or `empty-reply`; and when, for the backoff.
  why?: string
  unavailableAt?: number
  // Fable's own tokens, apart from the session's.
  tokensIn?: number
  tokensOut?: number
}

// A tool call that has started and not yet finished; `isAsking` while it waits for the person's approval.
// With a `taskId` it is a shell command that went to the background: the call returned and the process runs on.
export type Active = { id: string; who: string; model?: string; tool: string; what: string; label?: string; startedAt: number; isAsking?: boolean; agentId?: string; taskId?: string }

// The session's own task list (TaskCreate/TaskUpdate or TodoWrite), as the calls left it.
// `at` is when a call last changed it.
export type Task = { id: string; subject: string; activeForm?: string; status: 'pending' | 'in_progress' | 'completed'; at?: number }

// A skill or prompt command whose text the session loaded: how often, by whom last, and when.
export type SkillUse = { name: string; count: number; who: string; at: number }

// A project settings file with secrets in plain text: how many, whether git leaves the file out, and the first one masked.
export type Leak = { file: string; count: number; isIgnored: boolean; sample: string }

// Test files this turn edited, what the edits took out, and test runs that shrank, for a person to look at beside a passing run.
export type TestLine = { before?: string; after?: string }
export type TestEdit = { path: string; removed: number; skips: number; at: number; changed?: number; lines?: TestLine[] }
export type TestReview = { files: TestEdit[]; dropped: { command: string; ran: number; skipped: number; ranNow: number; skippedNow: number }[]; isGreen: boolean }

// One turn on the web view's clock; `isLive` while it still runs. `attention`: the done gate's last score for it, when it judged the turn.
export type WebTurn = { startedAt: number; wallMs: number; buckets: Record<string, number>; isLive?: boolean; isContinued?: boolean; prompt?: string; answer?: string; attention?: number; cachePct?: number; isCold?: boolean }

export type Actor = 'you' | 'model' | 'shell' | 'files' | 'web' | 'browser' | 'agents' | 'skills' | 'hooks' | 'mcp' | 'memory'
// One model request of the main loop; `ms` is set once its answer is in. With a `note` it is a moment that is no call: a hook's context, a memory file loaded, a typed command.
export type Step = { id: string; at: number; ms?: number; model: string; note?: { actor: Actor; label: string } }
export type StepState = 'running' | 'asking' | 'ok' | 'failed' | 'blocked'
// A row of the turn's step list: a call or a model request, `id` the call's or the step's. `count` is above 1 for folded repeats, `at` and `ms` then span them all; a running row has `ms` 0.
export type StepRow = { id: string; kind: 'call' | 'step'; state: StepState; actor: Actor; label: string; what?: string; at: number; ms: number; count: number }
// The row as the page gets it, with the actor's name in the session's language.
export type WebStep = Omit<StepRow, 'actor'> & { actor: string; actorId?: Actor }
// `scope`: the word for a finding about the machine or account, not this session; absent on a session finding.
export type WebFocus = { key: string; tag: string; text: string; isUrgent: boolean; scope?: string }

// What a session posts to the web view's server. The page draws from this alone; change `v` when a field changes meaning.
export type WebSnapshot = {
  v: 1
  // `slot`: the Kiro Crew chat a Kiro session belongs to, as Kiro Crew's address names it.
  // `place`: set by the server for a session it read from the snapshot folder, one in a VM or a container.
  session: { id: string; cwd: string; branch?: string; slot?: string; place?: 'sandbox' }
  now: number
  lang: string
  labels: Record<string, unknown>
  main: Main
  // The mod's version and commit, as in the pane's header. Absent from a session of an older version.
  build?: string
  // Absent from a session of an older version, which cannot take the page's request.
  isPaneOpen?: boolean
  // Asks for a GitHub star now and then. Absent when not asking.
  isStarShown?: boolean
  // `feedback: off`: the page asks for no GitHub star either.
  isFeedbackOff?: boolean
  focus: WebFocus[]
  // Absent on a session from an older version or another reader.
  steps?: WebStep[]
  // The list starts partway: older steps of the turn fell out of the history, or the list was cut for sending.
  isStepsCut?: boolean
  // `credits` only from a Kiro Crew chat on kiro-cli, which reports them in place of tokens and cost.
  // `compactPct`: the context against the auto-compact threshold, where one is known. `cache`: the prompt cache's lifetime, when it lapses, and what the next prompt pays for the context read from it (`readUsd`) or written again (`writeUsd`).
  usage: { ctxPct?: number; ctxTokens?: number; ctxWindow?: number; compactPct?: number; cache?: { ttl: '5m' | '1h'; expiresAt: number; readUsd?: number; writeUsd?: number }; rate: { kind: string; pct: number; resetsAt?: number }[]; usd: number; credits?: number }
  turns: WebTurn[]
  turnCount: number
  active: Active[]
  calls: Call[]
  // Absent from a session of an older version, like `isPaneOpen`.
  trace?: TraceCall[]
  // `dropped` is already in the session's language. Absent from a session of an older version.
  testReview?: { files: TestEdit[]; dropped: string[]; isGreen: boolean }
  agents: Card[]
  checks: Check[]
  files: Files
  log: LogLine[]
  tasks: Task[]
  // All but the first three are absent from a session of an older version.
  insights: Pick<Insights, 'slow' | 'big' | 'tokens'> & Partial<Pick<Insights, 'reads' | 'edits' | 'sizes' | 'breakdown' | 'mcpTokens' | 'memoryTokens' | 'session' | 'sessionWall' | 'askedAll'>>
  // The last done gate result. Absent from a session of an older version.
  gate?: { ok: boolean; text: string; isSent: boolean; at: number; score?: number; why?: string[] } | null
  learned: { bench: BenchRow[] }
}

// A web view Claude writes to `~/.claude/agentmon-live/views/<name>.json`: the page draws it from its own catalog only. Pointers are JSON pointers into `WebSnapshot`.
export type ViewPanel = 'Instruments' | 'Flow' | 'Destinations' | 'Waterfall' | 'TurnClock' | 'Events' | 'Running' | 'Steps' | 'Calls' | 'Insights' | 'Checks' | 'Tasks' | 'Agents' | 'Files' | 'Log'
export type ViewFormat = 'usd' | 'count' | 'dur' | 'pct' | 'time'
export type ViewAgg = 'sum' | 'avg' | 'min' | 'max' | 'count'
// One test on a row's field; all of a block's tests must hold.
export type ViewTest = { field: string; is?: string | number | boolean; not?: string | number | boolean; above?: number; below?: number }
// The rows a block reads: a list, or a record as `{ key, value }` rows. `group` makes one row per value, with `/key` and `/count`.
export type ViewQuery = { rows: string; where?: ViewTest[]; group?: string; sort?: string; desc?: boolean; max?: number }
export type ViewColumn = { label: string; field?: string; agg?: ViewAgg; format?: ViewFormat }
// From these values on, the number shows as a warning or as bad.
export type ViewLevels = { warnAt?: number; badAt?: number }
export type ViewBlock =
  | { panel: ViewPanel }
  | { type: 'Row' | 'Column'; children: ViewBlock[] }
  | { type: 'Card'; title?: string; children: ViewBlock[] }
  | { type: 'Text'; text: string }
  | ({ type: 'Stat'; label: string; value: string; field?: string; agg?: ViewAgg; where?: ViewTest[]; format?: ViewFormat; foot?: string } & ViewLevels)
  | { type: 'List'; label: string; items: string; field?: string; max?: number }
  | { type: 'Sparkline'; label: string; points: string; field?: string; format?: ViewFormat }
  | ({ type: 'Table'; label: string; columns: ViewColumn[] } & ViewQuery)
  | ({ type: 'Bars'; label: string; name?: string; value?: string; agg?: ViewAgg; format?: ViewFormat } & ViewQuery)
  | ({ type: 'Gauge' | 'Meter'; label: string; value: string; max?: number; format?: ViewFormat } & ViewLevels)
export type ViewSection = { id: string; label?: string; hidden?: boolean; blocks?: ViewBlock[] }
// What the page left out of a view file, or a pointer that finds nothing in the session (`empty`); `at` is the place in the file.
export type ViewNote = { at: string; kind: 'block' | 'panel' | 'pointer' | 'colour' | 'section' | 'limit' | 'empty'; detail?: string }
export type WebView = { title?: string; theme?: { light?: Record<string, string>; dark?: Record<string, string> }; sections: ViewSection[]; notes?: ViewNote[] }
// What the server sends as `views`: each file, or why it could not be read, then the views that come with the mod (`isShipped`), and the one chosen from chat.
export type ViewList = { views: { name: string; view?: unknown; error?: string; isShipped?: boolean }[]; active: string }

declare module 'claude-code' {
  interface McpToolInputs {
    'mcp__agentmon-live__feedback': { type: string; text: string; details?: string }
  }
  interface PluginState {
    'agentmon-live': {
      main: Main
      tools: Record<string, number>
      agents: Card[]
      log: LogLine[]
      advisor: Advisor
      stats: Stats
      calls: Call[]
      testReview: TestReview
      trace: TraceCall[]
      steps: Step[]
      turns: WebTurn[]
      view: View
      active: Active[]
      checks: Check[]
      files: Files
      lastCall: LastCall | null
      layout: Layout
      tasks: Task[]
      skills: SkillUse[]
      flow: Flow[]
      insights: Insights
      learned: Learned
    }
  }
}
