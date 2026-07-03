# Kanban Build Checklist — Nest Hub Integration (native systemd, no container)

Handoff spec for Nest local agents. Work the phases in order; each phase has a
**GATE** — do not start the next phase until the gate's verify commands pass.
Scope explicitly excluded: Linear migration, drag-and-drop UI, git-commit-per-mutation,
multi-board UI, Obsidian write-path (viewer only).

Architecture decisions (already made — do not relitigate):
- Native systemd service `nest-kanban`, single Node file, binds `127.0.0.1:3100`, **no auth logic of its own**.
- Hub proxies `/api/kanban/*` → `127.0.0.1:3100` **behind existing authMiddleware**. Same pattern as the OpenClaw proxy, minus WebSocket.
- State = one markdown file in Obsidian Kanban format. The hub API is the only writer.
- Card identity = trailing Obsidian block ID (`^xxxxxx`). Never address cards by line position.

---

## Phase 0 — Seed data (manual fixture, no code)

- [ ] 0.1 Create dir `/opt/nest/data/kanban/` owned by `claude:claude`.
- [ ] 0.2 Create `/opt/nest/data/kanban/board.md` by hand, exactly this shape:

```markdown
---
kanban-plugin: board
---

## Backlog

- [ ] Example card with tag #nest and due @{2026-07-10} ^a1b2c3
- [ ] Card with subtasks ^d4e5f6
	- [ ] first subtask
	- [ ] second subtask

## In Progress

- [ ] Something being worked ^g7h8i9

## Done

- [x] Something finished ^j0k1l2

%% kanban:settings
```
{"kanban-plugin":"board"}
```
%%
```

  Notes: subtask indent is a TAB (matches Obsidian plugin output). Block IDs are
  6 lowercase alphanumerics, space before `^`.
- [ ] 0.3 Copy this file verbatim to `/opt/nest/kanban/test/fixture.md` — it is the
  frozen parser test fixture. The live file may drift; the fixture must not.
- [ ] 0.4 **Verify (human, once):** file opens as a rendered board in Obsidian with the
  Kanban plugin. If it renders as plain markdown, fix frontmatter before proceeding.

**GATE 0:** fixture committed to repo under `/opt/nest/kanban/test/fixture.md`.

---

## Phase 1 — Parser + serializer (the only risky component)

Location: `/opt/nest/kanban/lib/board.js`. Target ≈80 lines. Line-based, **not** an AST.

- [ ] 1.1 `parse(text)` returns:
  ```js
  {
    preamble: string,          // everything before first "## " line, verbatim
    columns: [ { name, cards: [
      { id,                    // "a1b2c3" (without ^), null if line has none
        text,                  // card text with id stripped, tags/due left in
        done,                  // boolean from [x]
        tags: [..],            // parsed from #tag tokens (informational)
        due,                   // "YYYY-MM-DD" | null, from @{...}
        subtaskLines: [..],    // raw indented lines, verbatim
        raw }                  // the exact original card line
    ] } ],
    postamble: string          // everything after last card block, verbatim
                               // (settings blob, archive section, trailing blank lines)
  }
  ```
- [ ] 1.2 Parsing rules:
  - Column = line starting `## `. Column order = document order.
  - Card = top-level line matching `/^- \[( |x)\] /`. One card = one line.
  - Subtask = indented checkbox line following a card; attach to that card verbatim.
  - Any unrecognized line inside a column region (blank lines, comments) → preserve
    in position (simplest: attach to previous card's `subtaskLines` or a column-level
    `otherLines`; pick one, document it in a comment, apply consistently).
  - Block ID = trailing ` ^([a-z0-9]{6})$` on the card line.
- [ ] 1.3 `serialize(board)` — reassemble from `raw`/verbatim parts when a card is
  untouched; regenerate the line only for mutated cards. Regenerated line format:
  `- [ ] {text} ^{id}` (done → `[x]`). Tags and due stay embedded in `text`.
