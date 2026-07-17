# Decision: what `allowedTools` means for the nest flavor — RESOLVED

> **Status:** RESOLVED 2026-07-16 by the human. Implemented the same day.
> **Outcome:** bypass + checkpoint + trace. `allowedTools` is gone; `helper.permissionMode` replaces it.
> **Scope:** `/opt/nest/skills/flavors/nest/`. Nest-only. No other host or domain.
>
> **Naming caution for future readers:** the handoff brief called the chosen path
> "Option A"; this document's original lettering called the same path **Option B**
> (`--dangerously-skip-permissions`). They are the same decision. What was chosen is
> *bypass*. The original document's "Option A" (a narrow `--allowedTools` list) was
> **not** chosen. The options are restated below under names, not letters.

## The problem (as raised)

`preset.json` declared `"allowedTools": "unrestricted"`, but **nothing consumed it**. The
Level 2 template in `SKILL.md` dispatched a bare `claude -p "$TASK ..."` and never passed
`--allowedTools`. Verified by execution 2026-07-16:

- `grep -c allowedTools SKILL.md` → **0**. The field was decorative.
- A dispatched helper therefore ran with **default permission prompts**.
- `jq -r '.helper.allowedTools | join(",")'` → `jq: error ... Cannot iterate over string
  ("unrestricted")`, exit 5. The value was a JSON **string**, not an array.

So the flavor advertised an unrestricted posture it did not deliver, in exactly the case it
exists for: a headless `claude -p` helper that meets a permission prompt with no human
attached either stalls or silently under-delivers.

## The decision

**Bypass**, paired with **checkpoint** and **trace**. The human's reasoning, recorded because
it is the load-bearing part:

> A permission gate is a **synchronous** mechanism. These helpers are **asynchronous**
> workers. A gate with nobody home is a denial with extra steps — it does not make the run
> safer, it makes it fail confusingly. **Reversibility is the actual safety net; the prompt
> never was.**

This is the coherent reading of `Nest.md` rule 7 (verbatim, line 763, re-checked 2026-07-16):

> Claude Code operates with unrestricted filesystem access, including the Nest source tree.
> No approval gates on code modifications.

The counter-argument this document originally raised — that rule 7 grants *filesystem*
latitude while the flag bypasses *all* checks including network egress — was put to the human
and answered: the domain's inputs are self-authored (git log, WORKLIST, its own ledger), and
the perimeter was verified by external testing (ufw default-denies incoming; only 22/80/443
open (+8501 from 10.0.0.1); the six containers publishing to `0.0.0.0`/`[::]` with an empty
DOCKER-USER chain were probed from an external machine over nest's public IPv6 and are
unreachable, while port 22 answers over the same path — proving the test valid rather than a
false negative). **Do not "fix" the firewall on the strength of the `docker ps` output alone.**

### Options as they were framed

- **Narrow allowlist** (`--allowedTools` with an explicit array) — rejected. `Bash` has to be
  in the list for the helper to be useful, so it buys far less isolation than it appears to,
  while still leaving a prompt in an unattended path.
- **Bypass** (`--dangerously-skip-permissions`) — **chosen.** Matches the declared posture and
  rule 7's plain reading; the only option that actually works unattended.
- **Drop the field / attended-only** — rejected. Costs the unattended-dispatch property the
  flavor exists for.

## What was implemented

| Field | Before | After |
|---|---|---|
| `helper.allowedTools` | `"unrestricted"`, consumed by nothing | **deleted** |
| `helper.allowedToolsNote` | explained the gap | **deleted** (gap closed) |
| `helper.permissionMode` | — | `"bypass"`, consumed by `scripts/nest-dispatch.sh` |
| `confirmBeforeApply` | declared, never read, promised a gate | renamed `helper.sensitivePaths`, consumed by `nest-checkpoint.sh diff` |
| `helper.writeScope` | `"/opt/nest"`, duplicate of `repo.path` | **deleted** |

The permission flag lives in **`scripts/nest-dispatch.sh`**, not in a SKILL.md code block. A
markdown template is only applied if the model copies it correctly — which is precisely how
`allowedTools` became decorative. `nest-dispatch.sh` maps `permissionMode` → flag and **fails
closed** on an unknown or missing value; it never silently defaults to bypass.

Dispatch is now: **checkpoint → helper (with flag) → verify → trace**. See ADR-003
(Flavor execution contract) for the checkpoint mechanism and the compartmentalization rule.

## `confirmBeforeApply` — resolved by renaming, not by inventing a gate

Under bypass there is no pre-approval gate, so a field named `confirmBeforeApply` was a
promise the system could not keep. It is now `helper.sensitivePaths`: the dispatcher inspects
what the helper changed and surfaces matches to the human **after the fact**, as
`sensitiveTouched` + `humanReview: true` in the trace, alongside the `restore` command. That
is an async feedback loop, which is what an async worker can actually support.

Two honest caveats, both verified by execution:

- **`config.env` is gitignored, so it can never appear in a tree diff.** A purely diff-based
  consumer would have silently missed the single most sensitive path in the list. It is
  tracked by **content hash** instead, and reported as `revertible: false` — detectable, not
  revertible.
- **Substring matching over-flags.** `auth` matches `docs/C2-oauth-guide.md`. Accepted: the
  output is advisory, and over-flagging is the fail-safe direction.
