---
kanban-plugin: board
---

## Backlog

- [ ] Phase 4 — hub proxy /api/kanban/* → 127.0.0.1:3100, behind authMiddleware #hub ^p4hubr
- [ ] Phase 5 — kanban.html, one static file, move buttons not drag #ui ^p5page
- [ ] Phase 6 — stdio MCP wrapper for laptop, mirror run-linear-mcp.sh #mcp ^p6wrap
- [ ] Phase 7 — OpenClaw skill, calls localhost:3100 directly #skill ^p7claw
- [ ] Final acceptance A1–A8 from the checklist @{2026-07-06} ^accept

## In Progress

- [ ] Phase 1 — parser + serializer, gate is byte-for-byte round-trip #parser @{2026-07-04} ^p1pars
	- [ ] T1 round-trip identity on this very file
	- [ ] T2 mutation stability
	- [ ] T3 settings blob preserved verbatim
	- [ ] T4 subtasks travel with their card
	- [ ] T5 fresh ids, unknown id throws

## Blocked

- [ ] Phase 2 — server.js on 127.0.0.1:3100, blocked on Gate 1 #service ^p2serv
- [ ] Phase 3 — nest-kanban.service, install in same commit as entrypoint #systemd ^p3unit

## Done

- [x] Phase 0 — seed this board; this card is true the moment this file exists #meta ^p0seed

%% kanban:settings
```
{"kanban-plugin":"board"}
```
%%
