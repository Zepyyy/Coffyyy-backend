# Restore an overwritten snapshot

The database keeps up to ten older copies per workspace (rules in
[ADR 0004](adr/0004-snapshot-backups.md)). They are not exposed by the API.

1. Get the workspace ID from its owner. Ask them to close the app on every
   device, so none pushes during the restore.
2. List the copies:

   ```bash
   DATABASE_URL=... bun scripts/restore-snapshot.ts <workspaceId>
   ```

3. Restore one:

   ```bash
   DATABASE_URL=... bun scripts/restore-snapshot.ts <workspaceId> <backupId>
   ```

The restore saves the current snapshot first and increases the version, so
devices see it as a newer cloud copy. To undo it, restore the `restore` copy.
