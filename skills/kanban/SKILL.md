---
name: kanban
description: Use when the user asks about the Nest kanban board — "show the board", "what's on the board", "add a card …", "move … to done / in progress / backlog / blocked", or "mark … done". Talks to the local kanban service on 127.0.0.1:3100 directly; reads the board, adds cards, moves cards between columns, marks them done.
---

# kanban

Read and mutate the Nest kanban board via the local kanban service. Call
`http://127.0.0.1:3100` **directly** — same host, no hub hop, no token.

Columns on this board: **Backlog**, **In Progress**, **Blocked**, **Done**.

## When to use

- "show the board" / "what's on the board"
- "add a card …" (to a named column, default Backlog)
- "move … to done / in progress / backlog / blocked"
- "mark … done"

Not for Linear issues (use the `linear` MCP) or server state (`server-overview`).

## API

- `GET /board` — full board JSON
- `POST /cards` body `{column, text}` — create card, returns it with generated id
- `PATCH /cards/:id` body `{column?, position?, text?, done?}` — move/edit/toggle
- `DELETE /cards/:id` — remove card, returns `{ok:true}`

Cards are addressed by their 6-char block id (shown as `^id` in listings).
**Never address a card by title or line position in a mutation.**

## How to execute

1. `GET /board` first. Resolve which card the user means by matching their
   words against card text; take its id.
2. Mutate by id (`PATCH` / `DELETE`), or `POST` for a new card.
3. `GET /board` again and confirm the change from the fresh read.

```sh
# Read the board
curl -s http://127.0.0.1:3100/board

# Add a card to Backlog
curl -s -X POST http://127.0.0.1:3100/cards \
  -H 'Content-Type: application/json' \
  -d '{"column":"Backlog","text":"write release notes"}'

# Move card ^a1b2c3 to Done
curl -s -X PATCH http://127.0.0.1:3100/cards/a1b2c3 \
  -H 'Content-Type: application/json' \
  -d '{"column":"Done"}'
```

"Mark … done" = move to the Done column (`{"column":"Done"}`); use
`{"done":true}` only when the user wants the checkbox ticked without moving.

## Output

Short confirmation: what changed, card text, target column. For board reads,
list columns with card texts and their `^id`s — no JSON dumps.

## Don't

- Don't guess ids — always resolve via a fresh `GET /board`.
- Don't route through the hub (`/api/kanban/*`) — that path needs a token; the
  direct port doesn't.
- If the user's description matches several cards, list the candidates with
  their `^id`s and ask — don't pick one silently.

## Fallback

- Connection refused on 3100: the service is down — say so and suggest
  `sudo systemctl restart nest-kanban` / `journalctl -u nest-kanban`.
- 404 on a card id: re-read the board; the card was likely moved or deleted.
