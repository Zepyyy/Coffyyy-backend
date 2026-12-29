# Coffyyy Backend

NestJS/Prisma API for Coffyyy's local-first durable-enrollment and workspace
snapshot sync.

## Domain

**Workspace**: Internal `User` row owning auth state and one current snapshot.

**Snapshot**: Complete JSON document containing beans, machines (Brewers),
brews, recipes, stable local IDs, and their relationships. Snapshot PUT replaces
cloud state atomically with an `If-Match` version guard. Fields outside the
schema are stripped.

**Schema version** is currently `5`. Reads upgrade supported v1 to v4 snapshots
in memory. PUT accepts only v5 and persists the upgraded form on the next save.
Keep local data when the server reports that stored data needs repair.

**Origin and region**: `origin` holds countries, `region` the places inside them.

**Bag**: one purchase of a bean, with its start, roast date and end. Buying the
same bean again adds a bag to it. `finished` says the latest bag is empty.

**Crest**: what a bean's bag wears, an embroidered `drawing` on a `cloth`. Stored
only where the user chose it; the client picks the rest from the flavors.

**Brew method**: `espresso | pour-over | moka`. Each machine has one; each brew
stores its own copy. Recipes exist for espresso and pour-over only, and a brew
linked to a recipe has the recipe's method.

**Pour schedule** is an optional sequence of cumulative fractions in a pour-over
recipe. Times start at zero and increase. Fractions increase from a positive
value to one. A brew can record use of the built-in schedule with `starterPours`.

**Sync code**: Reusable reconnect credential. Plaintext exists only in the
request/response path; the database stores its hash.

## Decisions

- Local data is the frontend source of truth; cloud sync is opt-in.
- GET/PUT workspace snapshot are the only application-data routes.
- Cookie sessions expire after 30 idle days or 90 days total. Every mutation
  requires matching CSRF cookie and header values. Reconnect pairs with the
  existing sync code and never creates a workspace implicitly.
- Snapshot PUT accepts up to 5 MiB of JSON. Use the decimal `version` from the
  response in `If-Match`. GET supports conditional reads with `If-None-Match`
  and the ETag returned for that workspace.
- Snapshot replacement is last-write-wins only when the expected version
  matches; an equivalent retry is idempotent and a different stale write gets
  `409 Conflict`.
- PUT of an older `schemaVersion` gets `409 Conflict` "Client outdated: ..."
  before schema validation, so legacy fields are never silently stripped.
- Legacy operation push, change feeds, recovery history, migration import,
  entity CRUD routes, revisions, tombstones, and retention are removed.
- No relational Bean/Brew/Machine tables: the server never queries workspace
  data, so the snapshot is its only storage. Revisit if cross-workspace
  features (sharing, server-side stats) appear.
- `src/workspace/snapshot.schema.ts` is the snapshot contract. Run
  `bun run openapi` to update `docs/openapi.json`. The frontend generates
  types from this document and Swagger serves it at `/api-json`.
- The database keeps up to ten older copies per workspace for operator
  recovery only (ADR 0004). Sessions are deleted once expired.
- Duplicate workspaces are never deleted automatically; use the documented
  owner-scoped read-only audit before any explicit cleanup.