- [ ] 1.4 `newId(existingIds)` — 6 chars base36, collision-checked against the board.
- [ ] 1.5 Mutation helpers (pure functions on the parsed object):
  `addCard(board, column, text)`, `moveCard(board, id, column, position)`,
  `editCard(board, id, {text?, done?})`, `deleteCard(board, id)`.
  All throw on unknown id / unknown column — never silently no-op.
- [ ] 1.6 Tests in `/opt/nest/kanban/test/board.test.js` (node:test, no framework):
  - **T1 round-trip identity:** `serialize(parse(fixture)) === fixture` **byte-for-byte**.
  - **T2 mutation stability:** after `addCard` + `moveCard` + `editCard`,
    `parse(serialize(x))` deep-equals `x`.
  - **T3 opaque preservation:** mutate one card; frontmatter and `%% kanban:settings %%`
    blob byte-identical in output.
  - **T4 subtask adhesion:** move a card with subtasks; subtask lines travel with it,
    order intact.
  - **T5 id discipline:** `addCard` assigns a fresh non-colliding id; `moveCard` with
    unknown id throws.

**GATE 1:** `node --test /opt/nest/kanban/test/` → all pass. T1 failing = stop, fix,
do not proceed. A parser that almost round-trips corrupts the settings blob silently.

---

## Phase 2 — Service process

Location: `/opt/nest/kanban/server.js`. Target ≈150 lines. `node:http`, zero deps.

- [ ] 2.1 Bind `127.0.0.1:3100` (host from `KANBAN_HOST` env, default `127.0.0.1`;
  port from `KANBAN_PORT`, default `3100`). **Never bind 0.0.0.0.**
- [ ] 2.2 Board file path from `KANBAN_BOARD` env, default `/opt/nest/data/kanban/board.md`.
- [ ] 2.3 Routes (JSON in/out, no auth — hub is the only caller):
  - `GET /health` → `{ok:true}` (for hub watchdog + curl checks)
  - `GET /board` → parsed board JSON
  - `GET /raw` → `text/markdown`, file verbatim (future Obsidian-viewer sync)
  - `POST /cards` body `{column, text}` → 201 + created card (with generated id)
  - `PATCH /cards/:id` body `{column?, position?, text?, done?}` → updated card
  - `DELETE /cards/:id` → `{ok:true}`
  - Unknown id/column → 404 with `{error}`; malformed body → 400.
- [ ] 2.4 Write discipline:
  - Read file fresh on every request (no in-memory cache — correctness over µs).
  - All mutations serialized through one promise chain (single `let queue = Promise.resolve()`
    that each handler chains onto). This is the entire concurrency model.
  - Atomic write: write to `board.md.tmp` in same dir, `fs.rename` over `board.md`.
- [ ] 2.5 Every mutation handler wrapped so a throw returns 500 and **does not** crash
  the process; parse failure of the board file returns 503 `{error:"board unparseable"}`
  and never writes.
- [ ] 2.6 **Verify:**
  ```bash
  node /opt/nest/kanban/server.js &
  curl -s 127.0.0.1:3100/health                          # {"ok":true}
  curl -s 127.0.0.1:3100/board | jq '.columns | length'  # 3
  curl -s -X POST 127.0.0.1:3100/cards -d '{"column":"Backlog","text":"agent smoke #test"}' \
       -H 'content-type: application/json' | jq .id
  grep 'agent smoke' /opt/nest/data/kanban/board.md      # line present, has ^id
  node --test /opt/nest/kanban/test/                     # still green after live file changed
  ```

**GATE 2:** all curl checks pass; `board.md` opens clean in Obsidian after the POST.

---

## Phase 3 — systemd unit

