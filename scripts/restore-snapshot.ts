import "dotenv/config";
import { Client } from "pg";

// Lists a workspace's backups, or restores one. See docs/restore-snapshot.md.
const [workspaceId, backupId] = process.argv.slice(2).map(Number);

async function main() {
	if (!Number.isInteger(workspaceId))
		throw new Error("Usage: restore-snapshot.ts <workspaceId> [backupId]");
	const db = new Client({ connectionString: process.env.DATABASE_URL });
	await db.connect();
	try {
		if (backupId === undefined) {
			const { rows } = await db.query(
				`SELECT "id", "snapshotVersion", "reason", "createdAt"::text,
				        snapshot_row_count("snapshot")::int AS "rows"
				 FROM "SnapshotBackup" WHERE "userId" = $1 ORDER BY "id" DESC`,
				[workspaceId],
			);
			console.table(rows);
			return;
		}
		await db.query("BEGIN");
		// Keep what is being replaced, so a wrong restore can be undone.
		await db.query(
			`INSERT INTO "SnapshotBackup" ("userId", "snapshotVersion", "snapshot", "reason", "createdAt")
			 SELECT "id", "snapshotVersion", "snapshot", 'restore', statement_timestamp() AT TIME ZONE 'UTC'
			 FROM (SELECT * FROM "User" WHERE "id" = $1 FOR UPDATE) AS current
			 WHERE "snapshot" IS NOT NULL`,
			[workspaceId],
		);
		const { rows } = await db.query<{ snapshotVersion: number }>(
			`UPDATE "User" SET "snapshot" = backup."snapshot",
			        "snapshotVersion" = "User"."snapshotVersion" + 1,
			        "updatedAt" = statement_timestamp() AT TIME ZONE 'UTC'
			 FROM "SnapshotBackup" AS backup
			 WHERE "User"."id" = $1 AND backup."userId" = $1 AND backup."id" = $2
			 RETURNING "User"."snapshotVersion"`,
			[workspaceId, backupId],
		);
		if (!rows[0])
			throw new Error(`Workspace ${workspaceId} has no backup ${backupId}`);
		await db.query("COMMIT");
		console.log(
			`Restored. Workspace is now at version ${rows[0].snapshotVersion}`,
		);
	} finally {
		// Closing an open transaction rolls it back.
		await db.end();
	}
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
