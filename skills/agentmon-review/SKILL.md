---
name: agentmon-review
description: Write or update the project review that AgentMon Live's web page shows, when the user asks, such as "write the project review", "turn this month's history into a story", "update the review for December". Use for any request to tell the story of what a project built from its git history.
---

# AgentMon Live project review

The web page's **Review** button (or `/agentmon review`) lists a project's merged PRs and commits month by month, from its git history. A review file turns that list into a story: a few chapters, each citing the commits or PRs behind it. You write the file; the page draws it next to the list and drops anything it cannot trace.

## 1 · Read the history

Run, in the project's folder:

```sh
node <plugin root>/server/review-check.mjs index
```

It prints JSON: `file` (where the review goes), `repo`, `ref`, `sha`, and `entries`, newest first. Each entry has `sha` (short), `at` (committer date in its own offset), `title`, and when known `pr`, `tag` (the first release that has it), `released` (tags on that commit), `isRoutine` (version bumps, base-branch merges), `isRevert`.

Read the PR descriptions or diffs you need with `git show` or `gh pr view` to understand what a change did. Do not guess from the title alone when it is vague.

## 2 · Write the file

Write `file` from the index (`~/.claude/agentmon-live/reviews/<repo id>.json`), at most 64 KB:

```json
{
  "title": "How a check on Claude's work grew into a dashboard for three agents",
  "lead": "Two or three sentences on what changed across the whole period.",
  "chapters": [
    {
      "title": "A passing test needed a timestamp",
      "body": "What problem developers had, what changed, and why it mattered. Plain prose, one or two short paragraphs.",
      "achieved": "One sentence: what someone can do now that they could not before.",
      "evidence": ["#20", "d0cc684"]
    }
  ],
  "next": "The open question the history cannot answer, such as whether users installed it."
}
```

- `evidence` lists PR numbers (`"#20"`) or commit shas (7 characters or more) from the index. A chapter with no evidence the index holds is left out. Cite the changes the chapter's claims rest on, not every commit of the month.
- The page shows a chapter under every month one of its changes landed in, so keep a chapter to one stretch of work; chapters run oldest first.
- Limits: 24 chapters, 40 evidence items each; `title` 200 characters, `body` 2000, `achieved` 300, `lead` 1200, `next` 600. Text only: no HTML or Markdown, line breaks are kept.

## Rules for what you write

- Every sentence must be supported by the cited changes. Say what the code does now, not how much it is used: a tag shows a change is in the codebase, never that it was deployed, installed or helped anyone. Put that kind of question in `next`.
- No names of people, no claims about who or which agent did the work, no productivity numbers.
- Write for a developer who did not follow the project: the problem first, then the change. Use the user's language if they write in one other than English.

## 3 · Check it

```sh
node <plugin root>/server/review-check.mjs check
```

It prints `ok: <n> chapters`, or one line for each thing the page will leave out. Fix the file until it says `ok`. The page shows the same lines under **Left out of the review file**. An open Review page picks up the file the next time the project is chosen or the page is reloaded.

To update a review, read the file first and keep the chapters the user did not ask to change. To remove it, delete the file.