- [ ] 3.1 Create `/opt/nest/kanban/nest-kanban.service` **in the repo**:
  ```ini
  [Unit]
  Description=Nest Kanban
  After=network-online.target

  [Service]
  Type=simple
  User=claude
  Group=claude
  WorkingDirectory=/opt/nest/kanban
  ExecStart=/usr/bin/node /opt/nest/kanban/server.js
  Restart=on-failure
  RestartSec=2
  NoNewPrivileges=yes
  ProtectSystem=strict
  ProtectHome=read-only
  ReadWritePaths=/opt/nest/data/kanban
  MemoryMax=64M
  StandardOutput=journal
  StandardError=journal

  [Install]
  WantedBy=multi-user.target
  ```
- [ ] 3.2 Install + enable **in the same commit** that adds `server.js`
  (`sudo cp … /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now nest-kanban`).
  This rule exists because of the 20-days-on-nohup incident. Unit file in repo =
  source of truth; entrypoint change ⇒ unit reinstall, same commit.
- [ ] 3.3 **Verify:**
  ```bash
  systemctl status nest-kanban --no-pager        # active (running)
  curl -s 127.0.0.1:3100/health                  # {"ok":true}
  sudo systemctl kill nest-kanban && sleep 3
  systemctl is-active nest-kanban                # active (auto-restarted)
  # sandbox check — write outside ReadWritePaths must fail:
  sudo -u claude systemd-run --wait -p ProtectSystem=strict -p ReadWritePaths=/opt/nest/data/kanban \
    touch /opt/nest/kanban/should-fail 2>&1 | grep -i 'read-only\|denied' || echo CHECK-MANUALLY
  ```

**GATE 3:** survives kill+auto-restart; hub (`nest-hub`) untouched throughout.

---

## Phase 4 — Hub proxy route

- [ ] 4.1 New module `hub/src/routes/kanban.js`: register `ALL /kanban/*` under the
  `/api` prefix, forwarding method/body/query to `http://127.0.0.1:3100/{*}`,
  streaming the response back. Copy the proxy shape from `registerOpenClawProxy`
  but plain HTTP only — no WebSocket upgrade path needed.
- [ ] 4.2 Register `kanbanRoutes(api)` in `hub/src/index.js` beside the other route modules.
- [ ] 4.3 **Guard:** confirm no `/api/kanban` entry is added to `PUBLIC_PREFIXES` —
  and add a code comment on `PUBLIC_PREFIXES` saying kanban must never go in it.
- [ ] 4.4 Upstream-down behavior: if `127.0.0.1:3100` refuses, respond 503
  `{error:"kanban service down"}` — do not throw into the hub.
- [ ] 4.5 Restart hub (`sudo systemctl restart nest-hub`), check
  `journalctl -u nest-hub -n 5` for the "Hub listening" line.
- [ ] 4.6 **Verify:**
  ```bash
  curl -s localhost:3000/api/routes | jq '.routes[] | select(.url | contains("kanban"))'  # present
  curl -s -o /dev/null -w '%{http_code}' https://<hub-domain>/api/kanban/board            # 401
  curl -s -H "Authorization: Bearer $NEST_TOKEN" https://<hub-domain>/api/kanban/board | jq '.columns|length'  # 3
  sudo systemctl stop nest-kanban
  curl -s -H "Authorization: Bearer $NEST_TOKEN" -o /dev/null -w '%{http_code}' \
       https://<hub-domain>/api/kanban/board                                              # 503, hub alive
  sudo systemctl start nest-kanban
  ```

**GATE 4:** 401 bare / 200 with token / 503 with service down and hub unaffected.

---## Phase 5 — Web page

- [ ] 5.1 One self-contained `hub/static/kanban.html` — handwritten CSS, no framework,
  matches existing pages. Follows system light/dark like the rest of the client.
- [ ] 5.2 Behavior: fetch `/api/kanban/board` (cookie auth rides along, same as other
  pages); render columns as flex row; per card: text, tags, due, done-checkbox,
  `←` `→` move buttons. Buttons/checkbox → `PATCH /api/kanban/cards/:id`, then re-fetch.
  Add-card: one text input per column + POST.
