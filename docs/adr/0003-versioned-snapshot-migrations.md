# Versioned snapshot migrations

Snapshot schema changes are non-destructive. Each schema bump ships a pure
`upgradeSnapshot` step (`src/workspace/snapshot.ts`, mirrored in the
frontend). Reads upgrade stored older snapshots in memory and return the
current schema; the upgraded form is persisted on the next PUT. A stored
snapshot that still fails validation returns `409 Conflict` ("Stored snapshot
needs repair") and is left as is, never replaced with an empty one. Rules added
after data was saved apply to PUT only.

PUT accepts only the current schema. An older `schemaVersion` is rejected with
`409 Conflict` ("Client outdated: snapshot schema N is no longer accepted")
before Ajv runs, because `removeAdditional` would otherwise strip the legacy
fields and lose data. The `409` is distinguished from a version conflict
("Cloud snapshot changed") by its message.

Schema 2 (multi-method brewing): machines get `method` instead of free-text
`type`, brews `espressoWeight` -> `brewWeight` plus `method`, and a `recipes`
collection is added. See the frontend ADR 0003 for the full decision.

Schema 3 (V60 pours): recipes get optional `pours` (cumulative timed schedule,
pour-over only) and brews an optional `starterPours` flag. The v2 -> v3 upgrade
only bumps the version. v2 PUTs are rejected as outdated because a v2 client
would drop `pours`.

Schema 4 (regions and bags): beans get `region`, split out of `origin`, which now
holds countries only, and an optional `bags` list (start, roast date, end) so one
bean can be bought again. The country list is mirrored in the frontend: both must
split alike. v3 PUTs are rejected because a v3 client would drop both fields.

Schema 5 (crests): beans get an optional `crest`, the drawing and cloth the user
chose for its bag. The names belong to the frontend and are not listed here, so a
new drawing needs no schema bump. The v4 -> v5 upgrade only bumps the version. v4
PUTs are rejected because a v4 client would drop `crest`.
