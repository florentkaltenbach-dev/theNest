# D2 — Website appendage: Matomo analytics on the shared MariaDB/Caddy stack

> Ticket AI-42. Extends the website appendage with a Matomo analytics container
> backed by a shared MariaDB service and exposed through a shared Caddy reverse
> proxy — the same shared-stack pattern stoneshop uses in its
> `docker-compose.shared.yml`.

## Where it is configured

- **Stack:** `docker-compose.shared.yml` (repo root) defines three services:
  - `matomo` — the analytics appendage (`matomo:5`)
  - `mariadb` — shared database (`mariadb:11`)
  - `caddy` — shared reverse-proxy edge (`caddy:2-alpine`)
- **Edge routing:** `config/website-Caddyfile` (mounted read-only into the
  Caddy container).
- **Static content origin:** the existing `website` appendage
  (`appendages/website.json`, `nginx:alpine`) is unchanged — it remains the
  content origin; this stack adds analytics + the shared edge around it.
- **Secrets:** database passwords come from the environment / `config.env`
  (`MATOMO_DB_PASSWORD`, `MARIADB_ROOT_PASSWORD`). They are **not** committed;
  the compose file fails fast with `:?` if they are unset.
- **Persistent data:** everything persists on the host under
  `${NEST_WEBSITE_DATA:-/opt/nest/data/website}/` —
  `mariadb/` (database), `matomo/` (Matomo config + plugins),
  `caddy/data` + `caddy/config` (edge state). Containers stay disposable.

## How Matomo reaches MariaDB

Matomo talks to MariaDB over the compose network using the service name as the
host:

- `MATOMO_DATABASE_HOST=mariadb` (the `mariadb` service), `…_ADAPTER=mysql`
- `MATOMO_DATABASE_DBNAME` / `…_USERNAME` / `…_PASSWORD` match the
  `MARIADB_DATABASE` / `MARIADB_USER` / `MARIADB_PASSWORD` provisioned on the
  shared MariaDB service.
- `matomo` `depends_on` MariaDB with `condition: service_healthy`, so it only
  starts once the database healthcheck passes.

## How Caddy exposes it

The shared `caddy` service fronts the stack (single edge for the website +
analytics), listening internally on `127.0.0.1:8088`. Nest's outer Caddy (the
TLS terminator) reverse-proxies down to it. `config/website-Caddyfile` routes:

- `/analytics/*` → `reverse_proxy matomo:80` (Matomo over the compose network)
- everything else → the static `website` nginx appendage on `:8080`

## Bring up / tear down

```bash
docker compose -f docker-compose.shared.yml up -d      # start
docker compose -f docker-compose.shared.yml down       # stop (keep volumes)
```

## Self-audit

The Nest conventions self-audit covers this stack. `hub/src/nest.js`'s
`checkConventions` adds a `website-extended-stack` check that confirms
`docker-compose.shared.yml` exists and defines the Matomo, MariaDB, and Caddy
services:

```bash
curl -fsS http://localhost:3000/api/nest/health/conventions \
  | jq -e '.checks[] | select(.id == "website-extended-stack" and .status == "pass")'
```

Behavior is covered by `hub/test/conventions.test.js` (`node --test`).
