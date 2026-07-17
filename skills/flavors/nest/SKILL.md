---
name: nest
description: >
  Develop, extend, and experiment on the Nest itself (/opt/nest — hub, agent,
  scripts, appendage contracts, skills, client). Use this skill WHENEVER the
  user wants to build, refactor, debug, or experiment with nest code, hub
  routes, appendage contracts, skills, ADRs, the roadmap, or says things like
  "add an endpoint", "fix the hub", "new appendage", "try an idea on the
  nest", or references any file under /opt/nest. This is the full-dev domain:
  it decides whether a script answers, Claw reasons inline, or a coding helper
  is dispatched into the nest tree. Do NOT hand-edit nest source without
  consulting this skill first.
---

# nest flavor

The nest is the dev-experimentation domain: the helper gets real freedom here
(Nest.md security rule 7 — unrestricted filesystem access to the source tree,
no approval gates on code changes). The escalation ladder still applies, not
to restrict the helper, but to keep Claw from burning tokens on what a script
already knows and to keep every change *recorded and revertible*.

## Escalation ladder

### Level 0 — Scripts (zero reasoning on data collection)

| Question shape | Source | Example |
|---|---|---|
| Repo state, recent work, dirty files | `scripts/nest-context.sh` | `echo '{}' \| scripts/nest-context.sh` |
| What routes/wiring exist | hub self-knowledge API | `GET /api/nest/surface`, `GET /api/nest/wiring` |
| Token/quota situation | hub observability | `GET /api/observability/tokens` |
| Domain memory (quirks, past decisions) | `scripts/nest-note.sh` | `echo '{"action":"read"}' \| scripts/nest-note.sh` |
| Restore points / what a run changed | `scripts/nest-checkpoint.sh` | `echo '{"action":"list"}' \| scripts/nest-checkpoint.sh` |

Never re-derive what these already answer. "What did we do recently?" is
`nest-context.sh` (git log + WORKLIST head), not a reasoning task.

### Level 1 — Interpret inline

Design discussion, reviewing script output, triaging an error, deciding
*whether* something should be built: Claw handles it directly. Before
proposing architecture, check the ledger and the ADR index — recorded
decisions (e.g. ADR-002 canonical skills, the 2026-05-21 router cancellation)
override fresh brainstorming. Molt over rebuild.

### Level 2 — Dispatch a coding helper

For actual code changes, dispatch through the script. Do **not** hand-roll a
`claude -p` invocation: the permission model, the checkpoint, the verify gate
and the trace all live in `nest-dispatch.sh`, and a hand-written command
silently skips every one of them.

```bash
echo '{"task": "add a /api/foo route that ...", "label": "AI-123"}' \
  | /opt/nest/skills/flavors/nest/scripts/nest-dispatch.sh
```

Add `"dryRun": true` to see the exact argv and get a checkpoint without
running a helper.

What the script does, in order:

1. **Checkpoint** — snapshots the worktree to `refs/nest-checkpoints/<id>`
   without touching the tree or index, so any run is cheaply revertible.
   Reversibility is the safety net in this domain; the prompt never was.
2. **Dispatch** — runs the helper with the permission flag from
   `preset.json`'s `helper.permissionMode` (`bypass` →
   `--dangerously-skip-permissions`). Headless workers are asynchronous and a
   permission prompt is synchronous — a gate with nobody home is just a
   denial with extra steps. See ADR-003.
3. **Verify** — runs `helper.verify` from `preset.json`, fail-closed.
4. **Trace** — writes a ledger `action` note and returns a JSON trace:
   what changed, `sensitiveTouched`, and the `restore` command. The trace
   lives under gitignored `data/`, so reverting the work never erases the
   record of it.

Engine choice: prefer whichever flat-rate sub has the most idle quota per
`GET /api/observability/tokens` (two-sided efficiency — don't leave paid
capacity unused). Claude Code is the default for nest work; Codex is the
fallback per `preset.json`.

Rules for dispatch:
1. The ledger quirks are passed into the prompt by the script. Add the
   relevant ADR titles to your `task` string yourself.
2. The verify gate runs automatically — read its result, don't re-run it.
3. Experimentation is welcome, but every experiment ends with a ledger note.
   The dispatch trace writes one automatically; add a `quirk` note by hand if
   the run taught you something durable. No silent dead ends.
4. Claw summarizes the diff for the user; deploy/restart of the hub is
   announced, not asked (rule 7 domain).
5. If the trace reports `humanReview: true`, a `helper.sensitivePaths` entry
   (`secrets.js`, `config.env`, `auth`) was touched. There is no pre-approval
   gate under `permissionMode: bypass` — surface those paths to the human in
   your summary, with the `restore` command.

### Reverting a run

```bash
echo '{"action":"restore","id":"<checkpoint-id>"}' | scripts/nest-checkpoint.sh   # dry-run plan
echo '{"action":"restore","id":"<checkpoint-id>","confirm":true}' | scripts/nest-checkpoint.sh
```

A checkpoint covers **version-controllable content only**: tracked
modifications plus untracked non-ignored files. Ignored files (`config.env`,
`data/`) are deliberately not captured — writing `config.env` into git objects
would embed secrets in `.git`. Changes to them are *reported* by `diff`
(via content hash) but cannot be reverted; `revertible: false` says so.

Capture follows `.gitignore`, which is not the same as "excludes secrets":
the rule is `config.env*` (plus `!config.env.example`), so any secret file no
rule covers -- a stray dump, an `.env` under another name -- is un-ignored and
*would* be captured into git objects. The rule was broadened 2026-07-16 after
two un-ignored `config.env.bak.*` files were found and deleted; the class of
mistake remains. See ADR-003.

## Hard rules

- Task scripts write only under `/opt/nest/data/` (existing contract).
- Never commit secrets; `config.env` stays gitignored.
- **`WORKLIST.md` is frozen** (2026-05-21) — do not append to it. Active task
  state lives in Linear (team `AI`); durable domain memory lives in the ledger.
- If a Level 0 script exits non-zero, report stderr verbatim, retry once max.
