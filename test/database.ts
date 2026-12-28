import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

const MIGRATIONS = join(__dirname, "../prisma/migrations");
export const migrations = readdirSync(MIGRATIONS)
	.filter((name) => /^\d/.test(name))
	.sort();

// Every suite gets its own database, so a run never touches existing data.
export async function createDatabase() {
	const server = process.env.TEST_DATABASE_URL;
	if (!server) throw new Error("Set TEST_DATABASE_URL to run these tests");
	const name = `coffyyy_test_${randomBytes(6).toString("hex")}`;
	const admin = new Client({ connectionString: server });
	await admin.connect();
	await admin.query(`CREATE DATABASE "${name}"`);
	const url = new URL(server);
	url.pathname = `/${name}`;
	const db = new Client({ connectionString: url.href });
	await db.connect();
	await db.query(
		readFileSync(join(__dirname, "../prisma/bootstrap.sql"), "utf8"),
	);
	return {
		db,
		url: url.href,
		async migrate(names: string[]) {
			for (const migration of names)
				await db.query(
					readFileSync(join(MIGRATIONS, migration, "migration.sql"), "utf8"),
				);
		},
		async drop() {
			await db.end();
			await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
			await admin.end();
		},
	};
}

export type TestDatabase = Awaited<ReturnType<typeof createDatabase>>;
