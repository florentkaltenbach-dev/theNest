# ADR-002: Nest skill delivery

> **Status:** accepted 2026-05-21 for Claude Code; other scaffolds pending verification.
> **Amended:** 2026-07-16 — canonical layout extended with a one-level `flavors/` namespace. See [Amendment 1](#amendment-1-2026-07-16--flavors-namespace).
> **Scope note:** this ADR covers skill *delivery* only — how a `SKILL.md` reaches a scaffold. What a flavor's dispatched helper may *do* (permission model, checkpoint/trace) and how its data is bounded (subagent boundary, per-domain ledger) live in [ADR-003](ADR-003-flavor-execution-contract.md).
> **Context:** AI-45. C5-C8 need a concrete way for Nest-owned skills to reach diverse agent scaffolds without resurrecting the cancelled chat router.

## Decision

Canonical skills live in:

```text
/opt/nest/skills/<name>/SKILL.md
```

> Amended 2026-07-16: domain flavors additionally live at `/opt/nest/skills/flavors/<name>/SKILL.md`.

The canonical schema is Claude-style:

- `name` frontmatter field, required
- `description` frontmatter field, required and written as the trigger contract
- Markdown body with executable instructions
- Optional bundled files beside `SKILL.md` as needed

Claude Code receives Nest skills through a local wrapper plugin:

```text
integrations/claude/marketplace/
  .claude-plugin/marketplace.json
  plugins/nest-skills/
    .claude-plugin/plugin.json
    skills/<name> -> /opt/nest/skills/<name>
```

`scripts/apply-skills.py` keeps the wrapper's `skills/` entries symlinked to the canonical skill directories and validates the plugin with Claude Code.

## Why A Wrapper

A direct symlink into `~/.claude/skills` works, but it mixes Nest-owned delivery with ad-hoc user skills. The wrapper plugin gives Claude Code a named inventory (`nest-skills`) while preserving a single canonical source in `/opt/nest/skills`.

Generated copies are deferred. They are only for runtimes that cannot follow symlinks or require scaffold-specific packaging. Copies need drift checks, headers, and cleanup rules; symlinks avoid that cost for Claude Code.

## Verified Behavior

Verified locally on Claude Code `2.1.146`:

- Claude scans `/home/claude/.claude/skills` for direct user skills.
- Claude plugin skills use `skills/<name>/SKILL.md`.
- Required skill frontmatter is `name` and `description`.
- `claude plugin validate` follows a symlinked skill directory.
- Launching with `--plugin-dir <wrapper>` loaded `nest-skills:server-overview`.
- A local marketplace can be added from disk and `nest-skills@nest-local` installs at user scope.

## Scaffold Positions

Claude Code: accepted. Use the wrapper plugin above.

Codex CLI: pending verification. It has a `~/.codex/skills/` tree, but compatibility with Claude-style frontmatter and symlinked directories must be tested before delivery is promised.

OpenClaw: pending verification. OpenClaw currently exposes a plugin catalog, not arbitrary user-written SKILL.md directories as a first-class delivery surface. Wrap only if its catalog can preserve canonical-skill semantics cleanly.

Hermes: deferred until its skill mechanism is known.

## Apply

Refresh wrapper links and validate:

```sh
scripts/apply-skills.py
```

Install for Claude Code user sessions:

```sh
scripts/apply-skills.py --install-claude
```

## Consequences

- C5 can now exercise `server-overview` through Claude Code without waiting on a Nest-wide dispatcher.
- C6-C8 should use the same canonical skill schema once specified.
- Any future scaffold delivery must either symlink to `/opt/nest/skills/<name>` or document why it needs generated copies.

## Amendment 1 (2026-07-16) — `flavors/` namespace

> **Status:** accepted. Amends the canonical-layout clause above; the wrapper-plugin
> and symlink decisions are unchanged.

### What changed

Domain flavors (`nest`, with `stoneshop` and `server-ops` anticipated) are skills that
carry a `preset.json` and an escalation ladder rather than a single capability. They live
one level down:

```text
/opt/nest/skills/flavors/<name>/SKILL.md
```

`skill_dirs()` in `scripts/apply-skills.py` previously returned only direct children of
`skills/` containing a `SKILL.md`, so `skills/flavors/nest/` was **silently skipped** —
no error, no symlink, the skill never reached Claude Code. `apply-skills.py` now recurses
exactly one level into each directory named in `NAMESPACE_DIRS` (currently `("flavors",)`).

### Why a namespace rather than flattening

Flattening flavors into `skills/<name>/` was the alternative and would have needed no code
change. Rejected by the user: flavors are a distinct *kind* of skill and the namespace now
has real members. Keeping it preserves the paths SKILL.md and the ledger were authored
against.

### Delivery details

- The namespace container is **never delivered as a skill**. It holds no `SKILL.md`, and
  the recursion links only its children.
- Flavors are linked under their **bare name** (`nest`, not `flavor-nest`) so the delivered
  skill name matches the `name:` frontmatter — `nest-skills:nest`. A prefixed link name would
  desync the two.
- The link's own depth is unchanged; only the target tail lengthens, to
  `../../../../../../skills/flavors/<name>`. The target is now derived via
  `target.relative_to(SKILLS_DIR)` rather than assuming a flat layout.
- Bare-name linking means `skills/flavors/<x>` and `skills/<x>` would collide. `link_names()`
  raises on collision rather than letting one silently overwrite the other. Recursion is one
  level only and opt-in per directory name; it is not a general tree walk.

### Verified 2026-07-16 (by execution, on this box)

- `scripts/apply-skills.py` → `Synced 6 Claude skill link(s). Updated links: nest`; `claude
  plugin validate` → `✔ Validation passed`.
- `skills/nest` resolves to `/opt/nest/skills/flavors/nest`; both flavor scripts run correctly
  *through* the marketplace symlink from an unrelated cwd.
- Guards re-tested after the change: name collision fails loudly (exit 1); a namespace child
  without `SKILL.md` is skipped, not crashed on; the cleanup loop removes a stale link while
  leaving the six real ones; `Refusing to remove non-symlink directory` still fires; a second
  run is idempotent.

### Consequence

Any future nested namespace must be added to `NAMESPACE_DIRS` explicitly and documented here.
The "symlink to canonical, or justify copies" rule from the original decision still stands.
