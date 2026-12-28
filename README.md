# Coffyyy backend

NestJS API for Coffyyy's local-first snapshot sync.

## Snapshot API

`POST /api/auth/sync/enable` creates one workspace and returns a reusable sync
code. `POST /api/auth/sync/pair` accepts that code repeatedly and creates a new
cookie session for the same workspace after session expiry. Codes are hashed at
rest and never expire; authenticated `POST /api/auth/sync/code/rotate`
explicitly replaces one.

Authenticated snapshot sync uses `GET /api/workspace/snapshot` and
`PUT /api/workspace/snapshot` with `If-Match: <version>`. A stale, different
snapshot returns `409`; retrying the same payload is idempotent. PUT accepts up
to 5 MiB; larger bodies return `413`. GET returns an `ETag` and answers a
matching `If-None-Match` with `304`.

Snapshot JSON is `{ "schemaVersion": 3, "beans": [], "machines": [],
"brews": [], "recipes": [] }`. Every entity requires a unique `localId`; brews
use `beanLocalId`, `machineLocalId`, and `recipeLocalId`, recipes use
`beanLocalId` for relationships. PUT validates all entity fields and replaces
the complete snapshot atomically. GET upgrades stored schema 1 and 2 snapshots
in memory; PUT of either returns `409` "Client outdated". A stored snapshot that
cannot be upgraded returns `409` "Stored snapshot needs repair" and is never
overwritten by the server.

The snapshot is the only storage and data API. Its contract is
`src/workspace/snapshot.schema.ts`. After changing it, run `bun run openapi` to
update `docs/openapi.json`, then regenerate the frontend types (`bun run gen:api`
in the frontend). Swagger UI is at `/api/docs`, the document at `/api-json`.

Upgrading a database from before 31 July 2026 where
`20260731190000_remove_legacy_sync` already failed on a reused bean or machine
name: run `bunx prisma migrate resolve --rolled-back
20260731190000_remove_legacy_sync`, then `bunx prisma migrate deploy`.

Overwritten snapshots can be recovered: see
[`docs/restore-snapshot.md`](docs/restore-snapshot.md). For duplicate-workspace review, see
[`docs/duplicate-workspace-audit.md`](docs/duplicate-workspace-audit.md).

## Setup

Needs Bun, Node 24 and PostgreSQL. Set `DATABASE_URL` in `.env`.

```bash
bun install
bunx prisma generate
# plain PostgreSQL only; Supabase already has these roles
bunx prisma db execute --file prisma/bootstrap.sql
bunx prisma migrate deploy
```

## Run

```bash
bun run start:dev

# production; build also generates the Prisma client
bun run build
bunx prisma migrate deploy # before starting the new version
bun run start:prod
```

| Variable | Use |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string, required |
| `PORT` | Listen port, default `3000` |
| `NODE_ENV` | `development` allows cookies over plain HTTP |
| `COOKIE_SAME_SITE` | `strict`, `lax` or `none`; defaults to `none`, or `lax` in development |
| `LOG_TIMINGS` | `true` logs request and query durations and queued connections, never contents |

## Test

```bash
bun run test
bun run test:e2e

# creates and drops its own databases on this server
TEST_DATABASE_URL=postgresql://... bun run test:postgres
```