- [ ] 5.3 **No drag-and-drop.** Deliberate v1 refusal — buttons produce the identical
  mutation set. Do not add a dnd library.
- [ ] 5.4 Add row to HUB.md page table: `| /kanban | kanban.html | Kanban | Plan | yes |`
  (auth **yes**). Restart hub; confirm journal page count matches HUB.md row count.
- [ ] 5.5 **Verify:** logged-out browser → `/kanban` redirects/denies; logged-in →
  board renders; move a card on phone → `grep` the board file shows the card under
  the new `##` heading; file still opens clean in Obsidian.

**GATE 5:** phone round-trip (view → move → file changed → Obsidian renders).

---

## Phase 6 — MCP wrapper (laptop Claude Code)

- [ ] 6.1 Mint token: `POST /api/auth/tokens` `{name:"kanban-laptop"}` → store raw
  token laptop-side as `NEST_KANBAN_TOKEN` env. Token appears in `/tokens` page list.
- [ ] 6.2 Script `scripts/run-kanban-mcp.sh` + small stdio MCP server (mirror the
  `run-linear-mcp.sh` wrapper pattern). Tools:
  `list_cards` (optional column filter), `create_card {column,text}`,
  `move_card {id,column,position?}`, `complete_card {id}`, `edit_card {id,text}`.
  Each = one fetch to `https://<hub-domain>/api/kanban/...` with
  `Authorization: Bearer $NEST_KANBAN_TOKEN`.
- [ ] 6.3 Register in laptop Claude Code MCP config (same slot style Linear occupied).
- [ ] 6.4 **Verify:** from laptop Claude Code: `list_cards` shows board;
  `move_card` a card; refresh `/kanban` on phone — move visible.

**GATE 6:** cross-device round-trip laptop → server → phone.

---

## Phase 7 — OpenClaw skill

- [ ] 7.1 `/opt/nest/skills/kanban/SKILL.md` — triggers: "show the board",
  "add a card …", "move … to done/in progress/backlog". Handler calls
  `http://127.0.0.1:3100` **directly** (same host; skip the hub hop; no token needed).
- [ ] 7.2 `scripts/apply-skills.py --install-claude`.
- [ ] 7.3 Smoke test non-interactively:
  `claude --permission-mode bypassPermissions -p 'move the example card to Done'`
  then `grep` the board file for the card under `## Done`.

**GATE 7:** chat-driven mutation lands in the file.

---

## Final acceptance (run all, in order)

- [ ] A1 `node --test /opt/nest/kanban/test/` green.
- [ ] A2 Phone: open `/kanban`, move a card.
- [ ] A3 Laptop MCP: `list_cards` reflects A2's move; `create_card` a new one.
- [ ] A4 OpenClaw: "move <new card> to In Progress" — lands in file.
- [ ] A5 `sudo systemctl kill nest-kanban` mid-use → auto-restart ≤5 s, hub dashboard
  never blinks, no data loss (board.md intact — atomic writes).
- [ ] A6 `board.md` opens in Obsidian as a rendered board; settings blob untouched
  (diff against git if needed).
- [ ] A7 Confirm `/opt/nest/data/kanban` is inside the existing backup scope covering
  the hub's other file-backed state (users/tokens). If not, add it.
- [ ] A8 Docs: one paragraph in Nest.md noting the hub host now carries kanban state
  (the "stateless hub" claim is officially bent, not silently); add nest-kanban to
  the operations section (`systemctl`/`journalctl` lines).

## Out of scope — do not build even if it looks half-finished
- Linear import/migration.
- Git commit per mutation / Obsidian write-path merge machinery (viewer only for now).
- Drag-and-drop.
- Multi-board UI (keep file path parameterized internally; nothing more).
- Container/appendage packaging — the seams (API-only writes, single markdown state
  file, ^id identity, systemd unit) keep that switch cheap later.
