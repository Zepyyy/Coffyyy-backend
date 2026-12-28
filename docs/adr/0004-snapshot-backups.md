# Bounded snapshot backups

A save replaces the whole snapshot, so one bad push from a client can wipe a
workspace. The database keeps older copies for operator recovery.

Autosync saves every few seconds, so keeping the last N saves would only cover
minutes. A trigger on `User` keeps the replaced snapshot when either:

- `loss`: the new one is empty, or has at most half the rows and at least five
  fewer.
- `daily`: no copy was kept in the last 24 hours.

Each workspace keeps the newest five `daily` copies and the newest five others.
The limits are separate, so routine copies never evict the one from before a
wipe.

A trigger runs in the save's own transaction and adds no round trip. The cost is
logic outside the TypeScript code, and a failing trigger fails the save.

There is no endpoint or UI. See `docs/restore-snapshot.md`.
