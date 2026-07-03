# Handoff: Ubuntu top-bar widget for Nest token capacity

I want to add a second widget to my Ubuntu top bar, next to the hardware-resource
monitor I already built. This one shows my AI subscription token capacity: Claude
and Codex, each as "5h window % / 7d window %" remaining.

DO NOT rebuild any data collection. A remote server ("the nest") already samples
these OAuth rate-limit windows every 5 minutes and serves them as JSON over HTTP.
This is purely: poll one endpoint on a timer, render it in my top bar.

## Data source

Endpoint (Bearer-auth):  GET  https://<nest-host>/api/observability/tokens

Response shape (only the fields that matter):

```json
{
  "sources": [
    { "id": "claude-pro", "label": "Claude Max 5x (Claude Code)",
      "remaining": { "percent": 27 },
      "metrics": { "weekly": { "remainingPct": 83 } },
      "period": { "end": "2026-07-03T16:25:00Z" } },
    { "id": "codex-pro", "label": "Codex via OpenClaw",
      "remaining": { "percent": 99 },
      "metrics": { "weekly": { "remainingPct": 92 } },
      "period": { "end": "..." } }
  ]
}
```

- `remaining.percent` = 5h session window, % remaining
- `metrics.weekly.remainingPct` = 7d window, % remaining
- Other sources exist in the array; ignore everything but `claude-pro` and `codex-pro`.

## Network constraint (important)

The nest is IPv6-only and reached via its Caddy HTTPS hostname — the same URL I use
in the browser. Do NOT use a bare 10.0.0.x IP; that's an internal wg0 mesh address
this laptop is not on. Use `https://<nest-host>`.

## Auth

The endpoint needs a read-only, non-admin API token scoped to `/api/observability/`.
I will provide it as an env var `NEST_TOKEN`. If I haven't, ask me — do not hardcode
it in any file that gets committed to git. (To mint one I run, against the nest:

```bash
curl -s https://<nest-host>/api/tokens \
  -H "Authorization: Bearer <admin-token>" -H 'Content-Type: application/json' \
  -d '{"name":"topbar-widget","scopes":["/api/observability/"]}'
```

and it returns `{ "token": "..." }`.)

## Poller (already written and verified against live data — reuse as-is)

Reads `NEST_URL` + `NEST_TOKEN` from env. Modes: default one-liner, `--json`, `--argos`.
Verified output:  `⌁ C 27%/83%   X 99%/92%`

```python
#!/usr/bin/env python3
import json, os, sys, urllib.request, urllib.error
BASE  = os.environ.get("NEST_URL", "").rstrip("/")
TOKEN = os.environ.get("NEST_TOKEN", "")
WANT  = {"claude-pro": "C", "codex-pro": "X"}
def fetch():
    if not BASE or not TOKEN: raise SystemExit("set NEST_URL and NEST_TOKEN")
    req = urllib.request.Request(f"{BASE}/api/observability/tokens",
        headers={"Authorization": f"Bearer {TOKEN}"})
    with urllib.request.urlopen(req, timeout=8) as r: return json.load(r)
def rows(ledger):
    out = []
    for s in ledger.get("sources", []):
        tag = WANT.get(s.get("id"))
        if not tag: continue
        rem = s.get("remaining") or {}
        wk  = (s.get("metrics") or {}).get("weekly") or {}
        out.append({"id": s["id"], "tag": tag, "label": s.get("label", s["id"]),
                    "h5": rem.get("percent"), "d7": wk.get("remainingPct"),
                    "reset": (s.get("period") or {}).get("end")})
    return out
def pct(v): return f"{v}%" if isinstance(v, (int, float)) else "—"
def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    try: data = rows(fetch())
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        print(json.dumps({"error": str(e)}) if mode == "--json" else "⌁ n/a"); return
    if mode == "--json":
        print(json.dumps({r["id"]: {"h5": r["h5"], "d7": r["d7"], "reset": r["reset"]} for r in data}))
    elif mode == "--argos":
        print("⌁ " + "  ".join(f'{r["tag"]} {pct(r["h5"])}' for r in data)); print("---")
        for r in data: print(f'{r["label"]}: 5h {pct(r["h5"])} · 7d {pct(r["d7"])}')
    else:
        print("⌁ " + "  ".join(f'{r["tag"]} {pct(r["h5"])}/{pct(r["d7"])}' for r in data))
if __name__ == "__main__": main()
```

## What I want you to do

1. Look at how my existing hardware-resource top-bar widget is built (find it — it's
   likely a GNOME Shell extension, Argos/xbar, waybar, or polybar config) and match
   that mechanism so both widgets are consistent.
2. Wire in this token poller: same refresh cadence you'd use for a 5-min-fresh source
   (polling every 60–120s is plenty; the server data only updates every 5 min).
3. Store `NEST_URL` and `NEST_TOKEN` outside any committed file (env, systemd unit, or
   the widget's own config), and adapt the poller's output format to that widget's needs.
4. Show me the result running in the bar before finalizing.

Start by locating the existing hardware widget and telling me what framework it uses,
then propose the integration.
